import { getBudget, reconcileBudgetStatement } from './budget.js';
import { creditUnitMicros, leaseMs, now, outputMaxBytes, providerPollMinMs, providerSubmitTimeoutMs } from './config.js';
import { AvatarError } from './http.js';
import { ensureStorableOutput, removeBackground, sha256Hex, validateOutputResponse } from './images.js';
import { acquireLease, clearLease, loadGeneration, renewLease } from './leases.js';
import { ProviderError } from './providers/errors.js';
import { getProvider } from './providers/index.js';
import { candidateKey, putCandidate } from './r2.js';
import { recordUsage } from './usage.js';

function safeProviderCode(code, fallback = 'PROVIDER_UNAVAILABLE') {
  const normalized = String(code || fallback).toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 64);
  return normalized || fallback;
}

function netGems({ gemsCharged = null, gemsRefunded = 0, chargeCertain = false } = {}) {
  if (!chargeCertain || !Number.isSafeInteger(gemsCharged)) return null;
  return Math.max(0, gemsCharged - (Number.isSafeInteger(gemsRefunded) ? gemsRefunded : 0));
}

async function outputDimensions(provider) {
  if (typeof provider.pricing !== 'function') return null;
  const pricing = await provider.pricing();
  if (!Number.isSafeInteger(pricing?.width) || pricing.width < 1
    || !Number.isSafeInteger(pricing?.height) || pricing.height < 1) return null;
  return { width: pricing.width, height: pricing.height };
}

function supportsTransparentVariant(provider) {
  return provider.name === 'cloudflare' || provider.name === 'mage';
}

async function normalizeGeneratedOutput(env, provider, response, maxBytes) {
  const validated = await validateOutputResponse(response, maxBytes);
  const dimensions = await outputDimensions(provider);
  const completeOutput = await ensureStorableOutput(env, validated, dimensions);
  if (!supportsTransparentVariant(provider)) {
    return { fullOutput: completeOutput, completeOutput: null };
  }

  return {
    fullOutput: await normalizeFullOutput(env, completeOutput, dimensions),
    completeOutput,
  };
}

async function normalizeFullOutput(env, completeOutput, dimensions) {
  const bytes = await removeBackground(env, completeOutput.bytes, completeOutput.mimeType, dimensions);
  return ensureStorableOutput(env, {
    bytes,
    mimeType: 'image/png',
    byteSize: bytes.length,
    sha256: await sha256Hex(bytes),
  });
}

async function loadAttempt(env, generation) {
  if (generation.active_attempt_id) {
    const attempt = await env.PUSH_DB.prepare('SELECT * FROM avatar_attempts WHERE attempt_id = ? AND generation_id = ?')
      .bind(generation.active_attempt_id, generation.generation_id).first();
    if (attempt) return attempt;
  }
  return env.PUSH_DB.prepare(`
    SELECT * FROM avatar_attempts WHERE generation_id = ? ORDER BY attempt_no DESC LIMIT 1
  `).bind(generation.generation_id).first();
}

export async function finalizeFailed(env, generation, attempt, lease, outcome) {
  const timestamp = now(env);
  const code = safeProviderCode(outcome.code || outcome.providerErrorCode, 'PROVIDER_FAILED');
  const detail = typeof outcome.detail === 'string' && outcome.detail
    ? outcome.detail.slice(0, 160)
    : safeProviderCode(outcome.providerErrorCode || code);
  const charged = netGems(outcome);
  const billingStatus = charged === null ? 'unknown' : charged > 0 ? 'charged' : 'released';
  const actualCost = charged === null ? null : charged * creditUnitMicros(env);
  await env.PUSH_DB.batch([
    env.PUSH_DB.prepare(`
      UPDATE avatar_generations
      SET status = 'failed', error_code = ?, error_detail = ?, failed_at = ?, updated_at = ?,
          next_poll_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
      WHERE generation_id = ? AND lease_token = ? AND fencing_token = ? AND status = 'pending'
    `).bind(
      code, detail, timestamp, timestamp,
      generation.generation_id, lease.token, lease.fencingToken,
    ),
    env.PUSH_DB.prepare(`
      UPDATE avatar_attempts
      SET status = 'failed', billing_status = ?, provider_gems_charged = ?,
          actual_cost_micros = ?, error_code = ?, updated_at = ?
      WHERE attempt_id = ?
        AND EXISTS (
          SELECT 1 FROM avatar_generations
          WHERE generation_id = ? AND status = 'failed' AND failed_at = ?
        )
    `).bind(
      billingStatus, charged, actualCost, code, timestamp, attempt.attempt_id,
      generation.generation_id, timestamp,
    ),
    reconcileBudgetStatement(env, timestamp),
  ]);
  const current = await loadGeneration(env, generation.generation_id, generation.club_id);
  if (current?.status === 'failed' && current.failed_at === timestamp) {
    await recordUsage(env, {
      generationId: generation.generation_id,
      attemptId: attempt.attempt_id,
      clubId: generation.club_id,
      playerId: generation.player_id,
      skinId: generation.skin_id,
      eventType: 'generation_failed',
      provider: current.provider,
      gemsCharged: charged,
      actualCostMicros: actualCost,
      errorCode: code,
    });
  }
  return current;
}

