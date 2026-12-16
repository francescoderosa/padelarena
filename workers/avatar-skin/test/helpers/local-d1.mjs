import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SQLITE = process.env.SQLITE3_BIN || '/usr/bin/sqlite3';
const projectRoot = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const tempRoot = path.join(projectRoot, 'workers/avatar-skin/test/.tmp');

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Numero SQL non valido');
    return String(value);
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

function interpolate(sql, params) {
  let index = 0;
  return sql.replaceAll('?', () => {
    if (index >= params.length) throw new Error('Parametri D1 insufficienti');
    return sqlLiteral(params[index++]);
  });
}

function executeSql(databasePath, sql) {
  return new Promise((resolve, reject) => {
    const child = spawn(SQLITE, ['-json', '-bail', databasePath], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let stdinError = null;
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', error => { stdinError = error; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) reject(new Error(stderr.trim() || `sqlite3 exit ${code}`));
      else if (stdinError && stdinError.code !== 'EPIPE') reject(stdinError);
      else resolve(stdout);
    });
    child.stdin.end(`.timeout 15000\n${sql}`);
  });
}

function parseResultSets(stdout) {
  const sets = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < stdout.length; index += 1) {
    const character = stdout[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
    } else if (character === '[') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (character === ']') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        sets.push(JSON.parse(stdout.slice(start, index + 1)));
        start = -1;
      }
    }
  }
  return sets;
}

class LocalD1Statement {
  constructor(database, sql, params = []) {
    this.database = database;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new LocalD1Statement(this.database, this.sql, params);
  }

  async run() {
    const [result] = await this.database.batch([this]);
    return { success: true, results: result.results, meta: result.meta };
  }

  async all() {
    const [result] = await this.database.batch([this]);
    return { success: true, results: result.results, meta: result.meta };
  }

  async first() {
    const { results } = await this.all();
    return results[0] || null;
  }
}

export class LocalD1 {
  constructor(databasePath) {
    this.databasePath = databasePath;
  }

  prepare(sql) {
    return new LocalD1Statement(this, sql);
  }

  async batch(statements) {
    const script = ['BEGIN IMMEDIATE;'];
    statements.forEach((statement, index) => {
      script.push(`${interpolate(statement.sql, statement.params)};`);
      script.push(`SELECT '__avatar_statement_${index}__' AS marker, changes() AS changes;`);
    });
    script.push('COMMIT;');
    const sets = parseResultSets(await executeSql(this.databasePath, script.join('\n')));
    const results = statements.map(() => ({ results: [], meta: { changes: 0 } }));
    let pendingRows = [];
    for (const rows of sets) {
      if (rows.length === 1 && typeof rows[0]?.marker === 'string' && rows[0].marker.startsWith('__avatar_statement_')) {
        const statementIndex = Number(rows[0].marker.replace('__avatar_statement_', '').replace('__', ''));
        results[statementIndex].results.push(...pendingRows);
        results[statementIndex].meta.changes = rows[0].changes;
        pendingRows = [];
      } else {
        pendingRows.push(...rows);
      }
    }
    return results.map(result => ({ success: true, ...result }));
  }

  async exec(sql) {
    await executeSql(this.databasePath, sql);
  }
}

export async function createLocalD1(t) {
  await mkdir(tempRoot, { recursive: true });
  const directory = await mkdtemp(path.join(tempRoot, 'case-'));
  const databasePath = path.join(directory, 'test.sqlite3');
  const database = new LocalD1(databasePath);
  for (const migration of [
    '0002_club_state.sql',
    '0003_avatar_skins.sql',
    '0004_avatar_provider_pricing.sql',
    '0005_avatar_output_size.sql',
    '0006_avatar_source_webp.sql',
    '0007_avatar_generation_complete.sql',
  ]) {
    const sql = await readFile(path.join(projectRoot, 'migrations', migration), 'utf8');
    await database.exec(sql);
  }
  t.after(async () => rm(directory, { recursive: true, force: true }));
  return database;
}
