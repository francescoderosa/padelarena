import {
  ATTEMPT_COST_MICROS,
  ATTEMPT_GEMS,
  BUDGET_ID,
  budgetDailyCredits,
  budgetTotalCredits,
  creditUnitMicros,
  dayStart,
  maxAttempts,
  now,
} from './config.js';
import { AvatarError } from './http.js';
import { clearLease } from './leases.js';
import { recordUsage } from './usage.js';

export function reconcileBudgetStatement(env, timestamp = now(env)) {
  const periodStart = dayStart(timestamp);
  return env.PUSH_DB.prepare(`
    UPDATE avatar_budget_accounts
    SET reserved_gems = (
          SELECT COALESCE(SUM(reserved_gems), 0) FROM avatar_attempts
          WHERE billing_status IN ('reserved', 'unknown') AND created_at >= ?
        ),
        spent_gems = (
          SELECT COALESCE(SUM(provider_gems_charged), 0) FROM avatar_attempts
          WHERE billing_status = 'charged' AND created_at >= ?
        ),
        released_gems = (
          SELECT COALESCE(SUM(reserved_gems), 0) FROM avatar_attempts
          WHERE billing_status = 'released' AND created_at >= ?
        ),
        lifetime_spent_gems = (
          SELECT COALESCE(SUM(provider_gems_charged), 0) FROM avatar_attempts
          WHERE billing_status = 'charged'
        ),
        updated_at = ?
    WHERE budget_id = 'global'
  `).bind(periodStart, periodStart, periodStart, timestamp);
}

export async function getBudget(env) {
  return env.PUSH_DB.prepare('SELECT * FROM avatar_budget_accounts WHERE budget_id = ?').bind(BUDGET_ID).first();
}

async function failReservationGeneration(env, generation, lease, code) {
  const timestamp = now(env);
  await env.PUSH_DB.prepare(`
    UPDATE avatar_generations
    SET status = 'failed', error_code = ?, failed_at = ?, updated_at = ?,
        retry_authorized = CASE WHEN ? IN ('BUDGET_EXHAUSTED', 'RATE_LIMITED') THEN 1 ELSE retry_authorized END,
        lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
    WHERE generation_id = ? AND lease_token = ? AND fencing_token = ? AND status = 'pending'
  `).bind(code, timestamp, timestamp, code, generation.generation_id, lease.token, lease.fencingToken).run();
}

