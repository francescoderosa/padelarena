import { releaseReservedAttempt, reserveAttempt } from './budget.js';
import { getSkin, listCurrentGenerations, listSkins, requireActiveSkin } from './catalog.js';
import { maxAttempts, now } from './config.js';
import { generationDto, skinDto } from './dto.js';
import { checkRegistry, preflightSource, readClubPlayers, requirePlayer } from './eligibility.js';
import { AvatarError, validateId } from './http.js';
import { acquireLease, loadGeneration } from './leases.js';
import { getProvider } from './providers/index.js';
import { acquireRateLimits } from './rate-limit.js';
import { recoverGeneration, submitAttempt } from './recovery.js';
import { deletePublished, requirePublishedHead, streamPublished, validateImageVariant } from './r2.js';
import { recordUsage } from './usage.js';

async function ensureGeneration(env, clubId, playerId, skin) {
  const timestamp = now(env);
  const generationId = crypto.randomUUID();
  try {
    await env.PUSH_DB.prepare(`
      INSERT INTO avatar_generations (
        generation_id, club_id, player_id, skin_id, generation_version,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
    `).bind(generationId, clubId, playerId, skin.skin_id, skin.generation_version, timestamp, timestamp).run();
  } catch (error) {
    const existing = await env.PUSH_DB.prepare(`
      SELECT * FROM avatar_generations
      WHERE club_id = ? AND player_id = ? AND skin_id = ? AND generation_version = ?
    `).bind(clubId, playerId, skin.skin_id, skin.generation_version).first();
    if (!existing) throw error;
    return existing;
  }
  return env.PUSH_DB.prepare('SELECT * FROM avatar_generations WHERE generation_id = ?').bind(generationId).first();
}

export async function applyGeneration(request, env, clubId, body) {
  const playerId = validateId(body.playerId, 'player');
  const skinId = validateId(body.skinId, 'skin');
  const expectedVersion = body.expectedGenerationVersion;
  await requirePlayer(env, clubId, playerId);
  const skin = await getSkin(env, skinId);
  requireActiveSkin(skin, expectedVersion, now(env));

  let preflight;
  try {
    preflight = await preflightSource(env, clubId, playerId);
  } catch (error) {
    await recordUsage(env, {
      clubId, playerId, skinId, eventType: 'source_rejected',
      errorCode: error instanceof AvatarError ? error.code : 'SOURCE_UNAVAILABLE',
    });
    throw error;
  }
  await recordUsage(env, { clubId, playerId, skinId, eventType: 'apply_requested' });
  let generation = await ensureGeneration(env, clubId, playerId, skin);

  if (generation.status === 'completed') {
    await requirePublishedHead(env, generation);
    await recordUsage(env, {
      generationId: generation.generation_id, clubId, playerId, skinId,
      eventType: 'cache_hit', metadata: { cacheHit: true },
    });
    return { kind: 'completed', generation };
  }
  if (generation.status === 'pending'
    && (generation.active_attempt_id || generation.provider_request_id || generation.lease_token || generation.attempt_count > 0)) {
    await recordUsage(env, {
      generationId: generation.generation_id, clubId, playerId, skinId,
      eventType: 'generation_joined', metadata: { joined: true },
    });
    return { kind: 'pending', generation };
  }
  if (generation.status === 'failed' && !generation.retry_authorized) {
    throw new AvatarError('GENERATION_FAILED', {
      details: { generation: generationDto(generation, skin, true, now(env)) },
    });
  }
  if (generation.attempt_count >= maxAttempts(env)) throw new AvatarError('ATTEMPT_LIMIT_REACHED');

  const acquired = await acquireLease(env, generation, [generation.status]);
  if (!acquired) {
    generation = await loadGeneration(env, generation.generation_id, clubId);
    if (generation?.status === 'pending') return { kind: 'pending', generation };
    throw new AvatarError('LEASE_ACTIVE');
  }
  generation = acquired.generation;
  const provider = getProvider(env);
  const requestPayload = {
    sourceUrl: preflight.sourceUrl,
    prompt: skin.prompt,
    generationVersion: skin.generation_version,
  };
  const credits = typeof provider.reserveCredits === 'function'
    ? await provider.reserveCredits()
    : undefined;
  const reserved = await reserveAttempt(env, generation, acquired.lease, requestPayload, credits);
  generation = reserved.generation;
  try {
    await acquireRateLimits(request, env, generation, reserved.attempt, acquired.lease);
  } catch (error) {
    if (!(error instanceof AvatarError) || error.code !== 'RATE_LIMITED') {
      await releaseReservedAttempt(env, generation, reserved.attempt, acquired.lease, error instanceof AvatarError ? error.code : 'INTERNAL_ERROR');
    }
    throw error;
  }
  const result = await submitAttempt(env, generation, reserved.attempt, acquired.lease, provider);
  return result;
}

export async function statusGeneration(env, clubId, generationId) {
  validateId(generationId, 'generation');
  let generation = await loadGeneration(env, generationId, clubId);
  if (!generation) throw new AvatarError('GENERATION_NOT_FOUND');
  if (generation.status === 'pending') generation = await recoverGeneration(env, generationId, clubId);
  const [skin, registryResult] = await Promise.all([
    getSkin(env, generation.skin_id),
    checkRegistry(env, clubId, generation.player_id),
  ]);
  return {
    generation,
    skin,
    dto: generationDto(generation, skin, registryResult.eligible, now(env)),
  };
}

