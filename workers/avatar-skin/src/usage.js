import { now } from './config.js';

export function usageStatement(env, event, timestamp = now(env)) {
  const metadata = event.metadata && typeof event.metadata === 'object'
    ? JSON.stringify(Object.fromEntries(Object.entries(event.metadata).filter(([key]) => ['joined', 'cacheHit', 'reason', 'attemptNo'].includes(key))))
    : null;
  return env.PUSH_DB.prepare(`
    INSERT INTO avatar_usage_events (
      event_id, generation_id, attempt_id, club_id, player_id, skin_id,
      event_type, provider, duration_ms, gems_charged, estimated_cost_micros,
      actual_cost_micros, error_code, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    crypto.randomUUID(),
    event.generationId || null,
    event.attemptId || null,
    event.clubId || null,
    event.playerId || null,
    event.skinId || null,
    event.eventType,
    event.provider || null,
    Number.isSafeInteger(event.durationMs) ? event.durationMs : null,
    Number.isSafeInteger(event.gemsCharged) ? event.gemsCharged : null,
    Number.isSafeInteger(event.estimatedCostMicros) ? event.estimatedCostMicros : null,
    Number.isSafeInteger(event.actualCostMicros) ? event.actualCostMicros : null,
    typeof event.errorCode === 'string' ? event.errorCode.slice(0, 64) : null,
    metadata,
    timestamp,
  );
}

export async function recordUsage(env, event) {
  await usageStatement(env, event).run();
}
