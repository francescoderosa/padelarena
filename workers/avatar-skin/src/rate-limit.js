import { integerConfig, now } from './config.js';
import { releaseReservedAttempt } from './budget.js';
import { AvatarError } from './http.js';
import { sha256Hex } from './images.js';
import { recordUsage } from './usage.js';

async function ipBucket(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const salt = env.AVATAR_RATE_LIMIT_SALT;
  if (typeof salt !== 'string' || salt.length < 16) throw new AvatarError('SERVICE_NOT_CONFIGURED');
  const digest = await sha256Hex(new TextEncoder().encode(`${salt}:${ip}`));
  return `submit:ip:${digest}`;
}

async function bucketsFor(request, env, generation) {
  const timestamp = now(env);
  return [
    {
      key: `submit:player:${generation.club_id}:${generation.player_id}`,
      limit: integerConfig(env, 'AVATAR_RATE_PLAYER_PER_HOUR', 3),
      duration: 3600000,
    },
    {
      key: `submit:club:${generation.club_id}`,
      limit: integerConfig(env, 'AVATAR_RATE_CLUB_PER_HOUR', 20),
      duration: 3600000,
    },
    {
      key: await ipBucket(request, env),
      limit: integerConfig(env, 'AVATAR_RATE_IP_PER_HOUR', 10),
      duration: 3600000,
    },
    {
      key: 'submit:global',
      limit: integerConfig(env, 'AVATAR_RATE_GLOBAL_PER_DAY', 40),
      duration: 86400000,
    },
  ].map(bucket => ({
    ...bucket,
    windowStart: Math.floor(timestamp / bucket.duration) * bucket.duration,
  }));
}

export async function acquireRateLimits(request, env, generation, attempt, lease) {
  const timestamp = now(env);
  const buckets = await bucketsFor(request, env, generation);
  const statements = buckets.map(bucket => env.PUSH_DB.prepare(`
    INSERT INTO avatar_rate_windows (bucket_key, window_start, request_count, expires_at)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(bucket_key, window_start) DO UPDATE SET
      request_count = avatar_rate_windows.request_count + 1
    WHERE avatar_rate_windows.request_count < ?
    RETURNING request_count, expires_at
  `).bind(bucket.key, bucket.windowStart, bucket.windowStart + bucket.duration, bucket.limit));
  const results = await env.PUSH_DB.batch(statements);
  const denied = [];
  const acquired = [];
  results.forEach((result, index) => {
    if (result.results?.[0]) acquired.push(buckets[index]);
    else denied.push(buckets[index]);
  });
  if (!denied.length) return;

  if (acquired.length) {
    await env.PUSH_DB.batch(acquired.map(bucket => env.PUSH_DB.prepare(`
      UPDATE avatar_rate_windows
      SET request_count = request_count - 1
      WHERE bucket_key = ? AND window_start = ? AND request_count > 0
    `).bind(bucket.key, bucket.windowStart)));
  }
  await releaseReservedAttempt(env, generation, attempt, lease, 'RATE_LIMITED');
  const retryAfterSeconds = Math.max(1, Math.ceil((Math.min(...denied.map(bucket => bucket.windowStart + bucket.duration)) - timestamp) / 1000));
  await recordUsage(env, {
    generationId: generation.generation_id,
    attemptId: attempt.attempt_id,
    clubId: generation.club_id,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    eventType: 'rate_limited',
    errorCode: 'RATE_LIMITED',
  });
  throw new AvatarError('RATE_LIMITED', { details: { retryAfterSeconds } });
}
