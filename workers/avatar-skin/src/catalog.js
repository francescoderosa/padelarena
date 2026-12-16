import { AvatarError } from './http.js';

export async function getSkin(env, skinId) {
  return env.PUSH_DB.prepare('SELECT * FROM avatar_skins WHERE skin_id = ?').bind(skinId).first();
}

export async function listSkins(env) {
  const { results } = await env.PUSH_DB.prepare('SELECT * FROM avatar_skins ORDER BY skin_id').all();
  return results || [];
}

export function requireActiveSkin(skin, expectedVersion, timestamp) {
  if (!skin || !skin.enabled) throw new AvatarError('SKIN_DISABLED');
  if (Number.isSafeInteger(skin.event_start_at) && timestamp < skin.event_start_at) {
    throw new AvatarError('SKIN_SCHEDULED');
  }
  if (Number.isSafeInteger(skin.event_end_at) && timestamp >= skin.event_end_at) {
    throw new AvatarError('SKIN_EXPIRED');
  }
  if (!Number.isSafeInteger(expectedVersion)) throw new AvatarError('GENERATION_VERSION_REQUIRED');
  if (expectedVersion !== skin.generation_version) {
    throw new AvatarError('GENERATION_VERSION_CHANGED', {
      details: { currentGenerationVersion: skin.generation_version },
    });
  }
  return skin;
}

export async function listCurrentGenerations(env, clubId) {
  const { results } = await env.PUSH_DB.prepare(`
    SELECT g.*
    FROM avatar_generations g
    JOIN avatar_skins s ON s.skin_id = g.skin_id AND s.generation_version = g.generation_version
    WHERE g.club_id = ?
    ORDER BY g.updated_at DESC, g.generation_id
  `).bind(clubId).all();
  return results || [];
}
