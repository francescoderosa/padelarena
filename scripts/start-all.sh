#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

APP_PORT="${APP_PORT:-8789}"
WORKER_PORT="${WORKER_PORT:-8787}"
ASSETS_PORT="${ASSETS_PORT:-8788}"
PERSIST_DIR="${PERSIST_DIR:-.wrangler/state}"
PROVIDER="${PROVIDER:-cloudflare}"
WORKER_NAME="avatar-skin-local-$$"
LOG_DIR="${LOG_DIR:-${TMPDIR:-/tmp}}"
WORKER_LOG="$LOG_DIR/avatar-skin-worker.log"
PAGES_LOG="$LOG_DIR/avatar-skin-pages.log"
ASSETS_LOG="$LOG_DIR/avatar-skin-assets.log"

case "$PROVIDER" in
  cloudflare|mage|mock) ;;
  *)
    printf 'PROVIDER non valido: %s (valori ammessi: cloudflare, mage, mock)\n' "$PROVIDER" >&2
    exit 1
    ;;
esac

if [[ ! -f .env ]]; then
  printf 'File .env mancante. Copia .env.example in .env e compila i valori.\n' >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

CLUB_STATE_ID="${CLUB_STATE_ID:-}"
AVATAR_RATE_LIMIT_SALT="${AVATAR_RATE_LIMIT_SALT:-local-dev-avatar-rate-limit-salt}"
case "$CLUB_STATE_ID" in
  controvetro|controvetro-dev|controvetro-local) ;;
  '')
    printf 'CLUB_STATE_ID mancante in .env.\n' >&2
    exit 1
    ;;
  *)
    printf "CLUB_STATE_ID '%s' non riconosciuto; usa controvetro-local in locale.\n" "$CLUB_STATE_ID" >&2
    exit 1
    ;;
esac

if [[ "$PROVIDER" == 'mage' && -z "${MAGE_API_KEY:-}" ]]; then
  printf 'PROVIDER=mage richiede MAGE_API_KEY in .env.\n' >&2
  exit 1
fi

if [[ "$PROVIDER" == 'cloudflare' ]] && ! npx wrangler whoami >/dev/null 2>&1; then
  printf "Attenzione: wrangler non risulta autenticato; il provider Cloudflare richiede 'npx wrangler login'.\n" >&2
fi

if ! command -v python3 >/dev/null 2>&1; then
  printf 'python3 non trovato: serve per servire gli asset sorgente su %s.\n' "$ASSETS_PORT" >&2
  exit 1
fi

if [[ ! -d assets/players ]]; then
  printf 'Directory assets/players mancante.\n' >&2
  exit 1
fi

require_free_port() {
  local port="$1"
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    printf 'Porta %s gia in uso. Ferma il processo esistente e riprova.\n' "$port" >&2
    exit 1
  fi
}

require_free_port "$APP_PORT"
require_free_port "$WORKER_PORT"
require_free_port "$ASSETS_PORT"

ALLOW_LIVE='false'
if [[ "$PROVIDER" == 'cloudflare' || "$PROVIDER" == 'mage' ]]; then
  ALLOW_LIVE='true'
fi

SOURCE_CLUB_ALIAS=''
if [[ "$CLUB_STATE_ID" == 'controvetro-local' ]]; then
  SOURCE_CLUB_ALIAS='controvetro'
fi

SERVE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/avatar-assets.XXXXXX")"
WORKER_PID=''
PAGES_PID=''
ASSETS_PID=''

cleanup() {
  trap - EXIT INT TERM
  kill "${WORKER_PID:-}" "${PAGES_PID:-}" "${ASSETS_PID:-}" 2>/dev/null || true
  pkill -f "$WORKER_NAME" 2>/dev/null || true
  local port pid
  for port in "$APP_PORT" "$WORKER_PORT" "$ASSETS_PORT"; do
    while IFS= read -r pid; do
      [[ -n "$pid" ]] && kill "$pid" 2>/dev/null || true
    done < <(lsof -ti tcp:"$port" 2>/dev/null || true)
  done
  [[ -n "$SERVE_DIR" ]] && rm -rf "$SERVE_DIR"
}
trap cleanup EXIT INT TERM

printf '==> Migrazioni D1 locale (stato condiviso: %s)\n' "$PERSIST_DIR"
CI=1 npx wrangler d1 migrations apply controvetro-push --local \
  --config workers/avatar-skin/wrangler.toml \
  --persist-to "$PERSIST_DIR"

printf "==> Seed skin, budget e asset sorgente per club '%s'\n" "$CLUB_STATE_ID"
node scripts/avatar-skins/seed-local.mjs --execute-local \
  --persist-to "$PERSIST_DIR" \
  --club-id "$CLUB_STATE_ID"

