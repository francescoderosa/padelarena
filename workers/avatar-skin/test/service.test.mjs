import assert from 'node:assert/strict';
import test from 'node:test';
import { acquireLease } from '../src/leases.js';
import { ProviderError } from '../src/providers/errors.js';
import { DEFAULT_AVATAR_OUTPUT_DIMENSIONS } from '../src/pricing.js';
import { publishOutput } from '../src/recovery.js';
import { sha256Hex } from '../src/images.js';
import { apply, createFakeProvider, createTestContext, jsonBody, TEST_NOW, TEST_PLAYER, VALID_PNG } from './helpers/context.mjs';

function succeededProvider(outputResponse = () => new Response(VALID_PNG.slice())) {
  return createFakeProvider({
    async getStatus(payload) {
      this.calls.getStatus.push(payload);
      return { kind: 'succeeded', outputRef: { id: 'output-1' }, gemsCharged: 27, gemsRefunded: 0, chargeCertain: true };
    },
    async downloadOutput(payload) {
      this.calls.downloadOutput.push(payload);
      return outputResponse();
    },
  });
}

async function pendingGeneration(context) {
  const response = await apply(context);
  assert.equal(response.status, 202);
  return (await jsonBody(response)).generation;
}

test('catalog e N apply concorrenti: un solo generation/attempt/provider submit; join senza nuovi slot', async t => {
  const provider = createFakeProvider();
  const context = await createTestContext(t, { provider });
  const catalogResponse = await context.request('/catalog');
  assert.equal(catalogResponse.status, 200);
  const catalog = await jsonBody(catalogResponse);
  assert.equal(catalog.apiVersion, 1);
  assert.equal(catalog.skins.length, 2);
  assert.equal(catalog.skins[0].endAt, '2027-01-07T00:00:00.000Z');
  assert.equal(catalog.players[0].eligible, true);
  assert.equal(catalog.players[0].reasonCode, null);
  assert.equal(JSON.stringify(catalog).includes('sha256'), false);
  assert.equal(JSON.stringify(catalog).includes('assets/players'), false);

  const responses = await Promise.all(Array.from({ length: 6 }, () => apply(context)));
  assert.deepEqual(new Set(responses.map(response => response.status)), new Set([202]));
  const bodies = await Promise.all(responses.map(jsonBody));
  assert.equal(new Set(bodies.map(body => body.generation.generationId)).size, 1);
  const attempts = await context.db.prepare('SELECT COUNT(*) AS count FROM avatar_attempts').first();
  assert.equal(attempts.count, 1);
  assert.equal(provider.calls.submit.length, 1);
  const windows = await context.db.prepare('SELECT COALESCE(SUM(request_count), 0) AS count FROM avatar_rate_windows').first();
  assert.equal(windows.count, 4);
});