export async function publishOutput(env, generation, attempt, lease, output, outcome = {}, completeOutput = null) {
  const timestamp = now(env);
  const key = candidateKey(generation, attempt, lease.fencingToken, output.mimeType, 'full');
  const completeKey = completeOutput
    ? candidateKey(generation, attempt, lease.fencingToken, completeOutput.mimeType, 'complete')
    : null;
  if (completeOutput) await putCandidate(env, completeKey, completeOutput);
  await putCandidate(env, key, output);
  const charged = netGems({ chargeCertain: true, ...outcome });
  const billingStatus = charged === null ? 'unknown' : 'charged';
  const actualCost = charged === null ? null : charged * creditUnitMicros(env);

  await env.PUSH_DB.batch([
    env.PUSH_DB.prepare(`
      UPDATE avatar_generations
       SET status = 'completed', r2_key = ?, output_mime = ?, output_bytes = ?, output_sha256 = ?,
           complete_r2_key = ?, complete_output_mime = ?, complete_output_bytes = ?, complete_output_sha256 = ?,
          error_code = NULL, error_detail = NULL, completed_at = ?, failed_at = NULL, updated_at = ?,
          next_poll_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
      WHERE generation_id = ? AND lease_token = ? AND fencing_token = ?
        AND status = 'pending' AND active_attempt_id = ?
    `).bind(
       key, output.mimeType, output.byteSize, output.sha256,
       completeKey, completeOutput?.mimeType || null, completeOutput?.byteSize || null, completeOutput?.sha256 || null,
       timestamp, timestamp,
      generation.generation_id, lease.token, lease.fencingToken, attempt.attempt_id,
    ),
    env.PUSH_DB.prepare(`
      UPDATE avatar_attempts
      SET status = 'completed', billing_status = ?, provider_gems_charged = ?,
          actual_cost_micros = ?, completed_at = ?, updated_at = ?, error_code = NULL
      WHERE attempt_id = ?
        AND EXISTS (
          SELECT 1 FROM avatar_generations
           WHERE generation_id = ? AND status = 'completed' AND r2_key = ?
             AND (? IS NULL OR complete_r2_key = ?) AND completed_at = ?
        )
    `).bind(
      billingStatus, charged, actualCost, timestamp, timestamp, attempt.attempt_id,
      generation.generation_id, key, completeKey, completeKey, timestamp,
    ),
    reconcileBudgetStatement(env, timestamp),
  ]);
  const current = await loadGeneration(env, generation.generation_id, generation.club_id);
  if (current?.status !== 'completed' || current.r2_key !== key
    || (completeKey && current.complete_r2_key !== completeKey)) {
    return { published: false, generation: current };
  }
  await recordUsage(env, {
    generationId: generation.generation_id,
    attemptId: attempt.attempt_id,
    clubId: generation.club_id,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    eventType: 'output_downloaded',
    provider: current.provider,
    gemsCharged: charged,
    actualCostMicros: actualCost,
  });
  await recordUsage(env, {
    generationId: generation.generation_id,
    attemptId: attempt.attempt_id,
    clubId: generation.club_id,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    eventType: 'generation_completed',
    provider: current.provider,
    gemsCharged: charged,
    actualCostMicros: actualCost,
  });
  return { published: true, generation: current };
}

