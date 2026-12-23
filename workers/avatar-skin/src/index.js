import { getSkin } from './catalog.js';
import { assertBaseService, now, requireClubId } from './config.js';
import { generationDto } from './dto.js';
import { checkRegistry } from './eligibility.js';
import {
  applyGeneration,
  catalogGeneration,
  imageGeneration,
  regenerateGeneration,
  resetGeneration,
  statusGeneration,
} from './generations.js';
import { AvatarError, errorResponse, readJsonBody, successResponse, validateId } from './http.js';
import { realignGeneration, recoverGeneration } from './recovery.js';
import { validateImageVariant } from './r2.js';

function routeAction(pathname) {
  const normalized = pathname.replace(/\/$/, '');
  const routes = {
    '/catalog': 'catalog',
    '/api/avatar-skins/catalog': 'catalog',
    '/apply': 'apply',
    '/api/avatar-skins/apply': 'apply',
    '/status': 'status',
    '/api/avatar-skins/status': 'status',
    '/image': 'image',
    '/api/avatar-skins/image': 'image',
    '/admin/recover': 'admin-recover',
    '/api/admin/avatar-skins/recover': 'admin-recover',
    '/admin/reset': 'admin-reset',
    '/api/admin/avatar-skins/reset': 'admin-reset',
    '/admin/skin/reset': 'admin-reset',
    '/api/admin/skin/reset': 'admin-reset',
    '/admin/skin/regenerate': 'admin-regenerate',
    '/api/admin/skin/regenerate': 'admin-regenerate',
    '/admin/skin/realign': 'admin-realign',
    '/api/admin/skin/realign': 'admin-realign',
  };
  return routes[normalized] || null;
}

async function adminDto(env, clubId, generation) {
  const [skin, registryResult] = await Promise.all([
    getSkin(env, generation.skin_id),
    checkRegistry(env, clubId, generation.player_id),
  ]);
  return generationDto(generation, skin, registryResult.eligible, now(env));
}

export default {
  async fetch(request, env) {
    try {
      if (!assertBaseService(env)) throw new AvatarError('SERVICE_NOT_CONFIGURED');
      const clubId = requireClubId(request, env);
      if (!clubId) throw new AvatarError('SERVICE_NOT_CONFIGURED');
      const url = new URL(request.url);
      const action = routeAction(url.pathname) || url.searchParams.get('action');

      if (action === 'catalog' && request.method === 'GET') {
        return successResponse(await catalogGeneration(env, clubId));
      }
      if (action === 'apply' && request.method === 'POST') {
        const body = await readJsonBody(request);
        const result = await applyGeneration(request, env, clubId, body);
        if (result.kind === 'failed') throw new AvatarError(result.generation?.error_code || 'PROVIDER_UNAVAILABLE');
        const skin = await getSkin(env, result.generation.skin_id);
        const dto = generationDto(result.generation, skin, true, now(env));
        if (result.kind === 'completed') return successResponse({ generation: dto }, 200);
        return successResponse({ generation: dto }, 202, { 'Retry-After': '2' });
      }
      if (action === 'status' && request.method === 'GET') {
        const generationId = validateId(url.searchParams.get('generationId'), 'generation');
        const result = await statusGeneration(env, clubId, generationId);
        return successResponse({
          serverTime: new Date(now(env)).toISOString(),
          currentGenerationVersion: result.skin?.generation_version || null,
          generation: result.dto,
        });
      }
      if (action === 'image' && request.method === 'GET') {
        return await imageGeneration(
          env,
          clubId,
          validateId(url.searchParams.get('generationId'), 'generation'),
          validateImageVariant(url.searchParams.get('variant')),
        );
      }
      if (action === 'admin-recover' || action === 'admin-reset' || action === 'admin-regenerate' || action === 'admin-realign') {
        if (request.method !== 'POST') throw new AvatarError('METHOD_NOT_ALLOWED');
        const adminSecret = typeof env.PUSH_ADMIN_SECRET === 'string' ? env.PUSH_ADMIN_SECRET : '';
        const adminAuthorized = adminSecret
          ? request.headers.get('X-Avatar-Admin-Secret') === adminSecret
          : request.headers.get('X-Avatar-Admin-Authenticated') === '1';
        if (!adminAuthorized) throw new AvatarError('ADMIN_REQUIRED');
        const body = await readJsonBody(request);
        const generationId = validateId(body.generationId, 'generation');
        const generation = action === 'admin-reset'
          ? await resetGeneration(env, clubId, generationId)
          : action === 'admin-regenerate'
            ? await regenerateGeneration(env, clubId, generationId)
            : action === 'admin-realign'
              ? await realignGeneration(env, generationId, clubId)
              : await recoverGeneration(env, generationId, clubId, { admin: true });
        return successResponse(
          { generation: await adminDto(env, clubId, generation) },
          generation.status === 'pending' ? 202 : 200,
          generation.status === 'pending' ? { 'Retry-After': '2' } : {},
        );
      }
      throw new AvatarError('INVALID_PAYLOAD');
    } catch (error) {
      if (!(error instanceof AvatarError)) {
        console.error(JSON.stringify({ event: 'avatar_internal_error', message: String(error?.message || error).slice(0, 160) }));
      }
      return errorResponse(error);
    }
  },
};
