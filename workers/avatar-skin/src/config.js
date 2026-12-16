export const ATTEMPT_GEMS = 27;
export const ATTEMPT_COST_MICROS = 27000;
export const BUDGET_ID = 'global';
export const DEFAULT_OUTPUT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_SOURCE_MAX_BYTES = 10 * 1024 * 1024;
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const CLUB_IDS = new Set(['controvetro-dev', 'controvetro', 'controvetro-local']);

export function now(env) {
  return env.ENVIRONMENT === 'test' && Number.isSafeInteger(env.AVATAR_TEST_NOW)
    ? env.AVATAR_TEST_NOW
    : Date.now();
}

export function integerConfig(env, key, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const value = env[key] === undefined ? fallback : Number(env[key]);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Configurazione ${key} non valida`);
  }
  return value;
}

export function requireClubId(request, env) {
  const configured = typeof env.CLUB_STATE_ID === 'string' ? env.CLUB_STATE_ID.trim() : '';
  const provided = request.headers.get('X-Avatar-Club-Id') || '';
  if (!CLUB_IDS.has(configured) || provided !== configured) return null;
  return configured;
}

export function assertBaseService(env) {
  if (env.AVATAR_ENABLED !== 'true' || !env.PUSH_DB || !env.AVATAR_GENERATED_BUCKET) return false;
  return CLUB_IDS.has(env.CLUB_STATE_ID);
}

export function sourceMaxBytes(env) {
  return integerConfig(env, 'AVATAR_SOURCE_MAX_BYTES', DEFAULT_SOURCE_MAX_BYTES);
}

export function outputMaxBytes(env) {
  return integerConfig(env, 'AVATAR_OUTPUT_MAX_BYTES', DEFAULT_OUTPUT_MAX_BYTES, { max: DEFAULT_OUTPUT_MAX_BYTES });
}

export function providerPollMinMs(env) {
  return integerConfig(env, 'AVATAR_PROVIDER_POLL_MIN_MS', 30000, { min: 0 });
}

export function leaseMs(env) {
  return integerConfig(env, 'AVATAR_LEASE_MS', 60000);
}

export function maxAttempts(env) {
  return integerConfig(env, 'AVATAR_MAX_ATTEMPTS', 3, { max: 3 });
}

export const DEFAULT_BUDGET_DAILY_CREDITS = 110;
export const DEFAULT_CREDIT_USD_MICROS = 1000;

export function budgetDailyCredits(env) {
  return integerConfig(env, 'AVATAR_BUDGET_DAILY_CREDITS', DEFAULT_BUDGET_DAILY_CREDITS);
}

export function budgetTotalCredits(env) {
  const raw = env.AVATAR_BUDGET_TOTAL_CREDITS;
  if (raw === undefined || raw === null || raw === '') return null;
  return integerConfig(env, 'AVATAR_BUDGET_TOTAL_CREDITS', 0);
}

export function creditUnitMicros(env) {
  return integerConfig(env, 'AVATAR_CREDIT_USD_MICROS', DEFAULT_CREDIT_USD_MICROS);
}

export function providerSubmitTimeoutMs(env) {
  return integerConfig(env, 'AVATAR_PROVIDER_SUBMIT_TIMEOUT_MS', 20000);
}

export function dayStart(timestamp) {
  return Math.floor(timestamp / 86400000) * 86400000;
}

export function nextIso(value) {
  return Number.isSafeInteger(value) ? new Date(value).toISOString() : null;
}