export async function imageGeneration(env, clubId, generationId, variant = 'full') {
  const imageVariant = validateImageVariant(variant);
  validateId(generationId, 'generation');
  const generation = await loadGeneration(env, generationId, clubId);
  if (!generation) throw new AvatarError('GENERATION_NOT_FOUND');
  if (generation.status !== 'completed') throw new AvatarError('IMAGE_NOT_FOUND');
  await requirePlayer(env, clubId, generation.player_id);
  const skin = await getSkin(env, generation.skin_id);
  requireActiveSkin(skin, generation.generation_version, now(env));
  const registryResult = await checkRegistry(env, clubId, generation.player_id);
  if (!registryResult.eligible) throw new AvatarError(registryResult.reasonCode);
  await requirePublishedHead(env, generation, imageVariant);
  return streamPublished(env, generation, imageVariant);
}

export async function catalogGeneration(env, clubId) {
  const timestamp = now(env);
  const [players, skins, generations] = await Promise.all([
    readClubPlayers(env, clubId),
    listSkins(env),
    listCurrentGenerations(env, clubId),
  ]);
  const eligibility = new Map();
  for (const player of players) {
    const result = await checkRegistry(env, clubId, player.id);
    eligibility.set(player.id, result);
  }
  const skinMap = new Map(skins.map(skin => [skin.skin_id, skin]));
  return {
    serverTime: new Date(timestamp).toISOString(),
    clubId,
    skins: skins.map(skin => skinDto(skin, timestamp)),
    players: players.map(player => ({
      playerId: player.id,
      eligible: eligibility.get(player.id)?.eligible || false,
      reasonCode: (eligibility.get(player.id) ?? { reasonCode: 'SOURCE_NOT_REGISTERED' }).reasonCode,
    })),
    generations: generations.map(generation => generationDto(
      generation,
      skinMap.get(generation.skin_id),
      eligibility.get(generation.player_id)?.eligible || false,
      timestamp,
    )),
  };
}

export async function resetGeneration(env, clubId, generationId) {
  validateId(generationId, 'generation');
  const generation = await loadGeneration(env, generationId, clubId);
  if (!generation) throw new AvatarError('GENERATION_NOT_FOUND');
  const timestamp = now(env);
  if (generation.status !== 'failed' || generation.attempt_count >= maxAttempts(env)) {
    throw new AvatarError('GENERATION_NOT_RESETTABLE');
  }
  const result = await env.PUSH_DB.prepare(`
    UPDATE avatar_generations
    SET retry_authorized = 1, fencing_token = fencing_token + 1,
        lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL, updated_at = ?
    WHERE generation_id = ? AND club_id = ? AND status = 'failed' AND attempt_count < ?
      AND (lease_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
  `).bind(timestamp, generationId, clubId, maxAttempts(env), timestamp).run();
  if (result.meta?.changes !== 1) throw new AvatarError('GENERATION_NOT_RESETTABLE');
  await recordUsage(env, {
    generationId, clubId, playerId: generation.player_id, skinId: generation.skin_id, eventType: 'admin_reset',
  });
  return loadGeneration(env, generationId, clubId);
}

export async function regenerateGeneration(env, clubId, generationId) {
  validateId(generationId, 'generation');
  const generation = await loadGeneration(env, generationId, clubId);
  if (!generation) throw new AvatarError('GENERATION_NOT_FOUND');
  if (generation.status !== 'completed') throw new AvatarError('GENERATION_NOT_REGENERATABLE');

  const timestamp = now(env);
  const result = await env.PUSH_DB.batch([
    env.PUSH_DB.prepare(`
      UPDATE avatar_generations
       SET status = 'pending', r2_key = NULL, output_mime = NULL, output_bytes = NULL,
           output_sha256 = NULL, complete_r2_key = NULL, complete_output_mime = NULL,
           complete_output_bytes = NULL, complete_output_sha256 = NULL,
           provider = NULL, provider_model = NULL,
          provider_request_id = NULL, provider_status_url = NULL, active_attempt_id = NULL,
          attempt_count = 0, retry_authorized = 0, lease_owner = NULL, lease_token = NULL,
          lease_expires_at = NULL, fencing_token = fencing_token + 1, next_poll_at = NULL,
          last_poll_at = NULL, error_code = NULL, error_detail = NULL, completed_at = NULL,
          failed_at = NULL, updated_at = ?
      WHERE generation_id = ? AND club_id = ? AND status = 'completed'
    `).bind(timestamp, generationId, clubId),
    env.PUSH_DB.prepare(`
      DELETE FROM avatar_attempts
      WHERE generation_id = ?
        AND EXISTS (
          SELECT 1 FROM avatar_generations
          WHERE generation_id = ? AND status = 'pending' AND r2_key IS NULL
        )
    `).bind(generationId, generationId),
  ]);
  if (result[0]?.meta?.changes !== 1) throw new AvatarError('GENERATION_NOT_REGENERATABLE');

  try {
    await Promise.all([
      deletePublished(env, generation.r2_key),
      deletePublished(env, generation.complete_r2_key),
    ]);
  } catch (error) {
    console.error('avatar-regenerate-old-output-delete-failed', String(error?.message || error));
  }
  await recordUsage(env, {
    generationId, clubId, playerId: generation.player_id, skinId: generation.skin_id,
    eventType: 'admin_regenerate',
  });
  return loadGeneration(env, generationId, clubId);
}
