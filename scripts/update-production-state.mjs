import { readFile, writeFile } from 'node:fs/promises';
import { requestJson } from './http-json.mjs';

const DEFAULT_TARGET = 'https://controvetro.padelmate.it/api/sync';
const TOURNAMENT_ID = 'mxf17dxwkdxb';
const OLD_PLAYER_ID = 'mvzv329qdc6g';
const NEW_PLAYER_ID = 'mxh77j8pfygy';
const REPLAY_MATCH_ORDER = [
  'mxghvm9c80n9',
  'mxghvut4e801',
  'mxgiuq8q0f41',
  'mxgk02urfgx7',
  'mxgiuyfhwx09',
  'mxgivvj7e5jj',
];
const DISPLAY_MATCHUP_ORDER = [
  'mxghvm9c80n9',
  'mxghvut4e801',
  'mxgiuyfhwx09',
  'mxgivvj7e5jj',
  'mxgiuq8q0f41',
  'mxgk02urfgx7',
];

function usage() {
  console.log(`Uso:
  D1_SYNC_URL=${DEFAULT_TARGET} node scripts/update-production-state.mjs
  D1_SYNC_URL=${DEFAULT_TARGET} node scripts/update-production-state.mjs --apply

Opzioni:
  --target <url>       Endpoint GET/PUT /api/sync
  --source-file <file> Stato di partenza; default: stato attuale D1
  --backup-file <file> File di backup; default: backup-club-state-<timestamp>.json
  --preview-file <file> Scrive il JSON trasformato senza applicarlo
  --apply              Scrive su D1; senza questa opzione esegue solo dry-run
  --help               Mostra questo messaggio
`);
}

function parseArgs(args) {
  const options = { apply: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--help') options.help = true;
    else if (arg === '--target' || arg === '--source-file' || arg === '--backup-file' || arg === '--preview-file') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`Valore mancante per ${arg}`);
      if (arg === '--target') options.target = value;
      else if (arg === '--source-file') options.sourceFile = value;
      else if (arg === '--backup-file') options.backupFile = value;
      else options.previewFile = value;
    } else throw new Error(`Argomento non riconosciuto: ${arg}`);
  }
  return options;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function updateState(record) {
  if (!record || !Array.isArray(record.players) || !Array.isArray(record.matches) || !Array.isArray(record.tournaments)) {
    throw new Error('La risposta D1 non contiene uno stato valido');
  }

  const state = clone(record);
  const tournament = state.tournaments.find(t => t.id === TOURNAMENT_ID);
  if (!tournament) throw new Error(`Torneo ${TOURNAMENT_ID} non trovato`);

  const targetMatches = state.matches.filter(m => m.tournamentId === TOURNAMENT_ID);
  if (targetMatches.length !== REPLAY_MATCH_ORDER.length) {
    throw new Error(`Attese ${REPLAY_MATCH_ORDER.length} partite del torneo, trovate ${targetMatches.length}`);
  }
  const byId = new Map(targetMatches.map(match => [match.id, match]));
  for (const id of REPLAY_MATCH_ORDER) {
    if (!byId.has(id)) throw new Error(`Partita attesa non trovata: ${id}`);
  }

  const oldPlayer = state.players.find(player => player.id === OLD_PLAYER_ID);
  const newPlayer = state.players.find(player => player.id === NEW_PLAYER_ID);
  if (!oldPlayer || !newPlayer) throw new Error('Giocatore uscente o subentrante non trovato');
  oldPlayer.elo = 1000;
  newPlayer.elo = 977;

  tournament.couples = tournament.couples.map(couple => couple.map(id => id === OLD_PLAYER_ID ? NEW_PLAYER_ID : id));
  for (const match of targetMatches) {
    match.teamA = match.teamA.map(id => id === OLD_PLAYER_ID ? NEW_PLAYER_ID : id);
    match.teamB = match.teamB.map(id => id === OLD_PLAYER_ID ? NEW_PLAYER_ID : id);
  }

  const targetIds = new Set(REPLAY_MATCH_ORDER);
  const firstTargetIndex = state.matches
    .slice(0, state.matches.findIndex(match => targetIds.has(match.id)))
    .filter(match => !targetIds.has(match.id)).length;
  const reordered = REPLAY_MATCH_ORDER.map(id => byId.get(id));
  state.matches = state.matches.filter(match => !targetIds.has(match.id));
  state.matches.splice(firstTargetIndex, 0, ...reordered);
  const displayOrder = new Map(DISPLAY_MATCHUP_ORDER.map((id, index) => [id, index]));
  tournament.matchups = [...tournament.matchups].sort((a, b) => {
    const orderA = displayOrder.get(a.matchId);
    const orderB = displayOrder.get(b.matchId);
    return (orderA ?? DISPLAY_MATCHUP_ORDER.length) - (orderB ?? DISPLAY_MATCHUP_ORDER.length);
  });
  state.updatedAt = Date.now();
  return state;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return usage();
  const target = options.target || process.env.D1_SYNC_URL || DEFAULT_TARGET;
  const backupFile = options.backupFile || `backup-club-state-${Date.now()}.json`;
  const current = await requestJson(target);
  if (!current?.record) throw new Error('D1 non contiene alcun record');

  await writeFile(backupFile, `${JSON.stringify(current.record, null, 2)}\n`, 'utf8');
  const source = options.sourceFile
    ? JSON.parse(await readFile(options.sourceFile, 'utf8'))
    : current.record;
  const updated = updateState(source.record ?? source);
  if (options.previewFile) {
    await writeFile(options.previewFile, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
  }

  console.log(`Backup D1 salvato in: ${backupFile}`);
  console.log(`Endpoint: ${target}`);
  console.log(`Ordine replay ELO: ${REPLAY_MATCH_ORDER.join(', ')}`);
  console.log(`Ordine tabellone: ${DISPLAY_MATCHUP_ORDER.join(', ')}`);
  if (options.previewFile) console.log(`JSON trasformato salvato in: ${options.previewFile}`);
  if (!options.apply) {
    console.log('Dry-run: nessuna scrittura eseguita. Aggiungere --apply per aggiornare D1.');
    return;
  }

  const result = await requestJson(target, {
    method: 'PUT',
    body: JSON.stringify(updated),
  });
  console.log(`Aggiornamento completato: ${JSON.stringify(result)}`);
}

main().catch(error => {
  console.error(`Errore: ${error.message}`);
  process.exitCode = 1;
});