printf '==> Asset sorgente su http://127.0.0.1:%s (solo assets/)\n' "$ASSETS_PORT"
ln -s "$ROOT_DIR/assets" "$SERVE_DIR/assets"
python3 -m http.server "$ASSETS_PORT" --bind 127.0.0.1 --directory "$SERVE_DIR" \
  >"$ASSETS_LOG" 2>&1 &
ASSETS_PID=$!

printf '==> Worker avatar-skin su http://127.0.0.1:%s (provider: %s)\n' "$WORKER_PORT" "$PROVIDER"
WORKER_ARGS=(
  dev --config workers/avatar-skin/wrangler.toml
  --name "$WORKER_NAME"
  --port "$WORKER_PORT"
  --persist-to "$PERSIST_DIR"
  --var "CLUB_STATE_ID:$CLUB_STATE_ID"
  --var "AVATAR_PROVIDER:$PROVIDER"
  --var "ALLOW_AVATAR_PROVIDER_LIVE:$ALLOW_LIVE"
  --var "AVATAR_RATE_LIMIT_SALT:$AVATAR_RATE_LIMIT_SALT"
)
if [[ -n "$SOURCE_CLUB_ALIAS" ]]; then
  WORKER_ARGS+=(--var "SOURCE_CLUB_ALIAS:$SOURCE_CLUB_ALIAS")
fi
if [[ -n "${PUSH_ADMIN_SECRET:-}" ]]; then
  WORKER_ARGS+=(--var "PUSH_ADMIN_SECRET:$PUSH_ADMIN_SECRET")
fi
CI=1 npx wrangler "${WORKER_ARGS[@]}" >"$WORKER_LOG" 2>&1 &
WORKER_PID=$!

worker_ready='false'
for _ in $(seq 1 90); do
  if curl -sf -m 2 -H "X-Avatar-Club-Id: $CLUB_STATE_ID" \
    "http://127.0.0.1:$WORKER_PORT/catalog" >/dev/null 2>&1; then
    worker_ready='true'
    break
  fi
  if ! kill -0 "$WORKER_PID" 2>/dev/null; then
    break
  fi
  sleep 1
done

if [[ "$worker_ready" != 'true' ]]; then
  printf 'Il worker non e partito. Log: %s\n' "$WORKER_LOG" >&2
  if grep -q 'remote proxy session\|edge-preview' "$WORKER_LOG" 2>/dev/null; then
    printf "Il binding AI remoto non e raggiungibile: esegui 'npx wrangler login' e riprova.\n" >&2
  fi
  tail -n 30 "$WORKER_LOG" >&2 || true
  exit 1
fi

printf '==> App Pages su http://127.0.0.1:%s\n' "$APP_PORT"
PAGES_ARGS=(pages dev . --port "$APP_PORT" --service "AVATAR_SKIN_SERVICE=$WORKER_NAME" --persist-to "$PERSIST_DIR")
if [[ -n "${JSONBIN_BIN_ID:-}" && -n "${JSONBIN_API_KEY:-}" ]]; then
  PAGES_ARGS+=(--binding "JSONBIN_BIN_ID=${JSONBIN_BIN_ID}" --binding "JSONBIN_API_KEY=${JSONBIN_API_KEY}")
fi
CI=1 npx wrangler "${PAGES_ARGS[@]}" >"$PAGES_LOG" 2>&1 &
PAGES_PID=$!

pages_ready='false'
for _ in $(seq 1 60); do
  if curl -sf -m 2 "http://127.0.0.1:$APP_PORT/api/avatar-skins/catalog" >/dev/null 2>&1; then
    pages_ready='true'
    break
  fi
  if ! kill -0 "$PAGES_PID" 2>/dev/null; then
    break
  fi
  sleep 1
done

if [[ "$pages_ready" != 'true' ]]; then
  printf "L'app Pages non risponde su /api/avatar-skins/catalog. Log: %s\n" "$PAGES_LOG" >&2
  tail -n 30 "$PAGES_LOG" >&2 || true
  exit 1
fi

cat <<EOF

Stack locale pronto:
  App:      http://localhost:$APP_PORT
  Worker:   http://localhost:$WORKER_PORT
  Asset:    http://localhost:$ASSETS_PORT
  Club:     $CLUB_STATE_ID
  Provider: $PROVIDER (live=$ALLOW_LIVE)
  Source:   ${SOURCE_CLUB_ALIAS:-$CLUB_STATE_ID}

Apri un profilo giocatore e applica una skin.
Log:
  worker: $WORKER_LOG
  pages:  $PAGES_LOG
  assets: $ASSETS_LOG

Ctrl-C per fermare tutto.
EOF

wait