async function holdAmbiguousSubmission(env, generation, attempt, lease, error) {
  const timestamp = now(env);
  const nextPollAt = timestamp + providerPollMinMs(env);
  await env.PUSH_DB.batch([
    env.PUSH_DB.prepare(`
      UPDATE avatar_generations
      SET next_poll_at = ?, last_poll_at = ?, updated_at = ?,
          lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
      WHERE generation_id = ? AND lease_token = ? AND fencing_token = ? AND status = 'pending'
    `).bind(nextPollAt, timestamp, timestamp, generation.generation_id, lease.token, lease.fencingToken),
    env.PUSH_DB.prepare(`
      UPDATE avatar_attempts
      SET billing_status = CASE WHEN billing_status = 'charged' THEN 'charged' ELSE 'unknown' END,
          error_code = ?, updated_at = ?
      WHERE attempt_id = ? AND status IN ('reserved', 'submitted')
    `).bind(safeProviderCode(error.code), timestamp, attempt.attempt_id),
    reconcileBudgetStatement(env, timestamp),
  ]);
  await recordUsage(env, {
    generationId: generation.generation_id,
    attemptId: attempt.attempt_id,
    clubId: generation.club_id,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    eventType: 'provider_pending',
    errorCode: safeProviderCode(error.code),
  });
  return loadGeneration(env, generation.generation_id, generation.club_id);
}

export async function submitAttempt(env, generation, attempt, lease, provider) {
  if (!await renewLease(env, generation, lease)) throw new AvatarError('LEASE_ACTIVE');
  let payload;
  try {
    payload = JSON.parse(attempt.request_payload_json);
  } catch {
    throw new AvatarError('INTERNAL_ERROR');
  }
  let result;
  try {
    result = await provider.submit({
      ...payload,
      idempotencyKey: attempt.idempotency_key,
      signal: AbortSignal.timeout(providerSubmitTimeoutMs(env)),
    });
  } catch (error) {
    if (error instanceof ProviderError && error.kind === 'ambiguous_submission') {
      return { kind: 'pending', generation: await holdAmbiguousSubmission(env, generation, attempt, lease, error) };
    }
    if (error instanceof ProviderError && error.kind === 'definite_failure') {
      const failed = await finalizeFailed(env, generation, attempt, lease, error);
      throw new AvatarError(safeProviderCode(error.code, 'PROVIDER_UNAVAILABLE'), { details: { generationId: failed?.generation_id } });
    }
    await clearLease(env, generation.generation_id, lease, now(env) + providerPollMinMs(env));
    throw error;
  }

  if (result.kind === 'completed') {
    try {
      const response = result.output instanceof Response ? result.output : new Response(result.output);
       const normalized = await normalizeGeneratedOutput(env, provider, response, outputMaxBytes(env));
       const published = await publishOutput(env, generation, attempt, lease, normalized.fullOutput, {
         gemsCharged: result.gemsCharged,
         gemsRefunded: 0,
         chargeCertain: true,
       }, normalized.completeOutput);
      return { kind: published.published ? 'completed' : 'pending', generation: published.generation };
    } catch (error) {
      if (error instanceof AvatarError) {
        const failed = await finalizeFailed(env, generation, attempt, lease, {
          code: error.code,
          detail: error.code === 'PROVIDER_OUTPUT_INVALID' ? 'output_validation' : null,
          gemsCharged: result.gemsCharged,
          gemsRefunded: 0,
          chargeCertain: true,
        });
        return { kind: 'failed', generation: failed };
      }
      throw error;
    }
  }
  if (result.kind !== 'accepted' || !result.providerRequestId || !result.providerStatusUrl) {
    const failed = await finalizeFailed(env, generation, attempt, lease, { code: 'PROVIDER_UNAVAILABLE', chargeCertain: false });
    return { kind: 'failed', generation: failed };
  }

  const timestamp = now(env);
  const nextPollAt = timestamp + providerPollMinMs(env);
  const gemsCharged = Number.isSafeInteger(result.gemsCharged) ? result.gemsCharged : null;
  await env.PUSH_DB.batch([
    env.PUSH_DB.prepare(`
      UPDATE avatar_generations
      SET provider = ?, provider_model = ?, provider_request_id = ?, provider_status_url = ?,
          next_poll_at = ?, last_poll_at = ?, updated_at = ?,
          lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
      WHERE generation_id = ? AND lease_token = ? AND fencing_token = ?
        AND status = 'pending' AND active_attempt_id = ?
    `).bind(
      provider.name, provider.model, result.providerRequestId, result.providerStatusUrl,
      nextPollAt, timestamp, timestamp, generation.generation_id,
      lease.token, lease.fencingToken, attempt.attempt_id,
    ),
    env.PUSH_DB.prepare(`
      UPDATE avatar_attempts
      SET status = 'submitted', provider_request_id = ?, submitted_at = ?, updated_at = ?,
          billing_status = CASE WHEN ? IS NOT NULL THEN 'charged' ELSE billing_status END,
          provider_gems_charged = COALESCE(?, provider_gems_charged),
          actual_cost_micros = COALESCE(?, actual_cost_micros)
      WHERE attempt_id = ?
        AND EXISTS (
          SELECT 1 FROM avatar_generations
          WHERE generation_id = ? AND provider_request_id = ? AND active_attempt_id = ?
        )
    `).bind(
      result.providerRequestId, timestamp, timestamp,
      gemsCharged, gemsCharged, gemsCharged === null ? null : gemsCharged * creditUnitMicros(env),
      attempt.attempt_id, generation.generation_id, result.providerRequestId, attempt.attempt_id,
    ),
    reconcileBudgetStatement(env, timestamp),
  ]);
  const current = await loadGeneration(env, generation.generation_id, generation.club_id);
  if (current?.provider_request_id !== result.providerRequestId) throw new AvatarError('LEASE_ACTIVE');
  await recordUsage(env, {
    generationId: generation.generation_id,
    attemptId: attempt.attempt_id,
    clubId: generation.club_id,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    eventType: 'provider_submitted',
    provider: provider.name,
    gemsCharged,
    actualCostMicros: gemsCharged === null ? null : gemsCharged * creditUnitMicros(env),
  });
  return { kind: 'pending', generation: current };
}

