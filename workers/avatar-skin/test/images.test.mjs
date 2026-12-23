import assert from 'node:assert/strict';
import test from 'node:test';
import { fitOutputWithin, readResponseBytes, removeBackground, validateOutputResponse } from '../src/images.js';
import { DEFAULT_AVATAR_OUTPUT_DIMENSIONS } from '../src/pricing.js';
import { VALID_PNG } from './helpers/context.mjs';

const MAX = 5 * 1024 * 1024;

test('output: PNG e JPEG magic bytes sono accettati e MIME deriva dai bytes', async () => {
  const png = await validateOutputResponse(new Response(VALID_PNG), MAX);
  assert.equal(png.mimeType, 'image/png');
  const jpeg = await validateOutputResponse(new Response(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]), {
    headers: { 'Content-Type': 'text/plain' },
  }), MAX);
  assert.equal(jpeg.mimeType, 'image/jpeg');
  assert.equal(jpeg.byteSize, 6);
  assert.match(jpeg.sha256, /^[a-f0-9]{64}$/);
});

test('output: fit scale-down applica il limite 768x960 senza upscale', async () => {
  const calls = [];
  const env = {
    IMAGES: {
      input() {
        const chain = {
          transform(options) {
            calls.push(options);
            return chain;
          },
          output(options) {
            calls.push(options);
            return { response: () => new Response(VALID_PNG) };
          },
        };
        return chain;
      },
    },
  };
  const output = await fitOutputWithin(env, {
    bytes: VALID_PNG,
    mimeType: 'image/png',
    byteSize: VALID_PNG.length,
    sha256: 'unused',
  }, DEFAULT_AVATAR_OUTPUT_DIMENSIONS);

  assert.deepEqual(calls, [
    { width: 768, height: 960, fit: 'scale-down' },
    { format: 'image/png' },
  ]);
  assert.equal(output.mimeType, 'image/png');
  assert.equal(output.byteSize, VALID_PNG.length);
  assert.match(output.sha256, /^[a-f0-9]{64}$/);
});

test('output: removeBackground usa la segmentazione foreground e restituisce PNG', async () => {
  const calls = [];
  const env = {
    IMAGES: {
      input() {
        const chain = {
          transform(options) {
            calls.push(options);
            return chain;
          },
          output(options) {
            calls.push(options);
            return { response: () => new Response(VALID_PNG) };
          },
        };
        return chain;
      },
    },
  };

  const output = await removeBackground(env, VALID_PNG, 'image/png');

  assert.deepEqual(calls, [
    { segment: 'foreground' },
    { format: 'image/png' },
  ]);
  assert.deepEqual(output, VALID_PNG);
});

test('output: removeBackground rifila il margine trasparente e ricrea il canvas full', async () => {
  const calls = [];
  const env = {
    IMAGES: {
      input() {
        const chain = {
          transform(options) {
            calls.push(options);
            return chain;
          },
          output(options) {
            calls.push(options);
            return { response: () => new Response(VALID_PNG) };
          },
        };
        return chain;
      },
    },
  };

  await removeBackground(env, VALID_PNG, 'image/png', DEFAULT_AVATAR_OUTPUT_DIMENSIONS);

  assert.deepEqual(calls, [
    { segment: 'foreground' },
    { trim: 'border' },
    { ...DEFAULT_AVATAR_OUTPUT_DIMENSIONS, fit: 'contain' },
    { format: 'image/png' },
  ]);
});

test('output: HTML, JSON, vuoto e magic bytes sconosciuti sono rifiutati', async () => {
  for (const value of ['<html>error</html>', '{"error":true}', '', 'plain-text']) {
    await assert.rejects(validateOutputResponse(new Response(value), MAX), error => error.code === 'PROVIDER_OUTPUT_INVALID');
  }
});

test('output: Content-Length oltre 5 MiB viene rifiutato prima della lettura', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array([1])); },
    cancel() { cancelled = true; },
  });
  const response = new Response(body, { headers: { 'Content-Length': String(MAX + 1) } });
  await assert.rejects(validateOutputResponse(response, MAX), error => error.code === 'PROVIDER_OUTPUT_TOO_LARGE');
  assert.equal(cancelled, true);
});

test('output: Content-Length falso o assente non supera il buffer limitato', async () => {
  const bytes = new Uint8Array(MAX + 1).fill(0);
  const response = new Response(bytes, { headers: { 'Content-Length': '1' } });
  await assert.rejects(readResponseBytes(response, MAX), error => error.code === 'PROVIDER_OUTPUT_TOO_LARGE');
  const streamed = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, MAX));
      controller.enqueue(bytes.subarray(MAX));
      controller.close();
    },
  }));
  await assert.rejects(readResponseBytes(streamed, MAX), error => error.code === 'PROVIDER_OUTPUT_TOO_LARGE');
});
