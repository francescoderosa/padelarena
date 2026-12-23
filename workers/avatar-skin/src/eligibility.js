import registry from '../source-registry.json' with { type: 'json' };
import manifest from '../source-manifest.json' with { type: 'json' };
import { sourceMaxBytes } from './config.js';
import { AvatarError } from './http.js';
import { detectOutputMime, readResponseBytes, sha256Hex } from './images.js';

const manifestRecords = new Map(manifest.records.map(record => [`${record.clubId}:${record.playerId}`, record]));
const placeholderHashes = new Set(manifest.placeholderHashes || []);

export async function readClubPlayers(env, clubId) {
  const row = await env.PUSH_DB.prepare('SELECT state_json FROM club_state WHERE club_id = ?').bind(clubId).first();
  if (!row) return [];
  try {
    const state = JSON.parse(row.state_json);
    return Array.isArray(state.players)
      ? state.players.filter(player => player && typeof player.id === 'string')
      : [];
  } catch {
    throw new AvatarError('INTERNAL_ERROR');
  }
}

export async function requirePlayer(env, clubId, playerId) {
  const players = await readClubPlayers(env, clubId);
  if (!players.some(player => player.id === playerId)) throw new AvatarError('PLAYER_NOT_FOUND');
}

function registryEntry(clubId, playerId) {
  return registry.clubs[clubId]?.find(entry => entry.playerId === playerId) || null;
}

function manifestClubIdFor(env, clubId) {
  const alias = typeof env.SOURCE_CLUB_ALIAS === 'string' ? env.SOURCE_CLUB_ALIAS.trim() : '';
  return alias || clubId;
}

export async function sourceRow(env, clubId, playerId) {
  return env.PUSH_DB.prepare(`
    SELECT * FROM avatar_source_assets WHERE club_id = ? AND player_id = ?
  `).bind(clubId, playerId).first();
}

export async function checkRegistry(env, clubId, playerId) {
  const manifestClubId = manifestClubIdFor(env, clubId);
  const entry = registryEntry(manifestClubId, playerId);
  if (!entry) return { eligible: false, reasonCode: 'SOURCE_NOT_REGISTERED' };
  const record = manifestRecords.get(`${manifestClubId}:${playerId}`);
  if (!record) return { eligible: false, reasonCode: 'SOURCE_NOT_REGISTERED' };
  if (record.eligibilityStatus !== 'eligible') {
    return { eligible: false, reasonCode: record.reasonCode || 'SOURCE_METADATA_INVALID' };
  }
  if (!entry.enabled) return { eligible: false, reasonCode: 'SOURCE_DISABLED' };

  const row = await sourceRow(env, clubId, playerId);
  const expectedPath = `assets/players/${playerId}_full.webp`;
  const valid = row
    && row.eligibility_status === 'eligible'
    && row.manifest_version === registry.manifestVersion
    && record.manifestVersion === registry.manifestVersion
    && row.asset_path === expectedPath
    && record.assetPath === expectedPath
    && row.sha256 === record.sha256
    && /^[a-f0-9]{64}$/.test(row.sha256 || '')
    && !placeholderHashes.has(row.sha256)
    && row.byte_size === record.byteSize
    && row.byte_size > 0
    && row.mime_type === 'image/webp'
    && record.mimeType === 'image/webp'
    && record.completeAssetPath === `assets/players/${playerId}_complete.webp`
    && /^[a-f0-9]{64}$/.test(record.completeSha256 || '')
    && record.completeByteSize > 0
    && record.completeMimeType === 'image/webp';
  if (!valid) return { eligible: false, reasonCode: 'SOURCE_METADATA_INVALID' };
  return { eligible: true, reasonCode: null, source: record };
}

export function sourceUrlFor(env, playerId, variant = 'complete') {
  const base = typeof env.AVATAR_SOURCE_BASE_URL === 'string' ? env.AVATAR_SOURCE_BASE_URL.replace(/\/$/, '') : '';
  const url = new URL(`${base}/assets/players/${encodeURIComponent(playerId)}_${variant}.webp`);
  const allowedOrigins = String(env.AVATAR_SOURCE_ALLOWED_ORIGINS || '')
    .split(',').map(value => value.trim()).filter(Boolean);
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (!allowedOrigins.includes(url.origin)
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) {
    throw new AvatarError('SERVICE_NOT_CONFIGURED');
  }
  return url.href;
}

export async function preflightSource(env, clubId, playerId) {
  const registryResult = await checkRegistry(env, clubId, playerId);
  if (!registryResult.eligible) throw new AvatarError(registryResult.reasonCode);
  if (env.AVATAR_SOURCE_BUCKET?.get) {
    const sourceKey = registryResult.source.completeAssetPath;
    const object = await env.AVATAR_SOURCE_BUCKET.get(sourceKey);
    if (!object) throw new AvatarError('SOURCE_MISSING');
    let bytes;
    try {
      bytes = new Uint8Array(await object.arrayBuffer());
    } catch {
      throw new AvatarError('SOURCE_UNAVAILABLE');
    }
    const { source } = registryResult;
    if (bytes.length !== source.completeByteSize || detectOutputMime(bytes) !== source.completeMimeType) {
      throw new AvatarError('SOURCE_INTEGRITY_MISMATCH');
    }
    const hash = await sha256Hex(bytes);
    if (hash !== source.completeSha256 || placeholderHashes.has(hash)) {
      throw new AvatarError('SOURCE_INTEGRITY_MISMATCH');
    }
    return { source, sourceUrl: `r2://${sourceKey}` };
  }
  const sourceUrl = sourceUrlFor(env, playerId, 'complete');
  let response;
  try {
    response = await fetch(sourceUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'image/webp' },
    });
  } catch (error) {
    console.warn(JSON.stringify({
      event: 'avatar_source_fetch_failed',
      sourceUrl,
      errorName: error?.name || 'unknown',
      errorMessage: String(error?.message || error).slice(0, 160),
    }));
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new AvatarError('SOURCE_TIMEOUT');
    throw new AvatarError('SOURCE_UNAVAILABLE');
  }
  if (!response.ok || (response.status >= 300 && response.status < 400)) {
    console.warn(JSON.stringify({
      event: 'avatar_source_fetch_rejected',
      sourceUrl,
      status: response.status,
      contentType: response.headers.get('content-type'),
    }));
  }
  if (response.status === 404) throw new AvatarError('SOURCE_MISSING');
  if (!response.ok || (response.status >= 300 && response.status < 400)) {
    throw new AvatarError('SOURCE_UNAVAILABLE');
  }
  let bytes;
  try {
    bytes = await readResponseBytes(response, sourceMaxBytes(env), 'SOURCE_METADATA_INVALID');
  } catch (error) {
    if (error instanceof AvatarError) throw error;
    throw new AvatarError('SOURCE_UNAVAILABLE');
  }
  const { source } = registryResult;
  if (bytes.length !== source.completeByteSize || detectOutputMime(bytes) !== source.completeMimeType) {
    throw new AvatarError('SOURCE_INTEGRITY_MISMATCH');
  }
  const hash = await sha256Hex(bytes);
  if (hash !== source.completeSha256 || placeholderHashes.has(hash)) throw new AvatarError('SOURCE_INTEGRITY_MISMATCH');
  return { source, sourceUrl };
}
