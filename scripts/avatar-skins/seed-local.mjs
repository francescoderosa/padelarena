import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function sqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('Valore SQL numerico non valido');
    return String(value);
  }
  if (typeof value === 'boolean') return value ? '1' : '0';
  return `'${String(value).replaceAll("'", "''")}'`;
}

function tuple(values) {
  return `(${values.map(sqlValue).join(', ')})`;
}

export function buildSeedSql({ manifest, catalog, now = Date.now(), transaction = true, clubId = null }) {
  if (!Number.isSafeInteger(now) || !Array.isArray(manifest?.records) || !Array.isArray(catalog?.skins)) {
    throw new Error('Seed input non valido');
  }
  const statements = [];
  if (transaction) statements.push('BEGIN IMMEDIATE;');
  statements.push(`INSERT INTO avatar_budget_accounts (budget_id, limit_gems, reserved_gems, spent_gems, released_gems, updated_at)
VALUES ('global', 110, 0, 0, 0, ${sqlValue(now)})
ON CONFLICT(budget_id) DO NOTHING;`);

  for (const skin of catalog.skins) {
    const endAt = skin.eventEndAt ? Date.parse(skin.eventEndAt) : null;
    const startAt = skin.eventStartAt ? Date.parse(skin.eventStartAt) : null;
    statements.push(`INSERT INTO avatar_skins (
  skin_id, label, prompt, generation_version, event_start_at, event_end_at, enabled, created_at, updated_at
) VALUES ${tuple([
      skin.skinId, skin.label, skin.prompt, skin.generationVersion, startAt, endAt, skin.enabled, now, now,
    ])}
ON CONFLICT(skin_id) DO UPDATE SET
  label = excluded.label,
  prompt = excluded.prompt,
  generation_version = excluded.generation_version,
  event_start_at = excluded.event_start_at,
  event_end_at = excluded.event_end_at,
  enabled = excluded.enabled,
  updated_at = excluded.updated_at;`);
  }

  for (const record of manifest.records) {
    const eligible = record.eligibilityStatus === 'eligible';
    statements.push(`INSERT INTO avatar_source_assets (
  club_id, player_id, eligibility_status, reason_code, asset_path, sha256,
  byte_size, mime_type, manifest_version, created_at, updated_at
) VALUES ${tuple([
      clubId || record.clubId,
      record.playerId,
      record.eligibilityStatus,
      record.reasonCode,
      eligible ? record.assetPath : null,
      eligible ? record.sha256 : null,
      eligible ? record.byteSize : null,
      eligible ? record.mimeType : null,
      record.manifestVersion,
      now,
      now,
    ])}
ON CONFLICT(club_id, player_id) DO UPDATE SET
  eligibility_status = excluded.eligibility_status,
  reason_code = excluded.reason_code,
  asset_path = excluded.asset_path,
  sha256 = excluded.sha256,
  byte_size = excluded.byte_size,
  mime_type = excluded.mime_type,
  manifest_version = excluded.manifest_version,
  updated_at = excluded.updated_at;`);
  }

  if (transaction) statements.push('COMMIT;');
  return statements.join('\n');
}

function parseArguments(args) {
  const options = { executeLocal: false, database: 'controvetro-push', persistTo: null, clubId: null };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--execute-local') options.executeLocal = true;
    else if (argument === '--database') {
      options.database = args[index + 1] || '';
      index += 1;
    } else if (argument === '--persist-to') {
      options.persistTo = args[index + 1] || '';
      index += 1;
    } else if (argument === '--club-id') {
      options.clubId = args[index + 1] || '';
      index += 1;
    } else if (argument === '--help') options.help = true;
    else throw new Error(`Argomento non consentito: ${argument}; il seed remoto non e' supportato`);
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(options.database)) throw new Error('Nome database non valido');
  if (options.persistTo === '') throw new Error('Percorso --persist-to non valido');
  if (options.clubId !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(options.clubId)) throw new Error('Club ID non valido');
  return options;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log('Uso: node scripts/avatar-skins/seed-local.mjs [--database NAME] [--persist-to DIR] [--club-id ID] [--execute-local]\nSenza --execute-local stampa soltanto SQL. --club-id riscrive il club degli asset sorgente. Il flag --remote non esiste.');
    return;
  }
  const rootDir = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
  const [manifest, catalog] = await Promise.all([
    readFile(path.join(rootDir, 'workers/avatar-skin/source-manifest.json'), 'utf8').then(JSON.parse),
    readFile(path.join(rootDir, 'workers/avatar-skin/catalog-seed.json'), 'utf8').then(JSON.parse),
  ]);
  const sql = buildSeedSql({ manifest, catalog, transaction: false, clubId: options.clubId });
  if (!options.executeLocal) {
    console.log(sql);
    return;
  }
  const wranglerArgs = [
    'd1', 'execute', options.database,
    '--local',
    '--config', path.join(rootDir, 'workers/avatar-skin/wrangler.toml'),
    '--command', sql,
  ];
  if (options.persistTo) wranglerArgs.push('--persist-to', path.resolve(options.persistTo));
  const result = spawnSync('wrangler', wranglerArgs, { cwd: rootDir, stdio: 'inherit', env: { ...process.env, CI: '1' } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Seed locale fallito con exit code ${result.status}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`Seed locale fallito: ${error.message}`);
    process.exitCode = 1;
  });
}
