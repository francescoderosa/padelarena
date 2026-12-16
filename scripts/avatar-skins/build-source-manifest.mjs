import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_PREFIX = Buffer.from([0xff, 0xd8, 0xff]);
const WEBP_RIFF = Buffer.from('RIFF');
const WEBP_TAG = Buffer.from('WEBP');

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function isValidPng(bytes) {
  return bytes.length >= 45
    && bytes.subarray(0, 8).equals(PNG_SIGNATURE)
    && bytes.readUInt32BE(8) === 13
    && bytes.subarray(12, 16).toString('ascii') === 'IHDR'
    && bytes.subarray(bytes.length - 8, bytes.length - 4).toString('ascii') === 'IEND';
}

export function detectImageMagic(bytes) {
  if (isValidPng(bytes)) return 'image/png';
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(JPEG_PREFIX)) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.subarray(0, 4).equals(WEBP_RIFF) && bytes.subarray(8, 12).equals(WEBP_TAG)) return 'image/webp';
  return null;
}

function ineligible(playerId, reasonCode) {
  return {
    playerId,
    eligibilityStatus: 'ineligible',
    reasonCode,
    assetPath: null,
    sha256: null,
    byteSize: null,
    mimeType: null,
    completeAssetPath: null,
    completeSha256: null,
    completeByteSize: null,
    completeMimeType: null,
  };
}

async function readDirectCanonicalFile(rootDir, relativePath, maxBytes) {
  const absolutePath = path.resolve(rootDir, relativePath);
  const expectedParent = path.resolve(rootDir, 'assets/players');
  if (path.dirname(absolutePath) !== expectedParent || path.basename(absolutePath) !== relativePath.split('/').at(-1)) {
    throw new Error('SOURCE_METADATA_INVALID');
  }

  const stats = await lstat(absolutePath);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('SOURCE_METADATA_INVALID');
  if (stats.size === 0 || stats.size > maxBytes) throw new Error('SOURCE_METADATA_INVALID');

  const canonicalPath = await realpath(absolutePath);
  if (canonicalPath !== absolutePath) throw new Error('SOURCE_METADATA_INVALID');
  const bytes = await readFile(absolutePath);
  if (bytes.length !== stats.size || bytes.length === 0 || bytes.length > maxBytes) {
    throw new Error('SOURCE_METADATA_INVALID');
  }
  return bytes;
}

function validateRegistry(registry) {
  if (!Number.isInteger(registry?.manifestVersion) || registry.manifestVersion < 1 || !registry.clubs) {
    throw new Error('Registry non valido');
  }
  for (const [clubId, entries] of Object.entries(registry.clubs)) {
    if (!ID_PATTERN.test(clubId) || !Array.isArray(entries)) throw new Error('Registry non valido');
    const ids = new Set();
    for (const entry of entries) {
      if (!ID_PATTERN.test(entry?.playerId) || typeof entry.enabled !== 'boolean' || ids.has(entry.playerId)) {
        throw new Error(`Registry non valido per ${clubId}`);
      }
      ids.add(entry.playerId);
    }
  }
}

export async function buildSourceManifest({ rootDir, registry, maxBytes = DEFAULT_MAX_BYTES }) {
  validateRegistry(registry);
  if (!Number.isInteger(maxBytes) || maxBytes < 1) throw new Error('AVATAR_SOURCE_MAX_BYTES non valido');

  const placeholderBytes = await readDirectCanonicalFile(rootDir, 'assets/players/placeholder_full.png', maxBytes);
  const placeholderCompleteBytes = await readDirectCanonicalFile(rootDir, 'assets/players/placeholder_complete.png', maxBytes);
  if (detectImageMagic(placeholderBytes) !== 'image/png' || detectImageMagic(placeholderCompleteBytes) !== 'image/png') {
    throw new Error('Placeholder PNG non valido');
  }
  const placeholderHash = sha256(placeholderBytes);
  const placeholderCompleteHash = sha256(placeholderCompleteBytes);
  const records = [];

  for (const clubId of Object.keys(registry.clubs).sort()) {
    const entries = [...registry.clubs[clubId]].sort((left, right) => left.playerId.localeCompare(right.playerId));
    for (const entry of entries) {
      const playerId = entry.playerId;
      const assetPath = `assets/players/${playerId}_full.webp`;
      const completeAssetPath = `assets/players/${playerId}_complete.webp`;
      let record;
      try {
        const bytes = await readDirectCanonicalFile(rootDir, assetPath, maxBytes);
        const completeBytes = await readDirectCanonicalFile(rootDir, completeAssetPath, maxBytes);
        const hash = sha256(bytes);
        const completeHash = sha256(completeBytes);
        const mimeType = detectImageMagic(bytes);
        const completeMimeType = detectImageMagic(completeBytes);
        if (hash === placeholderHash || playerId === 'placeholder') {
          record = ineligible(playerId, 'SOURCE_PLACEHOLDER');
        } else if (completeHash === placeholderCompleteHash) {
          record = ineligible(playerId, 'SOURCE_PLACEHOLDER');
        } else if (mimeType !== 'image/webp') {
          record = ineligible(playerId, 'SOURCE_METADATA_INVALID');
        } else if (completeMimeType !== 'image/webp') {
          record = ineligible(playerId, 'SOURCE_METADATA_INVALID');
        } else if (!entry.enabled) {
          record = ineligible(playerId, 'SOURCE_DISABLED');
        } else {
          record = {
            playerId,
            eligibilityStatus: 'eligible',
            reasonCode: null,
            assetPath,
            sha256: hash,
            byteSize: bytes.length,
            mimeType,
            completeAssetPath,
            completeSha256: completeHash,
            completeByteSize: completeBytes.length,
            completeMimeType,
          };
        }
      } catch (error) {
        const reasonCode = error?.code === 'ENOENT' ? 'SOURCE_MISSING' : 'SOURCE_METADATA_INVALID';
        record = ineligible(playerId, reasonCode);
      }
      records.push({ clubId, manifestVersion: registry.manifestVersion, ...record });
    }
  }

  return {
    manifestVersion: registry.manifestVersion,
    placeholderHashes: [placeholderHash, placeholderCompleteHash],
    records,
  };
}

async function main() {
  const rootDir = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
  const registryPath = path.join(rootDir, 'workers/avatar-skin/source-registry.json');
  const outputPath = path.join(rootDir, 'workers/avatar-skin/source-manifest.json');
  const registry = JSON.parse(await readFile(registryPath, 'utf8'));
  const maxBytes = Number(process.env.AVATAR_SOURCE_MAX_BYTES || DEFAULT_MAX_BYTES);
  const manifest = await buildSourceManifest({ rootDir, registry, maxBytes });
  await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const eligible = manifest.records.filter(record => record.eligibilityStatus === 'eligible').length;
  console.log(`Manifest ${manifest.manifestVersion}: ${eligible}/${manifest.records.length} record eligible`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`Build manifest fallito: ${error.message}`);
    process.exitCode = 1;
  });
}
