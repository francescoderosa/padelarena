import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { reserveAttempt } from '../src/budget.js';
import { dayStart } from '../src/config.js';
import { acquireLease } from '../src/leases.js';
import { buildSeedSql } from '../../../scripts/avatar-skins/seed-local.mjs';
import { createTestContext, TEST_NOW } from './helpers/context.mjs';

const projectRoot = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));

async function insertGenerations(context, count) {
  const generations = [];
  const sourceStatements = [];
  const generationStatements = [];
  const skin = await context.db.prepare('SELECT generation_version FROM avatar_skins WHERE skin_id = ?')
    .bind('santa').first();
  assert.ok(skin, 'La skin santa deve essere presente nel catalogo di test');
  for (let index = 0; index < count; index += 1) {
    const generationId = `budget-generation-${index}`;
    const playerId = `budget-player-${index}`;
    generations.push({ generationId, playerId });
    sourceStatements.push(context.db.prepare(`
      INSERT INTO avatar_source_assets (
        club_id, player_id, eligibility_status, reason_code, asset_path, sha256,
        byte_size, mime_type, manifest_version, created_at, updated_at
      ) VALUES ('controvetro-dev', ?, 'eligible', NULL, ?, ?, 100, 'image/webp', 1, ?, ?)
      `).bind(playerId, `assets/players/${playerId}_full.webp`, 'a'.repeat(64), TEST_NOW, TEST_NOW));
    generationStatements.push(context.db.prepare(`
      INSERT INTO avatar_generations (
        generation_id, club_id, player_id, skin_id, generation_version, status, created_at, updated_at
      ) VALUES (?, 'controvetro-dev', ?, 'santa', ?, 'pending', ?, ?)
    `).bind(generationId, playerId, skin.generation_version, TEST_NOW, TEST_NOW));
  }
  await context.db.batch([...sourceStatements, ...generationStatements]);
  return generations;
}

async function reserve(context, generationId, credits) {
  const generation = await context.db.prepare('SELECT * FROM avatar_generations WHERE generation_id = ?')
    .bind(generationId).first();
  const acquired = await acquireLease(context.env, generation, ['pending']);
  return reserveAttempt(context.env, acquired.generation, acquired.lease, {
    sourceUrl: 'https://assets.test/source.png', prompt: 'test',
    generationVersion: generation.generation_version,
  }, credits);
}

test('budget giornaliero: 4 prenotazioni da 27 su 110, la quinta fallisce; rollover UTC il giorno dopo', async t => {
  const context = await createTestContext(t, { provider: null });
  const generations = await insertGenerations(context, 6);

  for (let index = 0; index < 4; index += 1) {
    await reserve(context, generations[index].generationId, 27);
  }
  let budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.limit_gems, 110);
  assert.equal(budget.reserved_gems, 108);
  assert.equal(budget.spent_gems, 0);
  assert.equal(budget.period_start, dayStart(TEST_NOW));
  assert.equal((await context.db.prepare('SELECT COUNT(*) AS count FROM avatar_attempts').first()).count, 4);

  await assert.rejects(
    reserve(context, generations[4].generationId, 27),
    error => error.code === 'BUDGET_EXHAUSTED',
  );
  assert.equal((await context.db.prepare('SELECT COUNT(*) AS count FROM avatar_attempts').first()).count, 4);
  budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.reserved_gems, 108);

  const migration = await readFile(path.join(projectRoot, 'migrations/0003_avatar_skins.sql'), 'utf8');
  await context.db.exec(migration);
  await context.db.exec(buildSeedSql({ manifest: context.manifest, catalog: context.catalog, now: TEST_NOW + 1000 }));
  budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.reserved_gems, 108);
  assert.equal(budget.limit_gems, 110);

  context.env.AVATAR_TEST_NOW = TEST_NOW + 86400000;
  await reserve(context, generations[5].generationId, 27);
  budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.period_start, dayStart(TEST_NOW + 86400000));
  assert.equal(budget.reserved_gems, 27);
  assert.equal(budget.spent_gems, 0);
  assert.equal(budget.lifetime_spent_gems, 0);
});

test('budget totale: il tetto lifetime blocca anche se il giornaliero ha capienza', async t => {
  const context = await createTestContext(t, {
    provider: null,
    env: { AVATAR_BUDGET_TOTAL_CREDITS: '30' },
  });
  const generations = await insertGenerations(context, 3);

  await reserve(context, generations[0].generationId, 27);
  let budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.lifetime_limit_gems, 30);
  assert.equal(budget.reserved_gems, 27);

  await assert.rejects(
    reserve(context, generations[1].generationId, 27),
    error => error.code === 'BUDGET_EXHAUSTED',
  );
  assert.equal((await context.db.prepare('SELECT COUNT(*) AS count FROM avatar_attempts').first()).count, 1);
  budget = await context.db.prepare('SELECT * FROM avatar_budget_accounts').first();
  assert.equal(budget.reserved_gems, 27);
});