export async function reserveAttempt(env, generation, lease, requestPayload, credits = ATTEMPT_GEMS) {
  const timestamp = now(env);
  const periodStart = dayStart(timestamp);
  const periodEnd = periodStart + 86400000;
  const dailyLimit = budgetDailyCredits(env);
  const totalLimit = budgetTotalCredits(env);
  const estimatedCostMicros = credits * creditUnitMicros(env);
  const attemptNo = generation.attempt_count + 1;
  if (attemptNo > maxAttempts(env)) throw new AvatarError('ATTEMPT_LIMIT_REACHED');
  const attemptId = crypto.randomUUID();
  const idempotencyKey = `avatar-v1:${generation.generation_id}:${attemptNo}`;
  const payloadJson = JSON.stringify(requestPayload);

  await env.PUSH_DB.batch([
    env.PUSH_DB.prepare(`
      UPDATE avatar_budget_accounts
      SET period_start = ?, period_end = ?, limit_gems = ?, lifetime_limit_gems = ?,
          reserved_gems = CASE WHEN period_start IS NULL OR period_start <> ? THEN 0 ELSE reserved_gems END,
          spent_gems = CASE WHEN period_start IS NULL OR period_start <> ? THEN 0 ELSE spent_gems END,
          released_gems = CASE WHEN period_start IS NULL OR period_start <> ? THEN 0 ELSE released_gems END,
          updated_at = ?
      WHERE budget_id = 'global'
    `).bind(
      periodStart, periodEnd, dailyLimit, totalLimit,
      periodStart, periodStart, periodStart, timestamp,
    ),
    env.PUSH_DB.prepare(`
      INSERT INTO avatar_attempts (
        attempt_id, generation_id, attempt_no, idempotency_key,
        status, billing_status, reserved_gems, estimated_cost_micros,
        request_payload_json, created_at, updated_at
      )
      SELECT ?, ?, ?, ?, 'reserved', 'reserved', ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM avatar_budget_accounts
        WHERE budget_id = 'global'
          AND limit_gems - spent_gems - reserved_gems >= ?
          AND (
            lifetime_limit_gems IS NULL
            OR (
              lifetime_spent_gems
              + (SELECT COALESCE(SUM(reserved_gems), 0) FROM avatar_attempts
                 WHERE billing_status IN ('reserved', 'unknown'))
              + ? <= lifetime_limit_gems
            )
          )
      )
      AND EXISTS (
        SELECT 1 FROM avatar_generations g
        JOIN avatar_skins s ON s.skin_id = g.skin_id
        WHERE g.generation_id = ? AND g.generation_version = s.generation_version
          AND g.lease_token = ? AND g.fencing_token = ? AND g.attempt_count = ?
          AND g.status IN ('pending', 'failed')
      )
      AND EXISTS (
        SELECT 1 FROM avatar_source_assets
        WHERE club_id = ? AND player_id = ? AND eligibility_status = 'eligible'
      )
    `).bind(
      attemptId, generation.generation_id, attemptNo, idempotencyKey,
      credits, estimatedCostMicros, payloadJson, timestamp, timestamp,
      credits, credits, generation.generation_id, lease.token, lease.fencingToken,
      generation.attempt_count, generation.club_id, generation.player_id,
    ),
    env.PUSH_DB.prepare(`
      UPDATE avatar_generations
      SET active_attempt_id = ?, attempt_count = attempt_count + 1,
          retry_authorized = 0, status = 'pending', provider = NULL, provider_model = NULL,
          provider_request_id = NULL, provider_status_url = NULL,
          error_code = NULL, error_detail = NULL, failed_at = NULL,
          next_poll_at = NULL, last_poll_at = NULL, updated_at = ?
      WHERE generation_id = ? AND lease_token = ? AND fencing_token = ?
        AND attempt_count = ? AND EXISTS (SELECT 1 FROM avatar_attempts WHERE attempt_id = ?)
    `).bind(
      attemptId, timestamp, generation.generation_id, lease.token,
      lease.fencingToken, generation.attempt_count, attemptId,
    ),
    reconcileBudgetStatement(env, timestamp),
  ]);

  const attempt = await env.PUSH_DB.prepare('SELECT * FROM avatar_attempts WHERE attempt_id = ?').bind(attemptId).first();
  if (!attempt) {
    const budget = await getBudget(env);
    const available = budget ? budget.limit_gems - budget.spent_gems - budget.reserved_gems : 0;
    let totalBlocked = false;
    if (budget && budget.lifetime_limit_gems !== null) {
      const reservedAllTime = await env.PUSH_DB.prepare(`
        SELECT COALESCE(SUM(reserved_gems), 0) AS total FROM avatar_attempts
        WHERE billing_status IN ('reserved', 'unknown')
      `).first();
      totalBlocked = budget.lifetime_spent_gems + (reservedAllTime?.total || 0) + credits > budget.lifetime_limit_gems;
    }
    const code = totalBlocked || available < credits ? 'BUDGET_EXHAUSTED' : 'SOURCE_METADATA_INVALID';
    await failReservationGeneration(env, generation, lease, code);
    await recordUsage(env, {
      generationId: generation.generation_id,
      clubId: generation.club_id,
      playerId: generation.player_id,
      skinId: generation.skin_id,
      eventType: code === 'BUDGET_EXHAUSTED' ? 'budget_exhausted' : 'source_rejected',
      errorCode: code,
    });
    throw new AvatarError(code);
  }
  const current = await env.PUSH_DB.prepare('SELECT * FROM avatar_generations WHERE generation_id = ?').bind(generation.generation_id).first();
  if (!current || current.active_attempt_id !== attemptId || current.attempt_count !== attemptNo) {
    await clearLease(env, generation.generation_id, lease);
    throw new AvatarError('LEASE_ACTIVE');
  }
  await recordUsage(env, {
    generationId: generation.generation_id,
    attemptId,
    clubId: generation.club_id,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    eventType: 'attempt_reserved',
    estimatedCostMicros,
    metadata: { attemptNo },
  });
  return { attempt, generation: current };
}

export async function releaseReservedAttempt(env, generation, attempt, lease, code) {
  const timestamp = now(env);
  await env.PUSH_DB.batch([
    env.PUSH_DB.prepare(`
      UPDATE avatar_attempts
      SET status = 'released', billing_status = 'released', error_code = ?, updated_at = ?
      WHERE attempt_id = ? AND status = 'reserved' AND billing_status IN ('reserved', 'unknown')
    `).bind(code, timestamp, attempt.attempt_id),
    env.PUSH_DB.prepare(`
      UPDATE avatar_generations
      SET status = 'failed', error_code = ?, error_detail = NULL, failed_at = ?, updated_at = ?,
          retry_authorized = 1,
          lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
      WHERE generation_id = ? AND lease_token = ? AND fencing_token = ?
        AND EXISTS (SELECT 1 FROM avatar_attempts WHERE attempt_id = ? AND billing_status = 'released')
    `).bind(code, timestamp, timestamp, generation.generation_id, lease.token, lease.fencingToken, attempt.attempt_id),
    reconcileBudgetStatement(env, timestamp),
  ]);
}
