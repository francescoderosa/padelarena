import { AvatarError } from './http.js';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP_TAG = [0x57, 0x45, 0x42, 0x50];

function hasPrefix(bytes, signature, offset = 0) {
  return bytes.length >= offset + signature.length
    && signature.every((value, index) => bytes[offset + index] === value);
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}

export function detectOutputMime(bytes) {
  if (hasPrefix(bytes, PNG_SIGNATURE)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (hasPrefix(bytes, WEBP_RIFF) && hasPrefix(bytes, WEBP_TAG, 8)) return 'image/webp';
  return null;
}

export async function transcodeToPng(env, bytes, mimeType) {
  const images = env.IMAGES;
  if (!images?.input) throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  const response = (await images
    .input(new Blob([bytes], { type: mimeType }).stream())
    .output({ format: 'image/png' })).response();
  const png = new Uint8Array(await response.arrayBuffer());
  if (png.length === 0 || detectOutputMime(png) !== 'image/png') throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  return png;
}

export async function removeBackground(env, bytes, mimeType, dimensions = null) {
  const images = env.IMAGES;
  if (!images?.input) throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  let transformer = images
    .input(new Blob([bytes], { type: mimeType }).stream())
    .transform({ segment: 'foreground' });
  if (dimensions) {
    transformer = transformer
      .transform({ trim: 'border' })
      .transform({ ...dimensions, fit: 'contain' });
  }
  const response = (await transformer.output({ format: 'image/png' })).response();
  const output = new Uint8Array(await response.arrayBuffer());
  if (output.length === 0 || detectOutputMime(output) !== 'image/png') {
    throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  }
  return output;
}

export async function fitOutputWithin(env, output, { width, height }) {
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  }
  const images = env.IMAGES;
  if (!images?.input) throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  const format = output.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const response = (await images
    .input(new Blob([output.bytes], { type: output.mimeType }).stream())
    .transform({ width, height, fit: 'scale-down' })
    .output({ format })).response();
  const bytes = new Uint8Array(await response.arrayBuffer());
  const mimeType = detectOutputMime(bytes);
  if (bytes.length === 0 || (mimeType !== 'image/png' && mimeType !== 'image/jpeg')) {
    throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  }
  return { bytes, mimeType, byteSize: bytes.length, sha256: await sha256Hex(bytes) };
}

export async function ensureStorableOutput(env, output, dimensions = null) {
  let normalized = output;
  if (normalized.mimeType === 'image/webp') {
    const bytes = await transcodeToPng(env, normalized.bytes, normalized.mimeType);
    normalized = { bytes, mimeType: 'image/png', byteSize: bytes.length, sha256: await sha256Hex(bytes) };
  } else if (normalized.mimeType !== 'image/png' && normalized.mimeType !== 'image/jpeg') {
    throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  }
  return dimensions ? fitOutputWithin(env, normalized, dimensions) : normalized;
}

export async function readResponseBytes(response, maxBytes, tooLargeCode = 'PROVIDER_OUTPUT_TOO_LARGE') {
  const declaredHeader = response.headers.get('Content-Length');
  const declared = declaredHeader === null ? null : Number(declaredHeader);
  if (declared !== null && Number.isFinite(declared) && declared > maxBytes) {
    try { await response.body?.cancel(); } catch { /* body already closed */ }
    throw new AvatarError(tooLargeCode);
  }
  if (!response.body) throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AvatarError(tooLargeCode);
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
  return bytes;
}

export async function validateOutputResponse(response, maxBytes) {
  const bytes = await readResponseBytes(response, maxBytes);
  const mimeType = detectOutputMime(bytes);
  if (bytes.length === 0 || !mimeType) throw new AvatarError('PROVIDER_OUTPUT_INVALID');
  return {
    bytes,
    mimeType,
    byteSize: bytes.length,
    sha256: await sha256Hex(bytes),
  };
}
