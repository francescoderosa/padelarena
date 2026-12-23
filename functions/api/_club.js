const AVATAR_CLUB_IDS = new Set(['controvetro-dev', 'controvetro', 'controvetro-local']);

const AVATAR_WORKER_PATHS = {
  catalog: '/catalog',
  apply: '/apply',
  status: '/status',
  image: '/image',
  'admin-recover': '/admin/recover',
  'admin-reset': '/admin/reset',
  'admin-regenerate': '/admin/skin/regenerate',
  'admin-realign': '/admin/skin/realign',
};

export function clubJsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function resolveRequestContext(request, env, { loadState = true } = {}) {
  const clubId = typeof env.CLUB_STATE_ID === 'string' ? env.CLUB_STATE_ID.trim() : '';
  if (!AVATAR_CLUB_IDS.has(clubId) || !env.PUSH_DB || !env.AVATAR_SKIN_SERVICE) {
    throw clubJsonResponse({ error: 'Servizio avatar non configurato', code: 'SERVICE_NOT_CONFIGURED', retryable: true }, 503);
  }
  if (!loadState) return { clubId, state: null, players: [] };
  const row = await env.PUSH_DB.prepare('SELECT state_json FROM club_state WHERE club_id = ?').bind(clubId).first();
  if (!row) return { clubId, state: { players: [] }, players: [] };
  let state;
  try {
    state = JSON.parse(row.state_json);
  } catch {
    throw clubJsonResponse({ error: 'Stato club non valido', code: 'INTERNAL_ERROR', retryable: false }, 500);
  }
  const players = Array.isArray(state.players) ? state.players.filter(player => player && typeof player.id === 'string') : [];
  return { clubId, state, players };
}

export function avatarOptionsResponse() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
      'Access-Control-Max-Age': '86400',
      'Cache-Control': 'no-store',
    },
  });
}

export async function forwardAvatarRequest({ request, env, clubId, action, body = null, admin = false }) {
  if (typeof env.AVATAR_SKIN_SERVICE?.fetch !== 'function') {
    return clubJsonResponse({ error: 'Service Binding avatar non configurato', code: 'SERVICE_NOT_CONFIGURED', retryable: true }, 503);
  }
  const sourceUrl = new URL(request.url);
  const targetPath = AVATAR_WORKER_PATHS[action] || `/${action}`;
  const targetUrl = new URL(`https://avatar-skin.internal${targetPath}`);
  const generationId = sourceUrl.searchParams.get('generationId');
  if (generationId) targetUrl.searchParams.set('generationId', generationId);
  const variant = sourceUrl.searchParams.get('variant');
  if (variant) targetUrl.searchParams.set('variant', variant);
  const headers = new Headers();
  headers.set('X-Avatar-Club-Id', clubId);
  headers.set('Accept', request.headers.get('Accept') || '*/*');
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) headers.set('CF-Connecting-IP', ip);
  if (admin) {
    headers.set('X-Avatar-Admin-Authenticated', '1');
    const secret = typeof env.PUSH_ADMIN_SECRET === 'string' ? env.PUSH_ADMIN_SECRET : '';
    if (secret) headers.set('X-Avatar-Admin-Secret', secret);
  }
  const init = { method: body === null ? request.method : 'POST', headers };
  if (body !== null) {
    headers.set('Content-Type', 'application/json');
    init.body = body;
  }
  const response = await env.AVATAR_SKIN_SERVICE.fetch(new Request(targetUrl.href, init));
  if (action !== 'image' || !response.ok) return response;

  const responseHeaders = new Headers(response.headers);
  responseHeaders.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}
