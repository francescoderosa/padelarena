import { AvatarError } from './http.js';

export function candidateKey(generation, attempt, fencingToken, mimeType, variant = 'full') {
  const extension = mimeType === 'image/jpeg' ? 'jpg' : 'png';
  const suffix = variant === 'complete' ? '-complete' : '';
  return `avatars/${generation.club_id}/${generation.player_id}/${generation.skin_id}/v${generation.generation_version}/${generation.generation_id}/${attempt.attempt_id}-${fencingToken}${suffix}.${extension}`;
}

export function validateImageVariant(value) {
  if (value === null || value === undefined || value === '') return 'full';
  if (value !== 'full' && value !== 'complete') throw new AvatarError('INVALID_PAYLOAD');
  return value;
}

export async function putCandidate(env, key, output) {
  await env.AVATAR_GENERATED_BUCKET.put(key, output.bytes, {
    httpMetadata: { contentType: output.mimeType },
    customMetadata: { sha256: output.sha256 },
  });
}

export async function deletePublished(env, key) {
  if (typeof key === 'string' && key) await env.AVATAR_GENERATED_BUCKET.delete(key);
}

export async function headPublished(env, generation, variant = 'full') {
  const key = variant === 'complete' ? generation.complete_r2_key : generation.r2_key;
  const mimeType = variant === 'complete' ? generation.complete_output_mime : generation.output_mime;
  const bytes = variant === 'complete' ? generation.complete_output_bytes : generation.output_bytes;
  const sha256 = variant === 'complete' ? generation.complete_output_sha256 : generation.output_sha256;
  if (generation.status !== 'completed' || !key || !sha256) return null;
  const head = await env.AVATAR_GENERATED_BUCKET.head(key);
  if (!head || head.size !== bytes) return null;
  const contentType = head.httpMetadata?.contentType;
  if (contentType && contentType !== mimeType) return null;
  if (head.customMetadata?.sha256 !== sha256) return null;
  return head;
}

export async function requirePublishedHead(env, generation, variant = 'full') {
  const head = await headPublished(env, generation, variant);
  if (!head) throw new AvatarError('ASSET_UNAVAILABLE');
  return head;
}

export async function streamPublished(env, generation, variant = 'full') {
  await requirePublishedHead(env, generation, variant);
  const key = variant === 'complete' ? generation.complete_r2_key : generation.r2_key;
  const mimeType = variant === 'complete' ? generation.complete_output_mime : generation.output_mime;
  const bytes = variant === 'complete' ? generation.complete_output_bytes : generation.output_bytes;
  const sha256 = variant === 'complete' ? generation.complete_output_sha256 : generation.output_sha256;
  const object = await env.AVATAR_GENERATED_BUCKET.get(key);
  if (!object?.body || object.size !== bytes) throw new AvatarError('IMAGE_NOT_FOUND');
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': mimeType,
      'Content-Length': String(bytes),
      ETag: `"${sha256}"`,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
