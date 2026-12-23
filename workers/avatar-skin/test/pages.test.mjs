import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequest as adminProxy } from '../../../functions/api/admin/avatar-generations/[generationId].js';
import { onRequest as skinAdminProxy } from '../../../functions/api/admin/skin/[[path]].js';
import { onRequest as publicProxy } from '../../../functions/api/avatar-skins.js';
import { createTestContext, jsonBody, TEST_PLAYER } from './helpers/context.mjs';

function bindingRecorder() {
  const calls = [];
  return {
    calls,
    async fetch(request) {
      calls.push(request.clone());
      return new Response(JSON.stringify({ apiVersion: 1, ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
}

test('Pages: CLUB_STATE_ID obbligatorio senza fallback hostname e player verificato prima del binding', async t => {
  const context = await createTestContext(t);
  const skin = await context.db.prepare('SELECT generation_version FROM avatar_skins WHERE skin_id = ?')
    .bind('santa').first();
  assert.ok(skin, 'La skin santa deve essere presente nel catalogo di test');
  const binding = bindingRecorder();
  Object.assign(context.env, { AVATAR_SKIN_SERVICE: binding });
  const missingClub = await publicProxy({
    request: new Request('https://controvetro.example/api/avatar-skins/catalog'),
    env: { ...context.env, CLUB_STATE_ID: '' },
  });
  assert.equal(missingClub.status, 503);
  assert.equal((await jsonBody(missingClub)).code, 'SERVICE_NOT_CONFIGURED');

  const missingPlayer = await publicProxy({
    request: new Request('https://controvetro.example/api/avatar-skins/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId: 'not-in-state', skinId: 'santa', expectedGenerationVersion: skin.generation_version }),
    }),
    env: context.env,
  });
  assert.equal(missingPlayer.status, 404);
  assert.equal(binding.calls.length, 0);

  const valid = await publicProxy({
    request: new Request('https://controvetro.example/api/avatar-skins/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId: TEST_PLAYER, skinId: 'santa', expectedGenerationVersion: skin.generation_version }),
    }),
    env: context.env,
  });
  assert.equal(valid.status, 200);
  assert.equal(binding.calls.length, 1);
  assert.equal(new URL(binding.calls[0].url).pathname, '/apply');
  assert.equal(binding.calls[0].headers.get('X-Avatar-Club-Id'), 'controvetro-dev');
});

test('Pages: inoltra la variante immagine al Worker', async t => {
  const context = await createTestContext(t);
  const binding = bindingRecorder();
  Object.assign(context.env, { AVATAR_SKIN_SERVICE: binding });

  const response = await publicProxy({
    request: new Request('https://controvetro.example/api/avatar-skins/image?generationId=generation-1&variant=complete'),
    env: context.env,
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  const target = new URL(binding.calls[0].url);
  assert.equal(target.pathname, '/image');
  assert.equal(target.searchParams.get('generationId'), 'generation-1');
  assert.equal(target.searchParams.get('variant'), 'complete');
});

test('Pages admin: auth esistente, club interno e reset/recover senza secret nel body', async t => {
  const context = await createTestContext(t);
  const binding = bindingRecorder();
  Object.assign(context.env, { AVATAR_SKIN_SERVICE: binding, PUSH_ADMIN_SECRET: 'admin-test-secret' });
  const unauthorized = await adminProxy({
    request: new Request('https://controvetro.example/api/admin/avatar-generations/generation-1?action=reset', { method: 'POST' }),
    env: context.env,
    params: { generationId: 'generation-1' },
  });
  assert.equal(unauthorized.status, 401);
  assert.equal(binding.calls.length, 0);

  const authorized = await adminProxy({
    request: new Request('https://controvetro.example/api/admin/avatar-generations/generation-1?action=reset', {
      method: 'POST', headers: { 'X-Admin-Secret': 'admin-test-secret' },
    }),
    env: context.env,
    params: { generationId: 'generation-1' },
  });
  assert.equal(authorized.status, 200);
  assert.equal(binding.calls.length, 1);
  assert.equal(new URL(binding.calls[0].url).pathname, '/admin/reset');
  assert.equal(binding.calls[0].headers.get('X-Avatar-Admin-Authenticated'), '1');
  assert.equal(binding.calls[0].headers.get('X-Admin-Secret'), null);
  assert.deepEqual(await binding.calls[0].json(), { generationId: 'generation-1' });
});

test('Pages admin skin: regenerate e realign usano path espliciti', async t => {
  const context = await createTestContext(t);
  const binding = bindingRecorder();
  Object.assign(context.env, { AVATAR_SKIN_SERVICE: binding, PUSH_ADMIN_SECRET: 'admin-test-secret' });
  const response = await skinAdminProxy({
    request: new Request('https://controvetro.example/api/admin/skin/regenerate', {
      method: 'POST',
      headers: { 'X-Admin-Secret': 'admin-test-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ generationId: 'generation-1' }),
    }),
    env: context.env,
  });
  assert.equal(response.status, 200);
  assert.equal(new URL(binding.calls[0].url).pathname, '/admin/skin/regenerate');
  assert.deepEqual(await binding.calls[0].json(), { generationId: 'generation-1' });

  const realign = await skinAdminProxy({
    request: new Request('https://controvetro.example/api/admin/skin/realign', {
      method: 'POST',
      headers: { 'X-Admin-Secret': 'admin-test-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ generationId: 'generation-1' }),
    }),
    env: context.env,
  });
  assert.equal(realign.status, 200);
  assert.equal(new URL(binding.calls[1].url).pathname, '/admin/skin/realign');
  assert.deepEqual(await binding.calls[1].json(), { generationId: 'generation-1' });
});
