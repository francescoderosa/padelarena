import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createMageProvider } from '../src/providers/mage.js';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/mage-requests.json', import.meta.url), 'utf8'));
const env = {
  MAGE_API_BASE_URL: 'https://api.mage.space',
  MAGE_API_KEY: 'test-key-never-live',
  MAGE_MODEL_ID: 'mango-v3-turbo',
  MAGE_OUTPUT_HOSTS: 'cdn3.mage.space',
};

function mageResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('Mage submit 200/202: request object, Bearer, idempotenza, modello e billing reale', async t => {
  for (const status of [200, 202]) {
    await t.test(`HTTP ${status}`, async () => {
      const calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push({ url, init });
        return mageResponse(status, fixtures.accepted);
      };
      t.after(() => { globalThis.fetch = undefined; });
      const provider = createMageProvider(env);
      const result = await provider.submit({
        sourceUrl: 'https://assets.test/player.png',
        prompt: 'preserve identity',
        generationVersion: 1,
        idempotencyKey: 'avatar-v1:generation:1',
      });
      assert.equal(result.kind, 'accepted');
      assert.equal(result.providerRequestId, fixtures.requestId);
      assert.equal(result.gemsCharged, 27);
      assert.equal(calls[0].url, 'https://api.mage.space/v1/mango/generate');
      assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key-never-live');
      assert.equal(calls[0].init.headers['Idempotency-Key'], 'avatar-v1:generation:1');
      const payload = JSON.parse(calls[0].init.body);
      assert.equal(payload.model_id, 'mango-v3-turbo');
      assert.equal(payload.resolution, '1K');
      assert.equal(payload.image, 'https://assets.test/player.png');
      assert.equal('generation_version' in payload, false);
    });
  }
});

test('Mage status_url autenticato: completed espone solo outputRef interno e billing', async t => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return mageResponse(200, fixtures.completed);
  };
  t.after(() => { globalThis.fetch = undefined; });
  const provider = createMageProvider(env);
  const result = await provider.getStatus({
    providerRequestId: fixtures.requestId,
    providerStatusUrl: fixtures.accepted.status_url,
    idempotencyKey: 'avatar-v1:generation:1',
  });
  assert.equal(result.kind, 'succeeded');
  assert.equal(result.outputRef.url, fixtures.completed.result.url);
  assert.equal(result.gemsCharged, 27);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key-never-live');
});

test('Mage failed e cancelled sono terminali; refund e addebito reale sono distinti', async t => {
  const scenarios = [
    { status: 'failed', refunded: 27, expectedCode: 'GENERATION_FAILED' },
    { status: 'cancelled', refunded: 0, expectedCode: 'PROVIDER_CANCELLED' },
  ];
  for (const scenario of scenarios) {
    await t.test(scenario.status, async () => {
      const payload = {
        ...fixtures.accepted,
        status: scenario.status,
        billing: { mode: 'gems', gems_charged: 27, gems_refunded: scenario.refunded },
        error: scenario.status === 'failed' ? { code: 'generation_failed', message: 'private provider message' } : null,
      };
      globalThis.fetch = async () => mageResponse(200, payload);
      t.after(() => { globalThis.fetch = undefined; });
      const result = await createMageProvider(env).getStatus({
        providerRequestId: fixtures.requestId,
        providerStatusUrl: fixtures.accepted.status_url,
      });
      assert.equal(result.kind, 'failed');
      assert.equal(result.providerErrorCode, scenario.expectedCode);
      assert.equal(result.gemsCharged, 27);
      assert.equal(result.gemsRefunded, scenario.refunded);
      assert.equal(result.chargeCertain, true);
    });
  }
});

test('Mage output scaduto e host non allowlistato non vengono scaricati', async t => {
  const expired = structuredClone(fixtures.completed);
  expired.result.expires_at = '2020-01-01T00:00:00.000Z';
  globalThis.fetch = async () => mageResponse(200, expired);
  t.after(() => { globalThis.fetch = undefined; });
  const provider = createMageProvider(env);
  await assert.rejects(provider.getStatus({
    providerRequestId: fixtures.requestId,
    providerStatusUrl: fixtures.accepted.status_url,
  }), error => error.code === 'OUTPUT_RETENTION_EXPIRED');
  await assert.rejects(provider.downloadOutput({
    outputRef: { url: 'https://attacker.invalid/output.png', expiresAt: null },
  }), error => error.code === 'OUTPUT_DOWNLOAD_FAILED');
});
