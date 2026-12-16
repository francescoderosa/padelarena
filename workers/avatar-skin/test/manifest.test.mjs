import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSourceManifest } from '../../../scripts/avatar-skins/build-source-manifest.mjs';
import { VALID_PNG, VALID_WEBP } from './helpers/context.mjs';

const tempRoot = path.resolve(fileURLToPath(new URL('./.tmp', import.meta.url)));

async function fixture(t) {
  await mkdir(tempRoot, { recursive: true });
  const rootDir = await mkdtemp(path.join(tempRoot, 'manifest-'));
  await mkdir(path.join(rootDir, 'assets/players'), { recursive: true });
  await writeFile(path.join(rootDir, 'assets/players/placeholder_full.png'), VALID_PNG);
  await writeFile(path.join(rootDir, 'assets/players/placeholder_complete.png'), VALID_PNG);
  t.after(async () => rm(rootDir, { recursive: true, force: true }));
  return rootDir;
}

function registry(playerIds) {
  return {
    manifestVersion: 7,
    clubs: { 'controvetro-dev': playerIds.map(playerId => ({ playerId, enabled: true })) },
  };
}

test('manifest: file reale, missing, WebP invalido e symlink sono fail-closed', async t => {
  const rootDir = await fixture(t);
  await writeFile(path.join(rootDir, 'assets/players/real_full.webp'), VALID_WEBP);
  await writeFile(path.join(rootDir, 'assets/players/real_complete.webp'), VALID_WEBP);
  await writeFile(path.join(rootDir, 'assets/players/invalid_full.webp'), Buffer.from('not-a-webp'));
  await writeFile(path.join(rootDir, 'assets/players/invalid_complete.webp'), VALID_WEBP);
  await symlink(path.join(rootDir, 'assets/players/real_full.webp'), path.join(rootDir, 'assets/players/link_full.webp'));
  await symlink(path.join(rootDir, 'assets/players/real_complete.webp'), path.join(rootDir, 'assets/players/link_complete.webp'));
  const result = await buildSourceManifest({
    rootDir,
    registry: registry(['real', 'missing', 'invalid', 'link']),
  });
  const records = new Map(result.records.map(record => [record.playerId, record]));
  assert.equal(records.get('real').eligibilityStatus, 'eligible');
  assert.equal(records.get('missing').reasonCode, 'SOURCE_MISSING');
  assert.equal(records.get('invalid').reasonCode, 'SOURCE_METADATA_INVALID');
  assert.equal(records.get('link').reasonCode, 'SOURCE_METADATA_INVALID');
  assert.equal(result.records.filter(record => record.eligibilityStatus === 'eligible').length, 1);
  assert.equal(result.manifestVersion, 7);
});

test('manifest: placeholder e player reale con contenuti diversi producono hash e path canonici', async t => {
  const rootDir = await fixture(t);
  const distinctWebp = VALID_WEBP.slice();
  distinctWebp[distinctWebp.length - 1] ^= 1;
  await writeFile(path.join(rootDir, 'assets/players/real_full.webp'), distinctWebp);
  await writeFile(path.join(rootDir, 'assets/players/real_complete.webp'), VALID_WEBP);
  const result = await buildSourceManifest({ rootDir, registry: registry(['real']) });
  assert.equal(result.records[0].eligibilityStatus, 'eligible');
  assert.equal(result.records[0].assetPath, 'assets/players/real_full.webp');
  assert.equal(result.records[0].completeAssetPath, 'assets/players/real_complete.webp');
  assert.match(result.records[0].sha256, /^[a-f0-9]{64}$/);
  assert.notEqual(result.records[0].sha256, result.placeholderHashes[0]);
});
