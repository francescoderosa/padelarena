import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSeedSql } from '../../../../scripts/avatar-skins/seed-local.mjs';
import worker from '../../src/index.js';
import { DEFAULT_AVATAR_OUTPUT_DIMENSIONS } from '../../src/pricing.js';
import { createLocalD1 } from './local-d1.mjs';

const projectRoot = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
export const TEST_NOW = Date.parse('2026-12-07T10:00:00.000Z');
export const TEST_PLAYER = 'mvvl69yshvaz';
export const VALID_PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), character => character.charCodeAt(0));
export const VALID_WEBP = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

export class FakeR2 {
  constructor() {
    this.objects = new Map();
    this.puts = [];
  }

  async put(key, bytes, options) {
    const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
    this.objects.set(key, {
      size: copy.length,
      bytes: copy,
      httpMetadata: options.httpMetadata,
      customMetadata: options.customMetadata,
    });
    this.puts.push(key);
  }

  async head(key) {
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      size: object.size,
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
    };
  }

  async get(key) {
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      size: object.size,
      body: new Response(object.bytes.slice()).body,
      httpMetadata: object.httpMetadata,
    };
  }

  async delete(key) {
    this.objects.delete(key);
  }
}

export function createFakeProvider(overrides = {}) {
  const calls = { submit: [], getStatus: [], downloadOutput: [] };
  const provider = {
    name: 'mock',
    model: 'fake-v1',
    calls,
    async pricing() {
      return this.name === 'mage' ? DEFAULT_AVATAR_OUTPUT_DIMENSIONS : null;
    },
    async submit(payload) {
      calls.submit.push(payload);
      const requestId = `request-${calls.submit.length}`;
      return {
        kind: 'accepted',
        providerRequestId: requestId,
        providerStatusUrl: `mock://status/${requestId}`,
        gemsCharged: 27,
      };
    },
    async getStatus(payload) {
      calls.getStatus.push(payload);
      return { kind: 'pending', gemsCharged: 27 };
    },
    async downloadOutput(payload) {
      calls.downloadOutput.push(payload);
      return new Response(VALID_PNG.slice(), { headers: { 'Content-Type': 'image/png' } });
    },
    ...overrides,
  };
  return provider;
}

export async function createTestContext(t, options = {}) {
  const db = await createLocalD1(t);
  const [manifest, catalog] = await Promise.all([
    readFile(path.join(projectRoot, 'workers/avatar-skin/source-manifest.json'), 'utf8').then(JSON.parse),
    readFile(path.join(projectRoot, 'workers/avatar-skin/catalog-seed.json'), 'utf8').then(JSON.parse),
  ]);
  const sourceRecords = [...new Map(
    manifest.records
      .filter(record => record.eligibilityStatus === 'eligible' && record.assetPath)
      .map(record => [record.playerId, record]),
  ).values()];
  const sourceBytesByPlayer = new Map(await Promise.all(sourceRecords.map(async record => [
    record.playerId,
    new Uint8Array(await readFile(path.join(projectRoot, record.completeAssetPath))),
  ])));
  const sourceBytes = sourceBytesByPlayer.get(TEST_PLAYER) || VALID_WEBP.slice();
  await db.exec(buildSeedSql({ manifest, catalog, now: TEST_NOW }));
  const players = options.players || [{ id: TEST_PLAYER }];
  await db.prepare(`
    INSERT INTO club_state (club_id, state_json, schema_version, revision, updated_at)
    VALUES ('controvetro-dev', ?, 1, 1, ?)
  `).bind(JSON.stringify({ players, matches: [], tournaments: [] }), TEST_NOW).run();

  const bucket = new FakeR2();
  const env = {
    ENVIRONMENT: 'test',
    CLUB_STATE_ID: 'controvetro-dev',
    AVATAR_ENABLED: 'true',
    AVATAR_PROVIDER: 'mock',
    ALLOW_AVATAR_PROVIDER_LIVE: 'false',
    AVATAR_SOURCE_BASE_URL: 'https://assets.test',
    AVATAR_SOURCE_ALLOWED_ORIGINS: 'https://assets.test',
    AVATAR_SOURCE_MAX_BYTES: '10485760',
    AVATAR_OUTPUT_MAX_BYTES: '5242880',
    AVATAR_MAX_ATTEMPTS: '3',
    AVATAR_LEASE_MS: '60000',
    AVATAR_PROVIDER_POLL_MIN_MS: '30000',
    AVATAR_RATE_PLAYER_PER_HOUR: '1000',
    AVATAR_RATE_CLUB_PER_HOUR: '1000',
    AVATAR_RATE_IP_PER_HOUR: '1000',
    AVATAR_RATE_GLOBAL_PER_DAY: '1000',
    AVATAR_RATE_LIMIT_SALT: 'test-only-salt-not-secret',
    AVATAR_TEST_NOW: TEST_NOW,
    PUSH_DB: db,
    AVATAR_GENERATED_BUCKET: bucket,
    ...(options.env || {}),
  };
  if (options.provider) env.AVATAR_TEST_PROVIDER = options.provider;

  const sourceCalls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.origin === 'https://assets.test') {
        sourceCalls.push({ url: url.href, init });
        const playerId = decodeURIComponent(url.pathname).match(/\/([^/]+)_complete\.webp$/)?.[1];
        const playerSourceBytes = sourceBytesByPlayer.get(playerId) || sourceBytes;
        if (options.sourceResponse) return options.sourceResponse({ url, init, sourceBytes: playerSourceBytes });
        return new Response(playerSourceBytes.slice(), {
          status: 200,
          headers: { 'Content-Type': 'image/webp', 'Content-Length': String(playerSourceBytes.length) },
        });
    }
    throw new Error(`Rete inattesa nel test: ${url.origin}`);
  };
  t.after(() => { globalThis.fetch = undefined; });

  async function request(pathname, { method = 'GET', body = null, admin = false } = {}) {
    const headers = {
      'X-Avatar-Club-Id': 'controvetro-dev',
      'CF-Connecting-IP': '203.0.113.10',
    };
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (admin) headers['X-Avatar-Admin-Authenticated'] = '1';
    return worker.fetch(new Request(`https://worker.test${pathname}`, {
      method,
      headers,
      body: body === null ? null : JSON.stringify(body),
    }), env);
  }

  return { db, env, bucket, manifest, catalog, sourceBytes, sourceCalls, request, players };
}

export async function jsonBody(response) {
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export async function apply(context, playerId = TEST_PLAYER, skinId = 'santa', version = null) {
  if (version === null) {
    const skin = await context.db.prepare('SELECT generation_version FROM avatar_skins WHERE skin_id = ?')
      .bind(skinId).first();
    version = skin?.generation_version;
  }
  return context.request('/apply', {
    method: 'POST',
    body: { playerId, skinId, expectedGenerationVersion: version },
  });
}
