import { requireAdminAuth } from '../../_admin.js';
import { avatarOptionsResponse, clubJsonResponse, forwardAvatarRequest, resolveRequestContext } from '../../_club.js';

export async function onRequest(context) {
  const { request, env, params } = context;
  if (request.method === 'OPTIONS') return avatarOptionsResponse();
  const authError = requireAdminAuth(request, env);
  if (authError) return authError;
  if (request.method !== 'POST') {
    return clubJsonResponse({ error: 'Metodo non consentito', code: 'METHOD_NOT_ALLOWED', retryable: false }, 405);
  }
  try {
    const { clubId } = await resolveRequestContext(request, env);
    const generationId = params?.generationId;
    if (typeof generationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(generationId)) {
      return clubJsonResponse({ error: 'Generazione non valida', code: 'INVALID_GENERATION_ID', retryable: false }, 400);
    }
    const requestedAction = new URL(request.url).searchParams.get('action');
    const action = requestedAction === 'reset'
      ? 'admin-reset'
      : requestedAction === 'regenerate'
        ? 'admin-regenerate'
        : requestedAction === 'realign'
          ? 'admin-realign'
        : 'admin-recover';
    return await forwardAvatarRequest({
      request,
      env,
      clubId,
      action,
      body: JSON.stringify({ generationId }),
      admin: true,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    console.error('Avatar admin proxy error');
    return clubJsonResponse({ error: 'Errore interno', code: 'INTERNAL_ERROR', retryable: false }, 500);
  }
}