async function deferRecovery(env, generation, attempt, lease, code = null) {
  const timestamp = now(env);
  const nextPollAt = timestamp + providerPollMinMs(env);
  await env.PUSH_DB.batch([
    env.PUSH_DB.prepare(`
      UPDATE avatar_generations
      SET next_poll_at = ?, last_poll_at = ?, updated_at = ?,
          lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
      WHERE generation_id = ? AND lease_token = ? AND fencing_token = ? AND status = 'pending'
    `).bind(nextPollAt, timestamp, timestamp, generation.generation_id, lease.token, lease.fencingToken),
    env.PUSH_DB.prepare(`
      UPDATE avatar_attempts
      SET billing_status = CASE WHEN billing_status = 'charged' THEN 'charged' ELSE 'unknown' END,
          error_code = COALESCE(?, error_code), updated_at = ?
      WHERE attempt_id = ? AND status IN ('reserved', 'submitted')
    `).bind(code, timestamp, attempt.attempt_id),
    reconcileBudgetStatement(env, timestamp),
  ]);
  return loadGeneration(env, generation.generation_id, generation.club_id);
}

export async function recoverGeneration(env, generationId, clubId, { admin = false } = {}) {
  const initial = await loadGeneration(env, generationId, clubId);
  if (!initial) throw new AvatarError('GENERATION_NOT_FOUND');
  if (initial.status !== 'pending') return initial;
  const timestamp = now(env);
  if (!admin && Number.isSafeInteger(initial.next_poll_at) && initial.next_poll_at > timestamp) return initial;
  const acquired = await acquireLease(env, initial, ['pending']);
  if (!acquired) {
    if (admin) throw new AvatarError('LEASE_ACTIVE');
    return loadGeneration(env, generationId, clubId);
  }
  const { generation, lease } = acquired;
  const attempt = await loadAttempt(env, generation);
  if (!attempt) {
    await clearLease(env, generationId, lease);
    throw new AvatarError('INTERNAL_ERROR');
  }
  const provider = getProvider(env);
  await recordUsage(env, {
    generationId,
    attemptId: attempt.attempt_id,
    clubId,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    eventType: 'recovery_started',
    provider: provider.name,
  });

  if (!generation.provider_request_id) {
    try {
      const result = await submitAttempt(env, generation, attempt, lease, provider);
      return result.generation;
    } catch (error) {
      const current = await loadGeneration(env, generationId, clubId);
      if (current?.status === 'failed') return current;
      await clearLease(env, generationId, lease, now(env) + providerPollMinMs(env));
      throw error;
    }
  }

  if (!await renewLease(env, generation, lease)) throw new AvatarError('LEASE_ACTIVE');
  let result;
  try {
    result = await provider.getStatus({
      providerRequestId: generation.provider_request_id,
      providerStatusUrl: generation.provider_status_url,
      idempotencyKey: attempt.idempotency_key,
      signal: AbortSignal.timeout(providerSubmitTimeoutMs(env)),
    });
  } catch (error) {
    if (error instanceof ProviderError && error.kind === 'pending') {
      return deferRecovery(env, generation, attempt, lease, safeProviderCode(error.code));
    }
    if (error instanceof ProviderError) {
      return finalizeFailed(env, generation, attempt, lease, error);
    }
    await clearLease(env, generationId, lease, now(env) + providerPollMinMs(env));
    throw error;
  }

  if (result.kind === 'pending') {
    const timestampPending = now(env);
    const gemsCharged = Number.isSafeInteger(result.gemsCharged) ? result.gemsCharged : null;
    await env.PUSH_DB.batch([
      env.PUSH_DB.prepare(`
        UPDATE avatar_generations
        SET next_poll_at = ?, last_poll_at = ?, updated_at = ?,
            lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
        WHERE generation_id = ? AND lease_token = ? AND fencing_token = ? AND status = 'pending'
      `).bind(
        timestampPending + providerPollMinMs(env), timestampPending, timestampPending,
        generationId, lease.token, lease.fencingToken,
      ),
      env.PUSH_DB.prepare(`
        UPDATE avatar_attempts
        SET billing_status = CASE WHEN ? IS NOT NULL THEN 'charged' ELSE billing_status END,
            provider_gems_charged = COALESCE(?, provider_gems_charged),
            actual_cost_micros = COALESCE(?, actual_cost_micros), updated_at = ?
        WHERE attempt_id = ?
      `).bind(gemsCharged, gemsCharged, gemsCharged === null ? null : gemsCharged * creditUnitMicros(env), timestampPending, attempt.attempt_id),
      reconcileBudgetStatement(env, timestampPending),
    ]);
    return loadGeneration(env, generationId, clubId);
  }

  if (result.kind === 'failed') return finalizeFailed(env, generation, attempt, lease, result);
  if (result.kind !== 'succeeded') return finalizeFailed(env, generation, attempt, lease, { code: 'PROVIDER_UNAVAILABLE', chargeCertain: false });

  try {
    const response = await provider.downloadOutput({ outputRef: result.outputRef, signal: AbortSignal.timeout(providerSubmitTimeoutMs(env)) });
     const normalized = await normalizeGeneratedOutput(env, provider, response, outputMaxBytes(env));
     const published = await publishOutput(env, generation, attempt, lease, normalized.fullOutput, result, normalized.completeOutput);
    return published.generation;
  } catch (error) {
    if (error instanceof AvatarError || error instanceof ProviderError) {
      return finalizeFailed(env, generation, attempt, lease, {
        code: error.code,
        detail: error.detail || (error.code === 'PROVIDER_OUTPUT_INVALID' ? 'output_validation' : null),
        gemsCharged: result.gemsCharged,
        gemsRefunded: result.gemsRefunded,
        chargeCertain: result.chargeCertain,
      });
    }
    await clearLease(env, generationId, lease, now(env) + leaseMs(env));
    throw error;
  }
}

