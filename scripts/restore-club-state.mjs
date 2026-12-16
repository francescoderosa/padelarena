import { readFile } from 'node:fs/promises';
import { requestJson } from './http-json.mjs';

const DEFAULT_TARGET = 'https://controvetro.padelmate.it/api/sync';

function usage() {
  console.log(`Uso:
  node scripts/restore-club-state.mjs --backup-file <file>
  node scripts/restore-club-state.mjs --backup-file <file> --apply

Opzioni:
  --target <url>       Endpoint GET/PUT /api/sync
  --backup-file <file> Backup creato dallo script di update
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
    else if (arg === '--target' || arg === '--backup-file') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`Valore mancante per ${arg}`);
      options[arg === '--target' ? 'target' : 'backupFile'] = value;
    } else throw new Error(`Argomento non riconosciuto: ${arg}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return usage();
  if (!options.backupFile) throw new Error('Specificare --backup-file');
  const target = options.target || process.env.D1_SYNC_URL || DEFAULT_TARGET;
  const state = JSON.parse(await readFile(options.backupFile, 'utf8'));
  if (!state || typeof state !== 'object' || !Array.isArray(state.players) || !Array.isArray(state.matches) || !Array.isArray(state.tournaments)) {
    throw new Error('Il backup non contiene uno stato D1 valido');
  }

  console.log(`Backup: ${options.backupFile}`);
  console.log(`Endpoint: ${target}`);
  console.log(`Players: ${state.players.length}, matches: ${state.matches.length}, tournaments: ${state.tournaments.length}`);
  if (!options.apply) {
    console.log('Dry-run: nessuna scrittura eseguita. Aggiungere --apply per ripristinare D1.');
    return;
  }

  const response = await requestJson(target, { method: 'PUT', body: JSON.stringify(state) });
  console.log(`Ripristino completato: ${JSON.stringify(response)}`);
}

main().catch(error => {
  console.error(`Errore: ${error.message}`);
  process.exitCode = 1;
});
