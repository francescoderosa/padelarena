import { avatarOptionsResponse, clubJsonResponse, forwardAvatarRequest, resolveRequestContext } from './_club.js';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const ACTIONS = new Set(['catalog', 'apply', 'status', 'image']);

function requestedAction(request) {
  const url = new URL(request.url);
  const queryAction = url.searchParams.get('action');
  if (ACTIONS.has(queryAction)) return queryAction;
  const suffix = url.pathname.split('/').filter(Boolean).at(-1);
  if (ACTIONS.has(suffix)) return suffix;
  return request.method === 'POST' ? 'apply' : 'catalog';
}

async function readApplyBody(request) {
  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    throw clubJsonResponse({ error: 'Payload non valido', code: 'INVALID_PAYLOAD', retryable: false }, 400);
  }
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > 4096) {
    throw clubJsonResponse({ error: 'Payload troppo grande', code: 'INVALID_PAYLOAD', retryable: false }, 400);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > 4096) {
    throw clubJsonResponse({ error: 'Payload troppo grande', code: 'INVALID_PAYLOAD', retryable: false }, 400);
  }
  return text;
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === 'OPTIONS') return avatarOptionsResponse();
  if (!['GET', 'POST'].includes(request.method)) {
    return clubJsonResponse({ error: 'Metodo non consentito', code: 'METHOD_NOT_ALLOWED', retryable: false }, 405);
  }
  try {
    const action = requestedAction(request);
    const { clubId, players } = await resolveRequestContext(request, env, { loadState: action !== 'image' });
    if ((action === 'apply' && request.method !== 'POST') || (action !== 'apply' && request.method !== 'GET')) {
      return clubJsonResponse({ error: 'Metodo non consentito', code: 'METHOD_NOT_ALLOWED', retryable: false }, 405);
    }
    let body = null;
    if (action === 'apply') {
      body = await readApplyBody(request);
      let payload;
      try { payload = JSON.parse(body); } catch {
        return clubJsonResponse({ error: 'Payload JSON non valido', code: 'INVALID_JSON', retryable: false }, 400);
      }
      if (!ID_PATTERN.test(payload?.playerId) || !ID_PATTERN.test(payload?.skinId)
        || !Number.isSafeInteger(payload?.expectedGenerationVersion)) {
        return clubJsonResponse({ error: 'Payload non valido', code: 'INVALID_PAYLOAD', retryable: false }, 400);
      }
      if (!players.some(player => player.id === payload.playerId)) {
        return clubJsonResponse({ error: 'Player non trovato nel club', code: 'PLAYER_NOT_FOUND', retryable: false }, 404);
      }
    }
    return await forwardAvatarRequest({ request, env, clubId, action, body });
  } catch (error) {
    if (error instanceof Response) return error;
    console.error('Avatar Pages proxy error');
    return clubJsonResponse({ error: 'Errore interno', code: 'INTERNAL_ERROR', retryable: false }, 500);
  }
}