export async function realignGeneration(env, generationId, clubId) {
  const generation = await loadGeneration(env, generationId, clubId);
  if (!generation || generation.status !== 'completed') {
    throw new AvatarError('GENERATION_NOT_REGENERATABLE');
  }
  if (!generation.r2_key || !generation.complete_r2_key) {
    throw new AvatarError('ASSET_UNAVAILABLE');
  }

  const provider = getProvider(env);
  if (!supportsTransparentVariant(provider)) throw new AvatarError('SERVICE_NOT_CONFIGURED');
  const dimensions = await outputDimensions(provider);
  const completeObject = await env.AVATAR_GENERATED_BUCKET.get(generation.complete_r2_key);
  if (!completeObject?.body) throw new AvatarError('ASSET_UNAVAILABLE');

  const completeOutput = await ensureStorableOutput(
    env,
    await validateOutputResponse(new Response(completeObject.body), outputMaxBytes(env)),
    dimensions,
  );
  const fullOutput = await normalizeFullOutput(env, completeOutput, dimensions);
  await putCandidate(env, generation.r2_key, fullOutput);
  const timestamp = now(env);
  const updated = await env.PUSH_DB.prepare(`
    UPDATE avatar_generations
    SET output_mime = ?, output_bytes = ?, output_sha256 = ?, updated_at = ?
    WHERE generation_id = ? AND club_id = ? AND status = 'completed'
      AND r2_key = ? AND complete_r2_key = ?
  `).bind(
    fullOutput.mimeType, fullOutput.byteSize, fullOutput.sha256, timestamp,
    generationId, clubId, generation.r2_key, generation.complete_r2_key,
  ).run();
  if (updated.meta?.changes !== 1) throw new AvatarError('GENERATION_NOT_REGENERATABLE');
  await recordUsage(env, {
    generationId,
    clubId,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    eventType: 'admin_realign',
    provider: provider.name,
    metadata: { reason: 'normalize_full_asset' },
  });
  return loadGeneration(env, generationId, clubId);
}
