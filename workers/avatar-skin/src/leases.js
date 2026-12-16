import { leaseMs, now } from './config.js';

export async function loadGeneration(env, generationId, clubId) {
  return env.PUSH_DB.prepare(`
    SELECT * FROM avatar_generations WHERE generation_id = ? AND club_id = ?
  `).bind(generationId, clubId).first();
}

export async function acquireLease(env, generation, expectedStatuses = ['pending']) {
  const timestamp = now(env);
  const owner = crypto.randomUUID();
  const token = crypto.randomUUID();
  const placeholders = expectedStatuses.map(() => '?').join(', ');
  const result = await env.PUSH_DB.prepare(`
    UPDATE avatar_generations
    SET lease_owner = ?, lease_token = ?, lease_expires_at = ?,
        fencing_token = fencing_token + 1, updated_at = ?
    WHERE generation_id = ?
      AND status IN (${placeholders})
      AND (lease_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
  `).bind(
    owner, token, timestamp + leaseMs(env), timestamp,
    generation.generation_id, ...expectedStatuses, timestamp,
  ).run();
  if (result.meta?.changes !== 1) return null;
  const current = await loadGeneration(env, generation.generation_id, generation.club_id);
  if (!current || current.lease_token !== token) return null;
  return {
    generation: current,
    lease: { owner, token, fencingToken: current.fencing_token },
  };
}

export async function renewLease(env, generation, lease) {
  const timestamp = now(env);
  const result = await env.PUSH_DB.prepare(`
    UPDATE avatar_generations
    SET lease_expires_at = ?, updated_at = ?
    WHERE generation_id = ? AND lease_token = ? AND fencing_token = ? AND lease_owner = ?
  `).bind(
    timestamp + leaseMs(env), timestamp, generation.generation_id,
    lease.token, lease.fencingToken, lease.owner,
  ).run();
  return result.meta?.changes === 1;
}

export async function clearLease(env, generationId, lease, nextPollAt = null) {
  const timestamp = now(env);
  return env.PUSH_DB.prepare(`
    UPDATE avatar_generations
    SET lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
        next_poll_at = COALESCE(?, next_poll_at), updated_at = ?
    WHERE generation_id = ? AND lease_token = ? AND fencing_token = ?
  `).bind(nextPollAt, timestamp, generationId, lease.token, lease.fencingToken).run();
}
