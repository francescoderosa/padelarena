import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudflareProvider } from '../src/providers/cloudflare.js';
import { getProvider } from '../src/providers/index.js';
import { VALID_PNG, VALID_WEBP } from './helpers/context.mjs';

function encodeBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function createEnv(overrides = {}) {
  const calls = { run: [], transform: [], output: [] };
  const env = {
    ENVIRONMENT: 'test',
    AVATAR_PROVIDER: 'cloudflare',
    ALLOW_AVATAR_PROVIDER_LIVE: 'true',
    CLOUDFLARE_MODEL_ID: '@cf/black-forest-labs/flux-2-klein-4b',
    AI: {
      async run(model, inputs) {
        calls.run.push({ model, inputs });
        return { result: { image: encodeBase64(VALID_PNG) }, success: true, errors: [], messages: [] };
      },
    },
    IMAGES: {
      input() {
        const chain = {
          transform(options) {
            calls.transform.push(options);
            return chain;
          },
          output(options) {
            calls.output.push(options);
            return {
              response() {
                return new Response(VALID_PNG.slice(), { headers: { 'Content-Type': 'image/png' } });
              },
            };
          },
        };
        return chain;
      },
    },
    ...overrides,
  };
  return { env, calls };
}

function stubSourceFetch(t) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(VALID_PNG.slice(), {
    status: 200,
    headers: { 'Content-Type': 'image/png' },
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

test('cloudflare submit: chiama AI.run con multipart e restituisce completed', async (t) => {
  stubSourceFetch(t);
  const { env, calls } = createEnv();
  const provider = createCloudflareProvider(env);

  const credits = await provider.reserveCredits();
  assert.ok(Number.isSafeInteger(credits));
  assert.ok(credits >= 1);
  assert.equal(credits, 2);

  const result = await provider.submit({ sourceUrl: 'https://assets.test/source.png', prompt: 'santa' });
  assert.equal(result.kind, 'completed');
  assert.equal(result.gemsCharged, credits);
  assert.ok(result.output instanceof Response);
  const outputBytes = new Uint8Array(await result.output.arrayBuffer());
  assert.deepEqual(outputBytes, VALID_PNG);

  assert.equal(calls.run.length, 1);
  assert.equal(calls.run[0].model, '@cf/black-forest-labs/flux-2-klein-4b');
  assert.match(calls.run[0].inputs.multipart.contentType, /multipart\/form-data/);
   assert.equal(calls.transform.length, 1);
   assert.equal(calls.transform[0].width, 511);
   assert.equal(calls.transform[0].height, 511);
   assert.equal(calls.transform[0].fit, 'scale-down');
   assert.deepEqual(calls.transform[0], { width: 511, height: 511, fit: 'scale-down' });
});

test('getProvider cloudflare: richiede AI, IMAGES e flag live', () => {
  const { env } = createEnv();
  assert.equal(getProvider(env).name, 'cloudflare');
  assert.throws(() => getProvider({ ...env, AI: undefined }), (error) => error.code === 'SERVICE_NOT_CONFIGURED');
  assert.throws(() => getProvider({ ...env, IMAGES: undefined }), (error) => error.code === 'SERVICE_NOT_CONFIGURED');
  assert.throws(
    () => getProvider({ ...env, ALLOW_AVATAR_PROVIDER_LIVE: 'false' }),
    (error) => error.code === 'SERVICE_NOT_CONFIGURED',
  );
});

test('cloudflare submit: errore AI.run ambiguo, envelope fallito definitivo', async (t) => {
  stubSourceFetch(t);

  const { env: throwingEnv } = createEnv({
    AI: {
      async run() {
        throw new Error('boom');
      },
    },
  });
  await assert.rejects(
    createCloudflareProvider(throwingEnv).submit({ sourceUrl: 'https://assets.test/source.png', prompt: 'x' }),
    (error) => error.name === 'ProviderError' && error.kind === 'ambiguous_submission',
  );

  const { env: filteredEnv } = createEnv({
    AI: {
      async run() {
        throw new Error('3030: Your output has been flagged. Please choose another prompt / input image combination');
      },
    },
  });
  await assert.rejects(
    createCloudflareProvider(filteredEnv).submit({ sourceUrl: 'https://assets.test/source.png', prompt: 'x' }),
    (error) => error.name === 'ProviderError'
      && error.kind === 'definite_failure'
      && error.code === 'PROVIDER_CONTENT_FILTERED'
      && error.chargeCertain === false
      && error.detail === 'ai_safety_filter',
  );

  const { env: failedEnv } = createEnv({
    AI: {
      async run() {
        return { success: false, errors: [{ message: 'bad input' }] };
      },
    },
  });
  await assert.rejects(
    createCloudflareProvider(failedEnv).submit({ sourceUrl: 'https://assets.test/source.png', prompt: 'x' }),
    (error) => error.name === 'ProviderError'
      && error.kind === 'definite_failure'
      && error.code === 'PROVIDER_UNAVAILABLE'
      && error.detail === 'ai_error:unknown:bad input',
  );
});

test('cloudflare submit: output WebP viene transcodificato in PNG', async (t) => {
  stubSourceFetch(t);
  const { env, calls } = createEnv({
    AI: {
      async run() {
        return { result: { image: encodeBase64(VALID_WEBP) }, success: true };
      },
    },
  });
  const result = await createCloudflareProvider(env).submit({ sourceUrl: 'https://assets.test/source.png', prompt: 'x' });
  assert.equal(result.kind, 'completed');
  assert.equal(result.output.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(new Uint8Array(await result.output.arrayBuffer()), VALID_PNG);
   assert.equal(calls.output.length, 2);
   assert.deepEqual(calls.output.at(-1), { format: 'image/png' });
});

test('cloudflare submit: accetta data URL base64 nel risultato', async (t) => {
  stubSourceFetch(t);
  const { env } = createEnv({
    AI: {
      async run() {
        return { result: { image: `data:image/png;base64,${encodeBase64(VALID_PNG)}` }, success: true };
      },
    },
  });
  const result = await createCloudflareProvider(env).submit({ sourceUrl: 'https://assets.test/source.png', prompt: 'x' });
  assert.equal(result.kind, 'completed');
  assert.deepEqual(new Uint8Array(await result.output.arrayBuffer()), VALID_PNG);
});
