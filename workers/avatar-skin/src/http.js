import { ID_PATTERN } from './config.js';

export const PUBLIC_ERROR_HTTP = {
  INVALID_JSON: 400,
  INVALID_PAYLOAD: 400,
  INVALID_PLAYER_ID: 400,
  INVALID_SKIN_ID: 400,
  INVALID_GENERATION_ID: 400,
  GENERATION_VERSION_REQUIRED: 400,
  METHOD_NOT_ALLOWED: 405,
  ADMIN_REQUIRED: 401,
  CONTEXT_FORBIDDEN: 403,
  PLAYER_NOT_FOUND: 404,
  GENERATION_NOT_FOUND: 404,
  IMAGE_NOT_FOUND: 404,
  GENERATION_VERSION_CHANGED: 409,
  GENERATION_FAILED: 409,
  ATTEMPT_LIMIT_REACHED: 409,
  GENERATION_NOT_RESETTABLE: 409,
  GENERATION_NOT_REGENERATABLE: 409,
  LEASE_ACTIVE: 409,
  SKIN_SCHEDULED: 410,
  SKIN_EXPIRED: 410,
  SKIN_DISABLED: 410,
  SOURCE_NOT_REGISTERED: 422,
  SOURCE_MISSING: 422,
  SOURCE_PLACEHOLDER: 422,
  SOURCE_DISABLED: 422,
  SOURCE_METADATA_INVALID: 422,
  SOURCE_INTEGRITY_MISMATCH: 422,
  PROVIDER_CONTENT_FILTERED: 422,
  RATE_LIMITED: 429,
  BUDGET_EXHAUSTED: 429,
  SOURCE_UNAVAILABLE: 502,
  PROVIDER_UNAVAILABLE: 502,
  PROVIDER_OUTPUT_INVALID: 502,
  PROVIDER_OUTPUT_TOO_LARGE: 502,
  OUTPUT_DOWNLOAD_FAILED: 502,
  OUTPUT_RETENTION_EXPIRED: 502,
  ASSET_UNAVAILABLE: 502,
  SERVICE_NOT_CONFIGURED: 503,
  SOURCE_TIMEOUT: 504,
  PROVIDER_TIMEOUT: 504,
  INTERNAL_ERROR: 500,
};

const ERROR_MESSAGES = {
  INVALID_JSON: 'Payload JSON non valido',
  INVALID_PAYLOAD: 'Payload non valido',
  GENERATION_VERSION_REQUIRED: 'Versione generazione obbligatoria',
  GENERATION_VERSION_CHANGED: 'La versione della skin e\' cambiata',
  GENERATION_FAILED: 'La generazione richiede un reset amministrativo',
  ATTEMPT_LIMIT_REACHED: 'Numero massimo di tentativi raggiunto',
  GENERATION_NOT_RESETTABLE: 'La generazione non puo\' essere resettata',
  GENERATION_NOT_REGENERATABLE: 'La generazione non puo\' essere rigenerata',
  LEASE_ACTIVE: 'Operazione gia\' in corso',
  SKIN_SCHEDULED: 'La skin non e\' ancora disponibile',
  SKIN_EXPIRED: 'La skin e\' scaduta',
  SKIN_DISABLED: 'La skin non e\' disponibile',
  PLAYER_NOT_FOUND: 'Player non trovato nel club',
  GENERATION_NOT_FOUND: 'Generazione non trovata',
  IMAGE_NOT_FOUND: 'Immagine non trovata',
  SOURCE_NOT_REGISTERED: 'Sorgente avatar non registrata',
  SOURCE_MISSING: 'Immagine full-body sorgente mancante',
  SOURCE_PLACEHOLDER: 'La sorgente non puo\' essere un placeholder',
  SOURCE_DISABLED: 'Sorgente avatar disabilitata',
  SOURCE_METADATA_INVALID: 'Metadata sorgente non validi',
  SOURCE_INTEGRITY_MISMATCH: 'La sorgente non coincide col manifest',
  PROVIDER_CONTENT_FILTERED: 'La generazione e\' stata rifiutata dal filtro di sicurezza del provider',
  SOURCE_UNAVAILABLE: 'Sorgente temporaneamente non disponibile',
  SOURCE_TIMEOUT: 'Timeout lettura sorgente',
  RATE_LIMITED: 'Troppe nuove generazioni richieste',
  BUDGET_EXHAUSTED: 'Budget generazioni esaurito',
  PROVIDER_UNAVAILABLE: 'Provider temporaneamente non disponibile',
  PROVIDER_TIMEOUT: 'Timeout provider',
  PROVIDER_OUTPUT_INVALID: 'Output provider non valido',
  PROVIDER_OUTPUT_TOO_LARGE: 'Output provider troppo grande',
  OUTPUT_DOWNLOAD_FAILED: 'Download output non riuscito',
  OUTPUT_RETENTION_EXPIRED: 'Output provider non piu\' disponibile',
  ASSET_UNAVAILABLE: 'Asset generato non disponibile',
  SERVICE_NOT_CONFIGURED: 'Servizio avatar non configurato',
  ADMIN_REQUIRED: 'Autenticazione amministrativa richiesta',
  METHOD_NOT_ALLOWED: 'Metodo non consentito',
};

