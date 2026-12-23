import { requireAdminAuth } from '../../_admin.js';
import { avatarOptionsResponse, clubJsonResponse, forwardAvatarRequest, resolveRequestContext } from '../../_club.js';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const ACTIONS = new Map([
  ['reset', 'admin-reset'],
  ['regenerate', 'admin-regenerate'],
  ['realign', 'admin-realign'],
]);

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === 'OPTIONS') return avatarOptionsResponse();
  const authError = requireAdminAuth(request, env);
  if (authError) return authError;
  if (request.method !== 'POST') {
    return clubJsonResponse({ error: 'Metodo non consentito', code: 'METHOD_NOT_ALLOWED', retryable: false }, 405);
  }
  try {
    const actionName = new URL(request.url).pathname.split('/').filter(Boolean).at(-1);
    const action = ACTIONS.get(actionName);
    if (!action) return clubJsonResponse({ error: 'Operazione non valida', code: 'INVALID_PAYLOAD', retryable: false }, 400);
    const body = await request.json();
    if (!ID_PATTERN.test(body?.generationId)) {
      return clubJsonResponse({ error: 'Generazione non valida', code: 'INVALID_GENERATION_ID', retryable: false }, 400);
    }
    const { clubId } = await resolveRequestContext(request, env);
    return await forwardAvatarRequest({
      request, env, clubId, action, body: JSON.stringify({ generationId: body.generationId }), admin: true,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return clubJsonResponse({ error: 'Payload JSON non valido', code: 'INVALID_JSON', retryable: false }, 400);
  }
}