test('status lazy throttled, completed, image binaria e cache hit senza nuovo attempt', async t => {
  const provider = succeededProvider();
  const context = await createTestContext(t, { provider });
  const generation = await pendingGeneration(context);
  const immediate = await context.request(`/status?generationId=${generation.generationId}`);
  assert.equal(immediate.status, 200);
  assert.equal((await jsonBody(immediate)).generation.status, 'pending');
  assert.equal(provider.calls.getStatus.length, 0);

  context.env.AVATAR_TEST_NOW += 30000;
  const completed = await context.request(`/status?generationId=${generation.generationId}`);
  assert.equal(completed.status, 200);
  const completedBody = await jsonBody(completed);
  assert.equal(completedBody.generation.status, 'completed');
  assert.equal(completedBody.generation.effectiveStatus, 'completed');
  assert.equal(provider.calls.getStatus.length, 1);
  assert.equal(provider.calls.downloadOutput.length, 1);

  const image = await context.request(`/image?generationId=${generation.generationId}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('Content-Type'), 'image/png');
  assert.equal(image.headers.get('Content-Length'), String(VALID_PNG.length));
  assert.equal(image.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), VALID_PNG);

  const cache = await apply(context);
  assert.equal(cache.status, 200);
  assert.equal(provider.calls.submit.length, 1);
  assert.equal((await context.db.prepare('SELECT COUNT(*) AS count FROM avatar_attempts').first()).count, 1);
});

test('Mage: output completato passa dalla rimozione dello sfondo prima della pubblicazione', async t => {
  const provider = succeededProvider();
  provider.name = 'mage';
  const calls = [];
  const context = await createTestContext(t, {
    provider,
    env: {
      IMAGES: {
        input() {
          const chain = {
            transform(options) {
              calls.push(options);
              return chain;
            },
            output(options) {
              calls.push(options);
              return { response: () => new Response(VALID_PNG.slice()) };
            },
          };
          return chain;
        },
      },
    },
  });
  const generation = await pendingGeneration(context);

  context.env.AVATAR_TEST_NOW += 30000;
  const completed = await context.request(`/status?generationId=${generation.generationId}`);

  assert.equal(completed.status, 200);
  assert.equal((await jsonBody(completed)).generation.status, 'completed');
  assert.deepEqual(calls, [
    { ...DEFAULT_AVATAR_OUTPUT_DIMENSIONS, fit: 'scale-down' },
    { format: 'image/png' },
    { segment: 'foreground' },
    { trim: 'border' },
    { ...DEFAULT_AVATAR_OUTPUT_DIMENSIONS, fit: 'contain' },
    { format: 'image/png' },
  ]);
  const stored = await context.db.prepare(`
    SELECT r2_key, output_sha256, complete_r2_key, complete_output_sha256
    FROM avatar_generations WHERE generation_id = ?
  `).bind(generation.generationId).first();
  assert.ok(stored.r2_key);
  assert.ok(stored.complete_r2_key);
  assert.notEqual(stored.r2_key, stored.complete_r2_key);
  assert.match(stored.complete_r2_key, /-complete\.png$/);
  assert.match(stored.output_sha256, /^[a-f0-9]{64}$/);
  assert.match(stored.complete_output_sha256, /^[a-f0-9]{64}$/);
  assert.ok(context.bucket.objects.has(stored.r2_key));
  assert.ok(context.bucket.objects.has(stored.complete_r2_key));

  const completeImage = await context.request(`/image?generationId=${generation.generationId}&variant=complete`);
  assert.equal(completeImage.status, 200);
  assert.equal(completeImage.headers.get('Content-Type'), 'image/png');
});

test('admin skin regenerate invalida una sola generazione completata', async t => {
  const provider = succeededProvider();
  const context = await createTestContext(t, { provider });
  const generation = await pendingGeneration(context);
  context.env.AVATAR_TEST_NOW += 30000;
  const completed = await context.request(`/status?generationId=${generation.generationId}`);
  assert.equal((await jsonBody(completed)).generation.status, 'completed');
  const oldKey = (await context.db.prepare('SELECT r2_key FROM avatar_generations WHERE generation_id = ?')
    .bind(generation.generationId).first()).r2_key;
  assert.ok(context.bucket.objects.has(oldKey));

  const regenerated = await context.request('/admin/skin/regenerate', {
    method: 'POST', body: { generationId: generation.generationId }, admin: true,
  });
  assert.equal(regenerated.status, 202);
  assert.equal((await jsonBody(regenerated)).generation.status, 'pending');
  assert.equal((await context.db.prepare('SELECT COUNT(*) AS count FROM avatar_attempts').first()).count, 0);
  assert.equal(context.bucket.objects.has(oldKey), false);

  const retry = await apply(context);
  assert.equal(retry.status, 202);
  assert.equal(provider.calls.submit.length, 2);
});

test('eligibility: unregistered, placeholder, player assente e integrita live falliscono prima di budget/provider', async t => {
  const provider = createFakeProvider();
  const context = await createTestContext(t, {
    provider,
    players: [{ id: TEST_PLAYER }, { id: 'unknown' }, { id: 'placeholder' }],
    sourceResponse: ({ sourceBytes }) => new Response(sourceBytes.slice(1), {
      status: 200,
      headers: { 'Content-Type': 'image/png' },
    }),
  });
  const unregistered = await apply(context, 'unknown');
  assert.equal(unregistered.status, 422);
  assert.equal((await jsonBody(unregistered)).code, 'SOURCE_NOT_REGISTERED');
  const placeholder = await apply(context, 'placeholder');
  assert.equal(placeholder.status, 422);
  assert.equal((await jsonBody(placeholder)).code, 'SOURCE_MISSING');
  const absent = await apply(context, 'mvvjcutrtilb');
  assert.equal(absent.status, 404);
  assert.equal((await jsonBody(absent)).code, 'PLAYER_NOT_FOUND');
  const mismatch = await apply(context);
  assert.equal(mismatch.status, 422);
  assert.equal((await jsonBody(mismatch)).code, 'SOURCE_INTEGRITY_MISMATCH');
  assert.equal(provider.calls.submit.length, 0);
  assert.equal((await context.db.prepare('SELECT COUNT(*) AS count FROM avatar_attempts').first()).count, 0);
  assert.equal((await context.db.prepare('SELECT reserved_gems FROM avatar_budget_accounts').first()).reserved_gems, 0);
});

test('failed refunded, reset admin senza provider, nuovo attempt con nuova chiave e massimo 3', async t => {
  const provider = createFakeProvider({
    async getStatus(payload) {
      this.calls.getStatus.push(payload);
      return {
        kind: 'failed', providerErrorCode: 'GENERATION_FAILED',
        gemsCharged: 27, gemsRefunded: 27, chargeCertain: true,
      };
    },
  });
  const context = await createTestContext(t, { provider });
  const generation = await pendingGeneration(context);
  const idempotencyKeys = new Set();
  for (let attemptNo = 1; attemptNo <= 3; attemptNo += 1) {
    context.env.AVATAR_TEST_NOW += 30000;
    const status = await context.request(`/status?generationId=${generation.generationId}`);
    assert.equal((await jsonBody(status)).generation.status, 'failed');
    idempotencyKeys.add(provider.calls.submit.at(-1).idempotencyKey);
    if (attemptNo === 1) {
      const denied = await apply(context);
      assert.equal(denied.status, 409);
      assert.equal((await jsonBody(denied)).code, 'GENERATION_FAILED');
    }
    const beforeReset = provider.calls.submit.length;
    const reset = await context.request('/admin/reset', {
      method: 'POST', body: { generationId: generation.generationId }, admin: true,
    });
    if (attemptNo === 3) {
      assert.equal(reset.status, 409);
      assert.equal((await jsonBody(reset)).code, 'GENERATION_NOT_RESETTABLE');
      break;
    }
    assert.equal(reset.status, 200);
    assert.equal(provider.calls.submit.length, beforeReset);
    const retry = await apply(context);
    assert.equal(retry.status, 202);
    assert.equal((await context.db.prepare('SELECT attempt_count FROM avatar_generations WHERE generation_id = ?').bind(generation.generationId).first()).attempt_count, attemptNo + 1);
  }
  assert.equal(idempotencyKeys.size, 3);
  assert.equal(provider.calls.submit.length, 3);
  const budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.spent_gems, 0);
  assert.equal(budget.released_gems, 81);
});

test('submission incerta: recovery riusa stesso attempt, payload e idempotency key senza nuovi rate slot', async t => {
  const provider = createFakeProvider({
    async submit(payload) {
      this.calls.submit.push(payload);
      if (this.calls.submit.length === 1) throw new ProviderError('ambiguous_submission', 'PROVIDER_TIMEOUT');
      return {
        kind: 'accepted', providerRequestId: 'recovered-request',
        providerStatusUrl: 'mock://status/recovered-request', gemsCharged: 27,
      };
    },
  });
  const context = await createTestContext(t, { provider });
  const generation = await pendingGeneration(context);
  let attempt = await context.db.prepare('SELECT * FROM avatar_attempts').first();
  assert.equal(attempt.billing_status, 'unknown');
  const firstPayload = provider.calls.submit[0];
  context.env.AVATAR_TEST_NOW += 30000;
  const recovered = await context.request(`/status?generationId=${generation.generationId}`);
  assert.equal(recovered.status, 200);
  assert.equal((await jsonBody(recovered)).generation.status, 'pending');
  assert.equal(provider.calls.submit.length, 2);
  assert.equal(provider.calls.submit[1].idempotencyKey, firstPayload.idempotencyKey);
  assert.equal(provider.calls.submit[1].sourceUrl, firstPayload.sourceUrl);
  assert.equal(provider.calls.submit[1].prompt, firstPayload.prompt);
  assert.equal((await context.db.prepare('SELECT COUNT(*) AS count FROM avatar_attempts').first()).count, 1);
  assert.equal((await context.db.prepare('SELECT COALESCE(SUM(request_count), 0) AS count FROM avatar_rate_windows').first()).count, 4);
  attempt = await context.db.prepare('SELECT * FROM avatar_attempts').first();
  assert.equal(attempt.provider_request_id, 'recovered-request');
});

test('lease e fencing: worker stale lascia orfano ma non pubblica; solo lease corrente completa', async t => {
  const provider = createFakeProvider();
  const context = await createTestContext(t, { provider });
  const dto = await pendingGeneration(context);
  let generation = await context.db.prepare('SELECT * FROM avatar_generations WHERE generation_id = ?').bind(dto.generationId).first();
  const attempt = await context.db.prepare('SELECT * FROM avatar_attempts WHERE generation_id = ?').bind(dto.generationId).first();
  const first = await acquireLease(context.env, generation, ['pending']);
  context.env.AVATAR_TEST_NOW += 61000;
  const second = await acquireLease(context.env, first.generation, ['pending']);
  assert.notEqual(first.lease.token, second.lease.token);
  assert.equal(second.lease.fencingToken, first.lease.fencingToken + 1);
  const output = { bytes: VALID_PNG, mimeType: 'image/png', byteSize: VALID_PNG.length, sha256: await sha256Hex(VALID_PNG) };
  const stale = await publishOutput(context.env, second.generation, attempt, first.lease, output, { gemsCharged: 27 });
  assert.equal(stale.published, false);
  const winner = await publishOutput(context.env, second.generation, attempt, second.lease, output, { gemsCharged: 27 });
  assert.equal(winner.published, true);
  generation = await context.db.prepare('SELECT * FROM avatar_generations WHERE generation_id = ?').bind(dto.generationId).first();
  assert.equal(generation.status, 'completed');
  assert.match(generation.r2_key, new RegExp(`-${second.lease.fencingToken}\\.png$`));
  assert.equal(context.bucket.puts.length, 2);
  const image = await context.request(`/image?generationId=${dto.generationId}`);
  assert.equal(image.status, 200);
});

test('rate limit negato rilascia reservation e non chiama il provider per il secondo attempt', async t => {
  const provider = createFakeProvider();
  const context = await createTestContext(t, { provider, env: { AVATAR_RATE_PLAYER_PER_HOUR: '1' } });
  await pendingGeneration(context);
  const limited = await apply(context, TEST_PLAYER, 'elf');
  assert.equal(limited.status, 429);
  assert.equal((await jsonBody(limited)).code, 'RATE_LIMITED');
  assert.ok(limited.headers.get('Retry-After'));
  assert.equal(provider.calls.submit.length, 1);
  const released = await context.db.prepare("SELECT * FROM avatar_attempts WHERE status = 'released'").first();
  assert.equal(released.billing_status, 'released');
  const budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.reserved_gems, 0);
  assert.equal(budget.spent_gems, 27);
  assert.equal(budget.released_gems, 27);
});

test('billing unknown resta riservato in modo conservativo; output invalido non diventa completed', async t => {
  const provider = createFakeProvider({
    async submit(payload) {
      this.calls.submit.push(payload);
      throw new ProviderError('ambiguous_submission', 'PROVIDER_TIMEOUT');
    },
  });
  const context = await createTestContext(t, { provider });
  await pendingGeneration(context);
  const budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.reserved_gems, 27);
  assert.equal(budget.spent_gems, 0);
  assert.equal(budget.released_gems, 0);
  assert.equal((await context.db.prepare('SELECT billing_status FROM avatar_attempts').first()).billing_status, 'unknown');

  const invalidProvider = succeededProvider(() => new Response('<html>bad</html>'));
  const invalid = await createTestContext(t, { provider: invalidProvider });
  const generation = await pendingGeneration(invalid);
  invalid.env.AVATAR_TEST_NOW += 30000;
  const status = await invalid.request(`/status?generationId=${generation.generationId}`);
  const body = await jsonBody(status);
  assert.equal(body.generation.status, 'failed');
  assert.equal(body.generation.errorCode, 'PROVIDER_OUTPUT_INVALID');
  assert.equal(invalid.bucket.objects.size, 0);
});

test('scadenza end-exclusive e cambio versione bloccano apply/image conservando R2', async t => {
  const provider = succeededProvider();
  const context = await createTestContext(t, { provider });
  const generation = await pendingGeneration(context);
  context.env.AVATAR_TEST_NOW += 30000;
  await context.request(`/status?generationId=${generation.generationId}`);
  const completed = await context.db.prepare('SELECT * FROM avatar_generations WHERE generation_id = ?').bind(generation.generationId).first();
  const retainedKey = completed.r2_key;

  context.env.AVATAR_TEST_NOW = Date.parse('2027-01-07T00:00:00.000Z');
  const expiredApply = await apply(context);
  assert.equal(expiredApply.status, 410);
  assert.equal((await jsonBody(expiredApply)).code, 'SKIN_EXPIRED');
  const expiredImage = await context.request(`/image?generationId=${generation.generationId}`);
  assert.equal(expiredImage.status, 410);
  assert.equal(context.bucket.objects.has(retainedKey), true);

  context.env.AVATAR_TEST_NOW = TEST_NOW + 30000;
  await context.db.prepare('UPDATE avatar_skins SET generation_version = generation_version + 1 WHERE skin_id = ?').bind('santa').run();
  const versioned = await context.request(`/status?generationId=${generation.generationId}`);
  assert.equal((await jsonBody(versioned)).generation.effectiveStatus, 'version_changed');
  const blockedImage = await context.request(`/image?generationId=${generation.generationId}`);
  assert.equal(blockedImage.status, 409);
  assert.equal((await jsonBody(blockedImage)).code, 'GENERATION_VERSION_CHANGED');
  assert.equal(context.bucket.objects.has(retainedKey), true);
});