const DETAIL_KEYS = new Set(['currentGenerationVersion', 'retryAfterSeconds', 'generation']);
const RETRYABLE_CODES = new Set([
  'RATE_LIMITED', 'SOURCE_UNAVAILABLE', 'SOURCE_TIMEOUT', 'PROVIDER_UNAVAILABLE',
  'PROVIDER_TIMEOUT', 'OUTPUT_DOWNLOAD_FAILED', 'ASSET_UNAVAILABLE', 'SERVICE_NOT_CONFIGURED',
]);

export class AvatarError extends Error {
  constructor(code, { details = null, cause = null } = {}) {
    super(code, { cause });
    this.name = 'AvatarError';
    this.code = PUBLIC_ERROR_HTTP[code] ? code : 'INTERNAL_ERROR';
    this.details = details;
  }
}

export function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

export function successResponse(data, status = 200, headers = {}) {
  return jsonResponse({ apiVersion: 1, ...data }, status, headers);
}

export function errorResponse(error) {
  const normalized = error instanceof AvatarError ? error : new AvatarError('INTERNAL_ERROR');
  const code = normalized.code;
  const status = PUBLIC_ERROR_HTTP[code] || 500;
  const details = {};
  for (const [key, value] of Object.entries(normalized.details || {})) {
    if (DETAIL_KEYS.has(key)) details[key] = value;
  }
  const body = {
    error: ERROR_MESSAGES[code] || 'Errore interno',
    code,
    retryable: RETRYABLE_CODES.has(code),
  };
  if (Object.keys(details).length) body.details = details;
  const headers = {};
  if (code === 'RATE_LIMITED') {
    const seconds = Math.max(1, Number(details.retryAfterSeconds) || 1);
    details.retryAfterSeconds = seconds;
    body.details = details;
    headers['Retry-After'] = String(seconds);
  }
  return jsonResponse(body, status, headers);
}

export function validateId(value, kind) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    const code = {
      player: 'INVALID_PLAYER_ID',
      skin: 'INVALID_SKIN_ID',
      generation: 'INVALID_GENERATION_ID',
    }[kind] || 'INVALID_PAYLOAD';
    throw new AvatarError(code);
  }
  return value;
}

export async function readJsonBody(request, maxBytes = 4096) {
  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.toLowerCase().startsWith('application/json')) throw new AvatarError('INVALID_PAYLOAD');
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new AvatarError('INVALID_PAYLOAD');
  if (!request.body) throw new AvatarError('INVALID_JSON');
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AvatarError('INVALID_PAYLOAD');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return body;
  } catch {
    throw new AvatarError('INVALID_JSON');
  }
}
