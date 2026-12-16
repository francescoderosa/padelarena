# Piano implementazione Avatar Skin

## Stato del documento

- Stato: implementation-ready per implementazione locale, subordinata ai gate operativi in fondo.
- Data revisione: 2026-12-07.
- Baseline verificata: branch `feature/avatar-skins`, HEAD `3b22a4c`.
- Ambito iniziale: skin `santa` ed `elf`, generate dal `_full.webp` canonicalizzato del player.
- Scadenza delle skin natalizie: `2027-01-07T00:00:00Z` inclusa.
- Ambiente di questa attività: sola documentazione; nessuna implementazione, commit, deploy o migrazione remota è autorizzato da questo piano.

Il working tree contiene modifiche preesistenti non correlate. Non fanno parte del piano operativo `.DS_Store`, `PIANO_MIGRAZIONE_BACKEND.md` alla radice, `preview-avatars-santa.svg`, `assets/players/backup/`, `assets/players/denormalized/` e altri artefatti non indicati.

---

## 1. Diagnosi architetturale

La PWA attuale è una vanilla app senza build step: `app.js` concentra rendering e stato, mentre `playerImageMarkup()` sceglie fra `_closeup.webp`, `_complete.webp` e `_full.webp`. Le immagini mancanti ricadono sui placeholder statici PNG. La persistenza usa il documento `club_state`; non esistono ancora ownership, membership o autenticazione del player.

Il servizio Avatar Skin deve quindi aggiungere un bounded context senza trasformare il progetto in una nuova piattaforma:

1. una sola generazione AI deve produrre le varianti `complete` e `full` riutilizzate nei contesti player, tranne Roster e Best Mates;
2. l'esistenza del player o la risolvibilità di un URL statico non può dimostrare l'eligibility;
3. apply, stato e immagine devono avere contratti distinti, così frontend e Worker non dipendono da risposte miste JSON/binarie;
4. il costo deve essere riservato prima di una nuova submission provider, anche sotto concorrenza;
5. il completamento lazy richiede lease e fencing, non una macchina basata su Cron, Queue o Durable Objects;
6. `avatarSkin` nello stato sportivo è una selezione con cache dello stato, non la fonte autoritativa del risultato di generazione.

### Decisioni approvate vincolanti

- Una generazione per `(club_id, player_id, skin_id, generation_version)` produce un output `complete` con sfondo e un output `full` derivato tramite segmentazione foreground, senza una seconda chiamata AI e senza varianti `_closeup` generate.
- La skin è visibile in profilo, fullscreen, classifica, match, dettagli match, anteprime squadra, tornei, selezione partecipanti e ogni altra vista player, esclusi soltanto Roster e Best Mates.
- Fino a `completed` si mostra l'originale. Anche `failed`, `expired`, `version_changed`, stato incerto o immagine non valida mostrano l'originale.
- Dal `2027-01-07T00:00:00Z` si mostrano gli originali e nuovi `apply` sono rifiutati. R2 e `avatarSkin` non vengono cancellati.
- Il trust model MVP è club-wide, senza ownership. Budget globale iniziale: 1080 Gems, pari a 40 attempt nominali da 27 Gems, circa 1,08 USD totali e 0,027 USD per attempt.
- Rate limit attivo e auto-top-up Mage disattivato. Join di un pending e lettura dello status non consumano attempt slot né nuovo budget.
- Le tabelle `avatar_*` usano inizialmente `PUSH_DB`; `controvetro-dev` e `controvetro` restano separati tramite `club_id`. Catalogo e migrazioni sono globali per il database condiviso.
- Recovery esclusivamente lazy su richiesta/status e tramite endpoint admin; niente Cron, Queue o Durable Objects. Un output mai recuperato può andare perduto alla retention Mage.
- Implementazione locale completa, adapter Mage reale incluso, ma provider predefinito locale/test `mock` e nessun addebito automatico.

---

## 2. Confini e flusso tecnico

```text
Browser PWA
  -> Pages Functions /api/avatar-skins/*
      -> Service Binding AVATAR_SKIN_SERVICE
          -> Avatar Skin Worker
              -> PUSH_DB condiviso
              -> R2 generated assets
              -> adapter mock oppure Mage/Mango V3 Turbo
```

### 2.1 Pages Function

Responsabilità:

- validare metodo, content type, dimensione body e identificativi a livello sintattico;
- risolvere il club tramite configurazione server, mai tramite un `clubId` autorevole del client;
- usare `resolveRequestContext(request, env)` come unico punto di evoluzione verso JWT/account/membership;
- inoltrare al Worker tramite Service Binding;
- mantenere separati JSON e stream binario;
- normalizzare gli errori pubblici senza stack, secret, URL Mage o prompt completi.

Per le rotte avatar `CLUB_STATE_ID` è obbligatorio e deve essere `controvetro-dev` nell'ambiente dev e `controvetro` in production. Il fallback sul hostname usato dal vecchio sync non deve decidere da solo il club avatar: configurazione assente o ambigua produce `503 SERVICE_NOT_CONFIGURED`.

### 2.2 Avatar Skin Worker

Responsabilità:

- catalogo globale e finestre temporali;
- registry/eligibility delle sorgenti;
- verifica del player nel `club_state` del club risolto;
- apply idempotente, join pending e derivazione dello stato pubblico;
- attempt, budget, rate limit, billing e usage events;
- lease, fencing e recovery lazy;
- validazione sorgente/output e persistenza R2;
- adapter provider tramite dispatch table.

### 2.3 Frontend

Responsabilità:

- caricare catalogo ed eligibility dal server;
- disabilitare l'apply quando il player non è eligible, mostrando la motivazione;
- mantenere un intent crescente per ignorare risposte stale;
- salvare `avatarSkin` soltanto dopo `200` o `202` validi e poi riconciliarne lo stato;
- risolvere un unico URL generato per tutti i contesti ammessi;
- mantenere Roster e Best Mates sempre sugli asset originali;
- non generare né richiedere varianti grafiche aggiuntive.

### 2.4 Fuori scope

- CMS admin generale, editing UI di prompt/catalogo/date;
- Account Service, login, membership e ownership player;
- Queue, Cron, Durable Objects, KV o webhook obbligatorio;
- riscrittura del sync whole-state o migrazione dei dati sportivi a tabelle separate;
- upload generale di immagini dal browser;
- nuovi crop, nuove generazioni per vista o pipeline di image processing;
- migrazione degli originali in R2;
- deploy, commit, migrazioni remote o real-provider smoke senza i gate espliciti.

---

## 3. Moduli e path proposti

I path sono contratti di lavoro per gli executor; non implicano che i file siano già presenti.

```text
functions/api/avatar-skins/_shared.js
functions/api/avatar-skins/catalog.js
functions/api/avatar-skins/apply.js
functions/api/avatar-skins/status.js
functions/api/avatar-skins/image.js
functions/api/admin/avatar-skins/_shared.js
functions/api/admin/avatar-skins/reset.js
functions/api/admin/avatar-skins/recover.js

workers/avatar-skin/wrangler.toml
workers/avatar-skin/source-registry.json
workers/avatar-skin/catalog-seed.json
workers/avatar-skin/src/index.js
workers/avatar-skin/src/http.js
workers/avatar-skin/src/dto.js
workers/avatar-skin/src/catalog.js
workers/avatar-skin/src/eligibility.js
workers/avatar-skin/src/generations.js
workers/avatar-skin/src/attempts.js
workers/avatar-skin/src/budget.js
workers/avatar-skin/src/rate-limit.js
workers/avatar-skin/src/leases.js
workers/avatar-skin/src/recovery.js
workers/avatar-skin/src/images.js
workers/avatar-skin/src/r2.js
workers/avatar-skin/src/providers/index.js
workers/avatar-skin/src/providers/mage.js
workers/avatar-skin/src/providers/mock.js
workers/avatar-skin/test/

migrations/0003_avatar_skins.sql
scripts/avatar-skins/build-source-manifest.mjs
scripts/avatar-skins/seed-local.mjs

avatar-skins.js
app.js
style.css
index.html
sw.js
tests/avatar-skins/
```

`avatar-skins.js` è caricato prima di `app.js` senza introdurre un bundler ed espone un unico namespace `window.AvatarSkins`. Non si converte tutta la PWA a moduli ES soltanto per questa feature. Il namespace contiene client API, normalizzazione DTO, state machine, resolver immagini e controller profilo.

La logica guidata da casi usa lookup table:

- `PROVIDER_ADAPTERS = { mock, mage }`;
- `PUBLIC_ERROR_HTTP = { CODE: status }`;
- `AVATAR_CONTEXT_POLICIES` per rendering e fit CSS;
- `AVATAR_STATE_POLICIES` per visibilità immagine, polling e possibilità di apply;
- `AVATAR_ERROR_COPY` per i messaggi UI.

Non sono ammesse catene di `if/else` o `switch` duplicate per aggiungere una vista, un provider o uno stato.

---

## 4. Registry server-side ed eligibility fail-closed

### 4.1 Principio

Un player è eligible soltanto se tutte le condizioni seguenti sono vere:

1. esiste in `club_state.players` per il club risolto;
2. ha una riga `avatar_source_assets` con `eligibility_status = 'eligible'` per lo stesso `(club_id, player_id)`;
3. la riga deriva dal manifest versionato e contiene path canonico, SHA-256, dimensione e MIME validi;
4. il path è esattamente `assets/players/{playerId}_full.webp`, dopo validazione dell'ID;
5. la sorgente live risponde con un WebP reale entro il limite configurato e con hash/dimensione coincidenti col manifest;
6. non è `placeholder_full.png`, non ha il contenuto di un placeholder noto e non è un record disabilitato o ambiguo.

La presenza in `club_state`, un HTTP 200 del file statico, un MIME dichiarato o l'esistenza di un record generato in passato non bastano singolarmente. Ogni dubbio produce esito negativo.

### 4.2 Registry versionato e manifest verificato

`workers/avatar-skin/source-registry.json` elenca esplicitamente i player attesi per `controvetro-dev` e `controvetro`. Non contiene URL arbitrari: soltanto `manifestVersion`, club e player ID.

`scripts/avatar-skins/build-source-manifest.mjs`:

- legge soltanto i path diretti `assets/players/<id>_full.webp` degli ID elencati;
- non attraversa ricorsivamente `backup/`, `denormalized/`, `normalized/` o altre directory;
- rifiuta symlink, file mancanti, file vuoti, WebP non validi e dimensioni oltre `AVATAR_SOURCE_MAX_BYTES`;
- calcola SHA-256 e byte size;
- confronta l'hash con `placeholder_full.png` e con una denylist di hash placeholder versionata nel manifest;
- genera record `eligible` oppure `ineligible` con un reason code, mai un eligible in caso di errore;
- produce un manifest ripetibile con `manifestVersion`, metadata sorgente ed eligibility.

`seed-local.mjs` sincronizza il manifest nel D1 locale. Un seed remoto è una migrazione operativa distinta e richiede il relativo gate. Il seed usa upsert idempotenti per i soli club presenti nel manifest; non azzera budget, generazioni o altri club.

Reason code pubblici ammessi:

- `SOURCE_NOT_REGISTERED`: nessuna riga registry eligible;
- `SOURCE_MISSING`: `_full.webp` assente al momento del manifest o del preflight;
- `SOURCE_PLACEHOLDER`: placeholder noto o contenuto coincidente;
- `SOURCE_DISABLED`: sorgente disabilitata esplicitamente;
- `SOURCE_METADATA_INVALID`: metadata/path/hash incoerenti;
- `SOURCE_UNAVAILABLE`: sorgente non raggiungibile o non leggibile;
- `SOURCE_INTEGRITY_MISMATCH`: contenuto live diverso dal manifest;
- `PLAYER_NOT_FOUND`: player assente dal club.

Il catalogo espone soltanto `eligible` e `reasonCode`, mai path, hash, URL sorgente o metadata interni. Se la UI non trova il player nella risposta, assume `eligible = false` e usa `SOURCE_NOT_REGISTERED`.

### 4.3 Preflight apply

Ogni apply, incluso un potenziale cache hit, ripete il controllo registry e il preflight della sorgente prima di budget, rate limit o provider. Il Worker costruisce l'URL come:

```text
{AVATAR_SOURCE_BASE_URL}/assets/players/{encodeURIComponent(playerId)}_full.webp
```

`AVATAR_SOURCE_BASE_URL` è allowlistata per ambiente. Il client non invia mai `baseImageUrl`, path, hash o URL provider.

Il preflight:

- usa timeout e soltanto HTTPS fuori dal loopback locale;
- non segue redirect verso host non allowlistati;
- rifiuta `Content-Length` oltre `AVATAR_SOURCE_MAX_BYTES`;
- se la lunghezza manca o è falsa, legge con reader e limite massimo + 1 byte;
- verifica PNG magic bytes, byte size e SHA-256;
- chiude/cancella il body quando il limite viene superato.

Il catalogo è una fotografia del registry e non esegue N fetch live. Se il file sparisce dopo il seed, il catalogo può essere temporaneamente ottimistico, ma l'apply fallisce chiuso prima di spendere e aggiorna la UI con l'errore pubblico.

---

## 5. Modello dati D1 completo

Tutti i timestamp D1 sono integer Unix millisecondi UTC. Le API li serializzano ISO 8601. Gli importi Gems sono integer; i costi USD sono integer millionesimi di USD (`*_cost_micros`) per evitare float.

La migrazione `0003_avatar_skins.sql` viene applicata una sola volta per database. Su `PUSH_DB` remoto condiviso non va ripetuta per club.

```sql
CREATE TABLE IF NOT EXISTS avatar_skins (
  skin_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  prompt TEXT NOT NULL,
  generation_version INTEGER NOT NULL CHECK (generation_version > 0),
  event_start_at INTEGER,
  event_end_at INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (event_end_at IS NULL OR event_start_at IS NULL OR event_end_at > event_start_at)
);

CREATE TABLE IF NOT EXISTS avatar_source_assets (
  club_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  eligibility_status TEXT NOT NULL CHECK (eligibility_status IN ('eligible', 'ineligible')),
  reason_code TEXT,
  asset_path TEXT,
  sha256 TEXT,
  byte_size INTEGER,
  mime_type TEXT,
  manifest_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (club_id, player_id),
  CHECK (
    (eligibility_status = 'eligible'
      AND reason_code IS NULL
      AND asset_path IS NOT NULL
      AND length(sha256) = 64
      AND byte_size > 0
      AND mime_type = 'image/png')
    OR
    (eligibility_status = 'ineligible' AND reason_code IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS avatar_generations (
  generation_id TEXT PRIMARY KEY,
  club_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  skin_id TEXT NOT NULL REFERENCES avatar_skins(skin_id),
  generation_version INTEGER NOT NULL CHECK (generation_version > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
  r2_key TEXT,
  output_mime TEXT CHECK (output_mime IS NULL OR output_mime IN ('image/png', 'image/jpeg')),
  output_bytes INTEGER,
  output_sha256 TEXT,
  complete_r2_key TEXT,
  complete_output_mime TEXT CHECK (complete_output_mime IS NULL OR complete_output_mime IN ('image/png', 'image/jpeg')),
  complete_output_bytes INTEGER,
  complete_output_sha256 TEXT,
  provider TEXT,
  provider_model TEXT,
  provider_request_id TEXT,
  provider_status_url TEXT,
  active_attempt_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  retry_authorized INTEGER NOT NULL DEFAULT 0 CHECK (retry_authorized IN (0, 1)),
  lease_owner TEXT,
  lease_token TEXT,
  lease_expires_at INTEGER,
  fencing_token INTEGER NOT NULL DEFAULT 0,
  next_poll_at INTEGER,
  last_poll_at INTEGER,
  error_code TEXT,
  error_detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  failed_at INTEGER,
  UNIQUE (club_id, player_id, skin_id, generation_version),
  CHECK (status <> 'completed' OR (r2_key IS NOT NULL AND output_mime IS NOT NULL AND output_bytes > 0))
);

CREATE INDEX IF NOT EXISTS idx_avatar_generations_club_player
  ON avatar_generations(club_id, player_id, skin_id, generation_version);
CREATE INDEX IF NOT EXISTS idx_avatar_generations_recovery
  ON avatar_generations(status, lease_expires_at, next_poll_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_avatar_generations_provider_request
  ON avatar_generations(provider, provider_request_id)
  WHERE provider_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS avatar_attempts (
  attempt_id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL REFERENCES avatar_generations(generation_id),
  attempt_no INTEGER NOT NULL CHECK (attempt_no > 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'submitted', 'completed', 'failed', 'released')),
  billing_status TEXT NOT NULL CHECK (billing_status IN ('reserved', 'released', 'charged', 'unknown')),
  reserved_gems INTEGER NOT NULL CHECK (reserved_gems >= 0),
  provider_gems_charged INTEGER,
  estimated_cost_micros INTEGER NOT NULL,
  actual_cost_micros INTEGER,
  provider_request_id TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  submitted_at INTEGER,
  completed_at INTEGER,
  UNIQUE (generation_id, attempt_no)
);

CREATE INDEX IF NOT EXISTS idx_avatar_attempts_generation
  ON avatar_attempts(generation_id, attempt_no);

CREATE TABLE IF NOT EXISTS avatar_budget_accounts (
  budget_id TEXT PRIMARY KEY,
  limit_gems INTEGER NOT NULL CHECK (limit_gems >= 0),
  reserved_gems INTEGER NOT NULL DEFAULT 0 CHECK (reserved_gems >= 0),
  spent_gems INTEGER NOT NULL DEFAULT 0 CHECK (spent_gems >= 0),
  released_gems INTEGER NOT NULL DEFAULT 0 CHECK (released_gems >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS avatar_rate_windows (
  bucket_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE TABLE IF NOT EXISTS avatar_usage_events (
  event_id TEXT PRIMARY KEY,
  generation_id TEXT,
  attempt_id TEXT,
  club_id TEXT,
  player_id TEXT,
  skin_id TEXT,
  event_type TEXT NOT NULL,
  provider TEXT,
  duration_ms INTEGER,
  gems_charged INTEGER,
  estimated_cost_micros INTEGER,
  actual_cost_micros INTEGER,
  error_code TEXT,
  metadata_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_avatar_usage_events_club_created
  ON avatar_usage_events(club_id, created_at);
CREATE INDEX IF NOT EXISTS idx_avatar_usage_events_generation
  ON avatar_usage_events(generation_id, created_at);
```

Il vincolo unico della generazione impedisce duplicati per versione. Gli attempt conservano la storia anche dopo un reset; nessuna cancellazione di attempt o usage events è necessaria per ritentare.

### 5.1 Selezione nel player

`player.avatarSkin` è opzionale. Assente, `null` o il legacy `'default'` equivalgono all'originale e vengono normalizzati come assenza del campo.

Forma persistita:

```json
{
  "skinId": "santa",
  "generationId": "2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
  "generationVersion": 1,
  "status": "pending",
  "selectedAt": "2026-12-07T10:00:00.000Z",
  "errorCode": null
}
```

- `status` è l'ultimo stato persisted restituito dal server: `pending`, `completed` o `failed`.
- `expired` e `version_changed` non vengono scritti qui: sono stati derivati.
- Non si persistono `imageUrl`, `statusUrl`, sorgente, prompt, provider, lease o dati di billing.
- Il Worker/D1 resta autoritativo; il campo player è selezione più cache riconciliabile.
- Dopo `200` o `202` il client salva l'oggetto e usa l'esistente `saveState()`/`/api/sync`.
- Dopo uno status valido il client aggiorna soltanto se `generationId` coincide ancora con la selezione corrente.
- "Originale" elimina `avatarSkin` localmente e sincronizza; non cancella D1/R2 e non chiama il provider.

Il sync whole-state resta invariato nel MVP. Non si aggiunge un secondo canale di scrittura concorrente per `avatarSkin`.

### 5.2 R2

Chiave immutabile dell'output candidato:

```text
avatars/{clubId}/{playerId}/{skinId}/v{generationVersion}/{generationId}/{attemptId}-{fencingToken}.{png|jpg}
```

La riga completed contiene l'unica chiave servibile. Il tentativo che perde il fencing non può cambiare quel riferimento. Eventuali oggetti orfani non vengono serviti e restano fuori dalla pulizia automatica MVP; il budget massimo ne limita la quantità.

Non esiste una variante R2 per contesto o viewport. Cache hit significa riga `completed`, versione corrente e `R2.head()` coerente; non una semplice HEAD su una chiave indovinata dal client.

---

## 6. Contratto HTTP pubblico

Tutte le rotte browser sono same-origin sotto `/api/avatar-skins`. Catalogo, apply e status usano esclusivamente JSON. Image usa binario solo in caso di successo e JSON per gli errori.

Regole comuni:

- `apiVersion: 1` in ogni risposta JSON di successo;
- body apply massimo 4 KiB;
- `playerId`, `skinId`, `generationId` hanno lunghezza e caratteri validati; ID ammessi `[A-Za-z0-9_-]` prima di qualsiasi costruzione di path;
- `Cache-Control: no-store` per catalog/apply/status ed errori;
- nessun dato provider interno nei DTO;
- il client ignora campi sconosciuti ma rifiuta campi obbligatori mancanti o incoerenti;
- `clubId`, se restituito per diagnostica, non è mai accettato come autorità dal client.

### 6.1 DTO condiviso

```json
{
  "generationId": "2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
  "playerId": "mvvl69yshvaz",
  "skinId": "santa",
  "generationVersion": 1,
  "status": "pending",
  "effectiveStatus": "pending",
  "statusUrl": "/api/avatar-skins/status?generationId=2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
  "imageUrl": null,
  "nextPollAt": "2026-12-07T10:00:30.000Z",
  "errorCode": null,
  "updatedAt": "2026-12-07T10:00:00.000Z"
}
```

`imageUrl` è l'output `full` ed è valorizzato soltanto quando lo stato persisted è `completed`. `completeImageUrl` punta all'output con sfondo e può essere `null` per generation legacy. Il rendering richiede comunque `effectiveStatus = 'completed'`. Gli URL pubblici sono relativi same-origin e non contengono `status_url` Mage.

`effectiveStatus` ammessi:

```text
scheduled | expired | unavailable | version_changed | ineligible |
pending | completed | failed
```

Per apply appena accettato, scheduled/unavailable sono già esclusi dai controlli preliminari.

### 6.2 `GET /api/avatar-skins/catalog`

Risposta `200`:

```json
{
  "apiVersion": 1,
  "serverTime": "2026-12-07T10:00:00.000Z",
  "clubId": "controvetro-dev",
  "skins": [
    {
      "skinId": "santa",
      "label": "Santa",
      "generationVersion": 1,
      "enabled": true,
      "startAt": null,
      "endAt": "2027-01-07T00:00:00.000Z",
      "availability": "active"
    }
  ],
  "players": [
    {
      "playerId": "mvvl69yshvaz",
      "eligible": true,
      "reasonCode": null
    }
  ],
  "generations": []
}
```

- `availability`: `disabled`, `scheduled`, `active` o `expired`, calcolato sul `serverTime`.
- `players` deriva dal `club_state` corrente con lookup del registry; nessuna entry significa non eligible.
- `generations` contiene i DTO delle generazioni del club per le versioni correnti del catalogo, al massimo una per combinazione player/skin/versione. Serve a riconciliare la cache `avatarSkin` senza N richieste dalle viste.
- Non contiene prompt, costi, budget residuo, provider request ID, path sorgente o URL R2.
- In caso di errore la UI considera il catalogo non disponibile, disabilita nuovi apply e usa il fallback originale; non deduce eligibility dai file statici.

### 6.3 `POST /api/avatar-skins/apply`

Request:

```json
{
  "playerId": "mvvl69yshvaz",
  "skinId": "santa",
  "expectedGenerationVersion": 1
}
```

`expectedGenerationVersion` è obbligatorio e deve essere il valore del catalogo usato per mostrare il pulsante. Se è cambiato, il server non avvia nulla e risponde `409 GENERATION_VERSION_CHANGED` con `details.currentGenerationVersion`.

Risposta `200` per completed/cache hit:

```json
{
  "apiVersion": 1,
  "generation": {
    "generationId": "2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
    "playerId": "mvvl69yshvaz",
    "skinId": "santa",
    "generationVersion": 1,
    "status": "completed",
    "effectiveStatus": "completed",
    "statusUrl": "/api/avatar-skins/status?generationId=2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
    "imageUrl": "/api/avatar-skins/image?generationId=2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
    "nextPollAt": null,
    "errorCode": null,
    "updatedAt": "2026-12-07T10:00:00.000Z"
  }
}
```

Risposta `202` per nuovo pending o join di pending esistente:

```json
{
  "apiVersion": 1,
  "generation": {
    "generationId": "2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
    "playerId": "mvvl69yshvaz",
    "skinId": "santa",
    "generationVersion": 1,
    "status": "pending",
    "effectiveStatus": "pending",
    "statusUrl": "/api/avatar-skins/status?generationId=2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
    "imageUrl": null,
    "nextPollAt": "2026-12-07T10:00:30.000Z",
    "errorCode": null,
    "updatedAt": "2026-12-07T10:00:00.000Z"
  }
}
```

Headers `202`: `Cache-Control: no-store` e `Retry-After: 2`. Un join non è un errore `409`, non incrementa `attempt_count`, non prenota Gems e non consuma finestre di submission.

Il `200` non contiene bytes immagine. Un adapter mock/test può completare subito e restituire `200`; Mage normalmente restituisce `202`.

### 6.4 `GET /api/avatar-skins/status?generationId=...`

Risposta `200`:

```json
{
  "apiVersion": 1,
  "serverTime": "2026-12-07T10:00:30.000Z",
  "currentGenerationVersion": 1,
  "generation": {
    "generationId": "2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
    "playerId": "mvvl69yshvaz",
    "skinId": "santa",
    "generationVersion": 1,
    "status": "pending",
    "effectiveStatus": "pending",
    "statusUrl": "/api/avatar-skins/status?generationId=2df8c4c1-3a0b-4fd4-b7ea-c6d7b33a467d",
    "imageUrl": null,
    "nextPollAt": "2026-12-07T10:01:00.000Z",
    "errorCode": null,
    "updatedAt": "2026-12-07T10:00:30.000Z"
  }
}
```

- Se il lease è libero/scaduto e `nextPollAt <= serverTime`, esegue al massimo una verifica lazy del provider prima di rispondere.
- Se il provider è ancora pending o il throttle è attivo, restituisce il DTO senza creare attempt.
- Se completed, materializza/valida R2 e ritorna `completed` solo dopo il commit D1.
- Un pending già accettato può essere recuperato anche quando il risultato pubblico derivato è `expired` o `version_changed`, per conservare l'asset; ciò non abilita apply né rendering della skin.
- Status non prenota budget e non consuma slot di nuova submission. Il throttle per-generazione limita le chiamate status Mage.

### 6.5 `GET /api/avatar-skins/image?generationId=...&variant=...`

Successo `200`:

- body stream dell'oggetto R2 indicato dalla generazione completed; `variant` ammette `full` (default, trasparente) oppure `complete` (con sfondo);
- `Content-Type: image/png` oppure `image/jpeg`, derivato alla validazione, non dal client;
- `Content-Length` uguale alla dimensione R2 verificata;
- `ETag` dallo SHA-256;
- `X-Content-Type-Options: nosniff`;
- `Cache-Control: public, max-age=31536000, immutable`, perché generation ID e chiave sono immutabili;
- nessun redirect verso Mage o URL esterno.

Prima di servire verifica club, generazione completed, skin attiva, versione corrente, registry ancora eligible e oggetto R2 presente. In caso contrario risponde JSON con il relativo codice e la UI ricade sull'originale. La scadenza non cancella l'oggetto, ma impedisce nuove risposte immagine fino a riattivazione.

### 6.6 Errori pubblici

Envelope uniforme:

```json
{
  "error": "Messaggio sicuro e comprensibile",
  "code": "SOURCE_NOT_REGISTERED",
  "retryable": false,
  "details": {}
}
```

`details` è opzionale e contiene soltanto dati allowlistati. Per `429 RATE_LIMITED`, `details.retryAfterSeconds` e header `Retry-After` sono obbligatori. Per `409 GENERATION_VERSION_CHANGED`, `details.currentGenerationVersion` è obbligatorio. Se esiste una generazione rilevante, può essere aggiunto il DTO `generation`.

| HTTP | Codici principali | Regola UI |
|---|---|---|
| 400 | `INVALID_JSON`, `INVALID_PAYLOAD`, `INVALID_PLAYER_ID`, `INVALID_SKIN_ID`, `INVALID_GENERATION_ID`, `GENERATION_VERSION_REQUIRED` | Non ritentare; ricaricare catalogo se utile |
| 401 | `ADMIN_REQUIRED` | Solo endpoint admin |
| 403 | `CONTEXT_FORBIDDEN` | Predisposto per auth futura |
| 404 | `PLAYER_NOT_FOUND`, `GENERATION_NOT_FOUND`, `IMAGE_NOT_FOUND` | Originale; riconciliare stato |
| 409 | `GENERATION_VERSION_CHANGED`, `GENERATION_FAILED`, `ATTEMPT_LIMIT_REACHED`, `GENERATION_NOT_RESETTABLE`, `LEASE_ACTIVE` | Nessun retry automatico |
| 410 | `SKIN_SCHEDULED`, `SKIN_EXPIRED`, `SKIN_DISABLED` | Originale e controllo disabilitato |
| 422 | `SOURCE_NOT_REGISTERED`, `SOURCE_MISSING`, `SOURCE_PLACEHOLDER`, `SOURCE_DISABLED`, `SOURCE_METADATA_INVALID`, `SOURCE_INTEGRITY_MISMATCH` | Spiegare eligibility e non ritentare |
| 429 | `RATE_LIMITED`, `BUDGET_EXHAUSTED` | Nessuna submission; rispettare retry-after solo per rate limit |
| 502 | `SOURCE_UNAVAILABLE`, `PROVIDER_UNAVAILABLE`, `PROVIDER_OUTPUT_INVALID`, `PROVIDER_OUTPUT_TOO_LARGE`, `OUTPUT_DOWNLOAD_FAILED`, `ASSET_UNAVAILABLE` | Originale; recovery/admin dove previsto |
| 503 | `SERVICE_NOT_CONFIGURED` | Feature non disponibile, fail closed |
| 504 | `SOURCE_TIMEOUT`, `PROVIDER_TIMEOUT` | Originale; nessun nuovo attempt automatico |
| 500 | `INTERNAL_ERROR` | Errore generico senza dettagli interni |

Un timeout di submission con esito incerto non deve provocare un secondo attempt: conserva/renderizza il pending e affida la riconciliazione alla stessa idempotency key. Un rifiuto provider definitivo può invece chiudere l'attempt come failed/released secondo il billing accertato.

---

## 7. Macchina a stati e persistenza della selezione

### 7.1 Stato persisted e stato derivato

Lo stato D1 resta soltanto `pending`, `completed`, `failed`. La derivazione usa catalogo, `serverTime`, registry e versione, senza UPDATE aggiuntivi:

| Priorità | Condizione | `effectiveStatus` | Immagine | Apply |
|---|---|---|---|---|
| 1 | Skin assente o disabilitata | `unavailable` | Originale | Rifiutato |
| 2 | `now < event_start_at` | `scheduled` | Originale | Rifiutato |
| 3 | `now >= event_end_at` | `expired` | Originale | Rifiutato |
| 4 | Versione selezionata diversa dal catalogo | `version_changed` | Originale | Consentito solo con nuova versione ed eligibility |
| 5 | Player/registry non eligible | `ineligible` | Originale | Rifiutato prima di budget/provider |
| 6 | D1 `pending` | `pending` | Originale | Join `202`, nessun nuovo slot |
| 7 | D1 `failed` | `failed` | Originale | Solo dopo reset admin |
| 8 | D1 `completed`, R2 valido | `completed` | Skin, tranne eccezioni vista | Cache hit `200` |
| 9 | Dati assenti/incoerenti | `unavailable` | Originale | Fail closed |

Per Santa ed Elfo, `event_end_at` è esattamente `2027-01-07T00:00:00Z`: alle `2027-01-06T23:59:59.999Z` la finestra è ancora valida; all'istante di fine è scaduta.

La riattivazione modifica soltanto finestra/enabled mantenendo invariata `generation_version`: i completed tornano cache hit senza addebiti. Cambiare prompt/modello richiede invece incremento di versione e nuovi attempt.

### 7.2 Intent crescente UI

Il frontend mantiene una `Map<playerId, integer>` in memoria:

1. ogni apply, reset a originale e cambio selezione incrementa il valore;
2. la richiesta cattura `intent`, `playerId` e `expectedGenerationVersion`;
3. una risposta `200/202` aggiorna `avatarSkin` soltanto se l'intent è ancora il massimo per quel player;
4. anche status/polling verifica intent e `generationId` prima di salvare o renderizzare;
5. una risposta stale non ripristina skin precedenti, errori o stati completed;
6. la generazione server eventualmente accettata non viene cancellata: resta idempotente e cached, protetta da attempt/budget.

Il contatore non prende il posto dell'idempotenza server e non pretende di ordinare dispositivi diversi.

### 7.3 Polling lazy

- All'apertura del profilo si ricarica il catalogo e si interroga una volta lo status della selezione pending.
- Finché il profilo resta aperto e il documento è visibile, intervalli UI: 2, 4, 8, 15, poi 30 secondi massimi.
- `nextPollAt` del server può posticipare la richiesta; il Worker applica un intervallo minimo provider iniziale di 30 secondi per generazione.
- Stop immediato a chiusura profilo, `document.hidden`, offline, cambio intent o stato non pending.
- Nessuna attività in background dopo la chiusura. Alla riapertura si riprende lazy.
- Ogni altra vista usa il resolver e il catalogo già caricato; non avvia polling per singola immagine.

---

## 8. Attempt, idempotenza, budget, billing e rate limit

### 8.1 Algoritmo apply ordinato

1. Validare payload e contesto club.
2. Verificare player in `club_state`.
3. Verificare skin enabled/finestra e `expectedGenerationVersion`.
4. Verificare registry e preflight sorgente reale.
5. Leggere/creare la generazione unica.
6. Se completed con R2 valido, rispondere `200` senza attempt/budget/rate slot.
7. Se pending con submission attiva o riferimenti provider, rispondere/join `202`; la recovery usa lo stesso attempt.
8. Se failed senza `retry_authorized`, rispondere `409 GENERATION_FAILED`.
9. Se serve un nuovo attempt, verificare `attempt_count < AVATAR_MAX_ATTEMPTS` e acquisire lease/fencing.
10. Prenotare atomicamente budget e attempt; poi acquisire atomicamente gli slot rate limit.
11. Ricontrollare nella scrittura condizionata versione corrente ed eligibility prima di qualsiasi chiamata provider.
12. Sottomettere con idempotency key stabile.
13. Persistire request ID/status URL prima del `202`; oppure finalizzare un completamento immediato valido e rispondere `200`.

Nessun provider reale viene chiamato prima dei passaggi 1-11.

### 8.2 Attempt e idempotenza

- Massimo iniziale `AVATAR_MAX_ATTEMPTS = 3` per generazione.
- `attempt_no` cresce e non viene riutilizzato.
- Provider idempotency key: `avatar-v1:{generationId}:{attemptNo}`.
- Retry HTTP del client sulla stessa combinazione trova la generazione esistente e non apre un nuovo attempt se uno è attivo.
- Recovery di una submission incerta ripete la stessa chiave, mai una nuova chiave casuale.
- Solo un reset admin su failed imposta `retry_authorized = 1`; il successivo apply autorizza un solo nuovo attempt e riporta il flag a zero atomicamente.
- Il reset non azzera attempt count, non bypassa massimo attempt, budget o rate limit e non vale su pending/completed.

### 8.3 Budget atomico

Una riga `avatar_budget_accounts` con `budget_id = 'global'` viene inizializzata a:

```text
limit_gems    = 1080
reserved_gems = 0
spent_gems    = 0
released_gems = 0
```

Ogni nuovo attempt riserva 27 Gems con un `INSERT ... SELECT` condizionato. La guardia economica è:

```sql
INSERT INTO avatar_attempts (
  attempt_id, generation_id, attempt_no, idempotency_key,
  status, billing_status, reserved_gems, estimated_cost_micros,
  created_at, updated_at
)
SELECT ?, ?, ?, ?, 'reserved', 'reserved', 27, 27000, ?, ?
WHERE EXISTS (
  SELECT 1 FROM avatar_budget_accounts
  WHERE budget_id = 'global'
    AND limit_gems - spent_gems - reserved_gems >= 27
)
AND EXISTS (
  SELECT 1 FROM avatar_generations g
  JOIN avatar_skins s ON s.skin_id = g.skin_id
  WHERE g.generation_id = ?
    AND g.generation_version = s.generation_version
)
AND EXISTS (
  SELECT 1 FROM avatar_source_assets
  WHERE club_id = ? AND player_id = ? AND eligibility_status = 'eligible'
);
```

Nella stessa `D1.batch()` il secondo statement riallinea i contatori al ledger attempt:

```sql
UPDATE avatar_budget_accounts
SET reserved_gems = (
      SELECT COALESCE(SUM(reserved_gems), 0) FROM avatar_attempts
      WHERE billing_status IN ('reserved', 'unknown')
    ),
    spent_gems = (
      SELECT COALESCE(SUM(provider_gems_charged), 0) FROM avatar_attempts
      WHERE billing_status = 'charged'
    ),
    released_gems = (
      SELECT COALESCE(SUM(reserved_gems), 0) FROM avatar_attempts
      WHERE billing_status = 'released'
    ),
    updated_at = ?
WHERE budget_id = 'global';
```

Questa sequenza evita il caso D1/SQLite in cui un UPDATE con zero righe non fa fallire automaticamente la batch: se la guardia non consente l'INSERT, non esiste alcun attempt da sottomettere e i contatori restano allineati al ledger. Dopo la batch il Worker ricarica l'attempt per ID; se assente, rilegge generazione/versione/budget e risponde `429 BUDGET_EXHAUSTED` oppure il conflitto emerso, senza chiamare il provider. Un'eccezione SQL fa rollback dell'intera batch.

La stessa funzione di ricalcolo deve essere inclusa in ogni batch di release/charge/unknown dopo la modifica dell'attempt. I contatori della riga budget sono quindi una proiezione verificabile del ledger, non una seconda verità modificata in punti diversi.

Regole di riconciliazione nella stessa batch del cambio stato:

- rifiuto certo prima dell'accettazione, senza addebito: attempt `released`, `reserved_gems -= 27`, `released_gems += 27`;
- successo con `billing.gems_charged`: attempt `completed/charged`, `reserved_gems -= 27`, `spent_gems += provider_gems_charged`;
- fallimento con addebito certo: attempt `failed/charged`, stessa riconciliazione del costo effettivo;
- esito billing incerto dopo accettazione: `billing_status = unknown`, reservation mantenuta; non si restituiscono Gems per ottimismo;
- rate limit negato dopo la reservation: rilascio atomico attempt/budget e nessuna chiamata provider;
- crash fra reservation e submission: recovery dello stesso attempt oppure rilascio solo se si dimostra che Mage non ha accettato la chiave.

Se il costo reale supera 27, la differenza viene registrata e può rendere il budget negativo disponibile per nuovi attempt: nessun nuovo attempt finché `limit - spent - reserved < 27`. Non si modifica retroattivamente il limite e non si abilita auto-top-up.

### 8.4 Rate limit

Fixed window in D1 con UPSERT condizionato e contatori atomici. Valori iniziali configurabili:

| Bucket | Limite nuovi attempt |
|---|---|
| `submit:player:{clubId}:{playerId}` | 3 per ora |
| `submit:club:{clubId}` | 20 per ora |
| `submit:ip:{saltedHash}` | 10 per ora |
| `submit:global` | 40 per 24 ore |

- Il nonce IP deriva da `CF-Connecting-IP` con SHA-256 e `AVATAR_RATE_LIMIT_SALT`; IP raw non viene persistito/loggato.
- Le finestre sono controllate solo per nuovi attempt. Completed cache hit, join pending, status e recovery dello stesso attempt non consumano slot.
- Il controllo rate limit avviene dopo eligibility e reservation ma prima del provider; un diniego rilascia la reservation.
- Il global budget resta il limite economico definitivo anche se il fixed window si rinnova.
- `next_poll_at` e lease limitano separatamente le chiamate status/output provider.

Il numero 40/24h non aumenta il budget: esaurite le 1080 Gems, ogni nuovo attempt resta negato.

### 8.5 Ambito globale e club separati

`global` significa una sola riga per database D1, non una per player o club. Se dev e production condividono lo stesso `PUSH_DB` remoto e abilitano entrambi il provider reale, condividono anche i 1080 Gems. I dati club (`source_assets`, generations, attempt tramite generation ed eventi) restano isolati per `club_id`; catalogo, schema e budget sono globali.

Il D1 locale usa una riga globale locale e il mock simula 27 Gems senza addebiti esterni. Non si introduce silenziosamente un budget per club: un eventuale isolamento dev/prod richiede una decisione esplicita su binding/database.

---

## 9. Provider adapter e output immagini

### 9.1 Contratto interno adapter

```js
submit({ sourceUrl, prompt, generationVersion, idempotencyKey, signal })
// -> { kind: 'accepted', providerRequestId, providerStatusUrl }
// -> { kind: 'completed', output, gemsCharged } solo mock/test o provider rapido

getStatus({ providerRequestId, providerStatusUrl, idempotencyKey, signal })
// -> { kind: 'pending' }
// -> { kind: 'succeeded', outputRef, gemsCharged }
// -> { kind: 'failed', providerErrorCode, gemsCharged, chargeCertain }

downloadOutput({ outputRef, signal })
// -> stream/bytes provider, mai esposti al browser
```

`providers/index.js` usa una dispatch table e rifiuta una configurazione sconosciuta. `providers/mage.js` è l'unico modulo che conosce payload e risposte Mage; le fixture dei suoi payload reali bloccano il mapping dei campi documentati (`request_id`, `status_url`, `billing.gems_charged`, riferimento output).

Configurazione Mage iniziale:

- `POST {MAGE_API_BASE_URL}/v1/mango/generate`;
- `MAGE_MODEL_ID = mango-v3-turbo`;
- `resolution = 1K`;
- header `Idempotency-Key` con la chiave attempt;
- sorgente pubblica costruita dal Worker;
- secret `MAGE_API_KEY` soltanto nel Worker;
- polling su `status_url` senza esporlo al client;
- nessun webhook richiesto;
- timeout e redirect/output host allowlistati.

Il mapping esatto dei campi request/response Mage resta incapsulato e coperto da fixture; non cambia il contratto Pages/frontend.

### 9.2 Mock locale/test

`AVATAR_PROVIDER = mock` è il default locale e nei test. Il mock implementa lo stesso adapter e scenari deterministici configurabili:

```text
success_after_poll | pending | failed | invalid_output |
oversized_output | timeout | submission_unknown
```

Produce PNG/JPEG di test validi senza scaricare asset esterni e simula 27 Gems nel ledger locale. I test sostituiscono la fetch Mage con stub e verificano che nessuna esecuzione ordinaria chiami la rete provider reale.

Per selezionare `mage` sono necessari sia `AVATAR_PROVIDER=mage` sia `AVATAR_ALLOW_REAL_PROVIDER=true`; in assenza di uno dei due il Worker fallisce `503` prima della submission. Questo doppio opt-in non sostituisce il gate operativo.

### 9.3 Validazione output

Limite massimo: `5 * 1024 * 1024` byte.

1. Se `Content-Length` è presente e supera 5 MiB, rifiutare prima della lettura.
2. Se assente o non affidabile, leggere con reader e limite 5 MiB + 1 byte; cancellare il body oltre soglia.
3. Il percorso MVP può usare un buffer limitato per calcolare hash e magic bytes e poi `R2.put()` con lunghezza nota. In alternativa è ammesso uno stream `FixedLengthStream` solo dopo validazione della lunghezza.
4. PNG: signature `89 50 4E 47 0D 0A 1A 0A`.
5. JPEG: prefix `FF D8 FF`.
6. MIME e estensione derivano dai magic bytes; il `Content-Type` provider è soltanto secondario.
7. Output oltre soglia, vuoto, HTML/JSON di errore, magic bytes sconosciuti o mismatch estensione/MIME producono `PROVIDER_OUTPUT_INVALID` o `PROVIDER_OUTPUT_TOO_LARGE`.
8. Il Worker normalizza WebP in PNG quando necessario e applica `fit: 'scale-down'` alla dimensione di pricing `768x960` prima della pubblicazione. Non fa upscale e non pubblica output più grandi.
9. Salvare SHA-256, byte size, MIME e chiave R2; marcare completed soltanto dopo upload e conditional UPDATE riusciti.

La retention Mage iniziale documentata è 30 giorni. Se lo status/output non è più disponibile e nessun worker ha mai salvato R2, il fallimento è `OUTPUT_RETENTION_EXPIRED`: non si simula un completed e l'output può essere definitivamente perso. Serve reset admin e un nuovo attempt, se budget/limiti lo consentono.

---

## 10. Lease, fencing e recovery lazy

Ogni operazione che sottomette, interroga o finalizza acquisisce un lease con UPDATE condizionato:

- lease libero oppure `lease_expires_at <= now`;
- stato coerente con l'operazione;
- `lease_owner` = ID invocazione;
- `lease_token` casuale;
- `fencing_token = fencing_token + 1`;
- durata iniziale `AVATAR_LEASE_MS = 60000`.

Ogni scrittura decisiva D1 usa `WHERE generation_id = ? AND lease_token = ? AND fencing_token = ?` e lo stato atteso. Zero righe significa worker stale: non aggiorna stato, budget o riferimento R2.

L'output viene scritto su chiave candidata contenente attempt/fencing. Il vincitore pubblica la chiave in `avatar_generations` con conditional UPDATE; il perdente non sovrascrive mai la chiave servibile. La lettura image usa soltanto la chiave pubblicata.

Recovery condivisa da status e admin:

1. rileggere generation/attempt;
2. acquisire lease scaduto e incrementare fencing;
3. se esiste request ID, fare una sola status call quando consentito;
4. se la submission è incerta e manca request ID, ripetere submit con la stessa idempotency key dello stesso attempt;
5. se succeeded, scaricare entro retention, validare, salvare R2 e finalizzare;
6. se pending, aggiornare `next_poll_at` e rilasciare lease;
7. se failed/billing noto, aggiornare attempt e ledger in modo idempotente;
8. rilasciare il lease solo se il token è ancora proprio.

Non esistono job schedulati. Se nessun client/admin invoca recovery, il lavoro resta pending e può superare la retention Mage.

### 10.1 Admin minimo

Le rotte Pages richiedono `X-Admin-Secret` tramite l'esistente helper admin e inoltrano al Worker senza esporre il secret alla PWA. Le operazioni sulle skin sono raggruppate sotto `/api/admin/skin/*`; i vecchi path restano alias compatibili.

`POST /api/admin/avatar-generations/{generationId}?action=recover`

```json
{ "generationId": "..." }
```

- Solo pending/lease scaduto o submission incerta.
- Esegue la stessa recovery lazy una volta.
- Non crea attempt, non consuma slot e non aggiunge budget per lo stesso attempt.
- `200` con generation completed/failed; `202` se ancora pending; `409 LEASE_ACTIVE` se occupata.

`POST /api/admin/avatar-generations/{generationId}?action=reset`

```json
{ "generationId": "..." }
```

- Solo failed senza lease attivo.
- Imposta `retry_authorized = 1`, incrementa fencing e conserva storia/errori tecnici.
- Non sottomette provider e non consuma budget.
- Il successivo apply ripete tutti i controlli e apre al massimo un attempt.
- `409 GENERATION_NOT_RESETTABLE` per pending/completed o attempt massimo già raggiunto.

Il body non è necessario tramite Pages: `generationId` è nel path. Il Worker riceve comunque internamente:

```json
{ "generationId": "..." }
```

Alias worker/locali:

- `POST /admin/skin/reset` e `POST /api/admin/skin/reset` eseguono lo stesso reset.
- `POST /admin/reset` e `POST /api/admin/avatar-skins/reset` restano compatibili direttamente sul Worker.

`POST /api/admin/skin/regenerate`

```json
{ "generationId": "..." }
```

- Richiede una generazione `completed` e rigenera soltanto quella generazione, senza modificare `generation_version` della skin globale.
- Riporta la generazione a `pending`, elimina gli attempt tecnici precedenti e rimuove il vecchio oggetto pubblicato da R2.
- Conserva gli eventi di usage per audit e incrementa il `fencing_token`.
- Non sottomette direttamente il provider: il successivo `POST /api/avatar-skins/apply` con lo stesso `playerId`, `skinId` e `expectedGenerationVersion` avvia il nuovo attempt.
- Consuma un nuovo attempt, budget e rate-limit al successivo apply.
- `409 GENERATION_NOT_REGENERATABLE` per generazioni pending o failed.

Esempio locale diretto al Worker:

```bash
curl -X POST http://127.0.0.1:8787/admin/skin/regenerate \
  -H 'Content-Type: application/json' \
  -H 'X-Avatar-Club-Id: controvetro-dev' \
  -H 'X-Avatar-Admin-Authenticated: 1' \
  -d '{"generationId":"..."}'
```

Esempio Pages:

```bash
curl -X POST http://127.0.0.1:8789/api/admin/skin/regenerate \
  -H "X-Admin-Secret: $PUSH_ADMIN_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"generationId":"..."}'
```

In produzione/Pages è disponibile anche l'alias con ID nel path:

```text
POST /api/admin/avatar-generations/{generationId}?action=regenerate
```

Il `generationId` si recupera dal catalogo (`GET /api/avatar-skins/catalog`) oppure dalla risposta di apply/status. Per un reset manuale usare `/api/admin/skin/reset` sulla generazione `failed`; per una generazione `completed` usare `/api/admin/skin/regenerate`.

Non esistono endpoint admin per modificare catalogo, budget, prompt, date o ownership.

---

## 11. Resolver frontend e comportamento delle viste

### 11.1 Un solo resolver

`playerImageMarkup` viene fatto convergere su `AvatarSkins.resolvePlayerImage(player, context)`, con una tabella di policy e nessuna logica sparsa nei renderer.

Output concettuale:

```js
{
  src,                 // generato oppure originale
  originalSrc,         // fallback originale del contesto
  placeholderSrc,
  fitClass,            // avatar-fit-contain oppure avatar-fit-cover
  objectPositionClass,
  usesGeneratedImage,
  effectiveStatus
}
```

Regole:

- `usesGeneratedImage` richiede sempre `effectiveStatus === 'completed'` e policy `allowSkin: true`.
- L'URL generato è same-origin e deriva dal solo `generationId` validato.
- `roster` e `best-mates` hanno `allowSkin: false`, anche con completed.
- Ogni nuovo contesto player usa la policy predefinita `allowSkin: true`; le uniche denylist entries sono Roster e Best Mates.
- Un contesto legacy non classificato non riceve una variante generata diversa: usa sempre lo stesso generation ID.
- Errore dell'immagine generata: fallback all'originale del contesto. Errore anche dell'originale: placeholder originale. Nessun loop di `onerror`.
- Registry/catalogo/status incerto: originale e apply disabilitato.
- Nessuna fetch API distinta per ogni card: il catalogo è condiviso e `<img>` scarica soltanto l'asset necessario.

### 11.2 Matrice obbligatoria

| Contesto attuale / funzione indicativa | Originale pre-skin/fallback | Skin completed | `object-fit` iniziale |
|---|---|---|---|
| Profilo `renderPlayerDetail` | `_complete.png` | `complete` con sfondo | `contain` |
| Fullscreen, classifica, match, team, tornei | `_full.png` | `full` trasparente | `contain`/`cover` |
| Fullscreen `openPlayerImageFullscreen` | `_full.png` | Sì | `contain` |
| Classifica `renderRanking` | `_full.png` | Sì | `contain` |
| Card match `teamPlayersMarkup` | `_closeup.png` | Sì | `cover` |
| Vincitori match `teamWinnerMarkup` | `_full.png` | Sì | `contain` |
| Dettaglio match `openMatchDetail` | `_closeup.png` | Sì | `cover` |
| Anteprima risultato/squadre `teamPreviewMarkup` | `_full.png` | Sì | `contain` |
| Anteprima matchup torneo | `_full.png` tramite lo stesso helper | Sì | `contain` |
| Card torneo/vincitori `renderTournamentCard` | `_full.png` | Sì | `contain` |
| Selezione partecipanti `renderPlayerSelection` | `_closeup.png` | Sì | `cover` |
| Qualsiasi altra vista player presente/futura | Variante originale già prevista | Sì, via policy predefinita | `contain`, salvo classe circolare |
| Roster `renderPlayers` | `_closeup.png` | Mai | CSS originale |
| Best Mates `renderBestMates` | `_closeup.png` | Mai | CSS originale |

Il dettaglio torneo oggi non disegna avatar nelle righe matchup: non si aggiungono nuovi componenti soltanto per la feature. Se in futuro userà il resolver, eredita la regola "skin consentita".

Le classi `.avatar-fit-contain` e `.avatar-fit-cover` impostano `width: 100%`, `height: 100%` e il rispettivo `object-fit`; `object-position` è dichiarato per contesto CSS. Non si creano immagini ritagliate. Il visual test deve verificare che le aree circolari non rendano illeggibile il soggetto; eventuali modifiche sono solo CSS.

### 11.3 UI profilo

Il selettore è vicino all'avatar/sotto l'ELO e comprende:

- opzione Originale;
- Santa ed Elfo dal catalogo, senza duplicare `generation_version` nel frontend;
- eligibility e reason code del player corrente;
- stati applying, pending, completed, failed, scheduled, expired, version_changed, unavailable;
- testo esplicito se manca un `_full.png` reale o è presente un placeholder;
- nessun pulsante apply attivo in assenza di catalogo/eligibility validi.

Comportamento:

1. click apply crea un nuovo intent e disabilita quel flusso fino a risposta;
2. prima della risposta non si modifica `avatarSkin`;
3. `200` salva completed e aggiorna tutte le viste tramite rerender;
4. `202` salva pending, mostra originale e avvia polling lazy;
5. errore apply non salva una nuova selezione;
6. status completed/failed aggiorna solo la stessa generazione selezionata;
7. Originale invalida gli intent e rimuove la selezione senza cancellare cache server;
8. expired/version_changed conservano l'oggetto ma mostrano originale e la relativa spiegazione.

`sw.js` non deve mettere in cache catalog/apply/status né errori image. L'eventuale HTTP cache immutable dell'image completed non richiede una strategia Service Worker dedicata. Aggiornare le versioni degli asset statici secondo le convenzioni esistenti, senza modificare il preview SVG.

---

## 12. Configurazione per ambienti

Variabili non sensibili Worker, con override Wrangler dev/prod:

```text
CLUB_STATE_ID=controvetro-dev | controvetro
AVATAR_PROVIDER=mock | mage
AVATAR_ALLOW_REAL_PROVIDER=false | true
AVATAR_SOURCE_BASE_URL=https://...
AVATAR_SOURCE_MAX_BYTES=10485760
AVATAR_OUTPUT_MAX_BYTES=5242880
AVATAR_MAX_ATTEMPTS=3
AVATAR_LEASE_MS=60000
AVATAR_PROVIDER_POLL_MIN_MS=30000
AVATAR_RATE_PLAYER_PER_HOUR=3
AVATAR_RATE_CLUB_PER_HOUR=20
AVATAR_RATE_IP_PER_HOUR=10
AVATAR_RATE_GLOBAL_PER_DAY=40
AVATAR_MOCK_SCENARIO=success_after_poll
MAGE_API_BASE_URL=https://endpoint-documentato
MAGE_MODEL_ID=mango-v3-turbo
MAGE_OUTPUT_HOSTS=host-allowlistati
```

Secret:

```text
MAGE_API_KEY
AVATAR_RATE_LIMIT_SALT
PUSH_ADMIN_SECRET
```

Binding:

- `PUSH_DB` al database dell'ambiente;
- R2 generated bucket per ambiente; se condiviso, il `clubId` nella chiave impedisce collisioni ma non separa quote/permessi;
- Service Binding `AVATAR_SKIN_SERVICE` da Pages al Worker;
- nessuna chiave Mage o admin in Pages/browser bundle.

`catalog-seed.json` contiene Santa/Elfo con versione iniziale `1`, end `2027-01-07T00:00:00Z`, label e prompt versionati. I prompt devono preservare identità, posa full-body, centratura e assenza di testo/personaggi aggiuntivi. Il cambio di prompt o modello richiede incremento di `generation_version`; la sola riattivazione della finestra non lo incrementa.

Prima del real-provider gate verificare manualmente che auto-top-up sia disattivato sull'account Mage. Il codice non deve modificare impostazioni di billing Mage.

---

## 13. Osservabilità minima ed error strategy

Usage events minimi:

```text
apply_requested | cache_hit | generation_joined | attempt_reserved |
rate_limited | budget_exhausted | provider_submitted | provider_pending |
output_downloaded | generation_completed | generation_failed |
source_rejected | recovery_started | lease_conflict | admin_reset
```

Ogni evento contiene ID tecnici, timestamp, generation/attempt quando disponibili, duration, Gems/costi ed error code. Non contiene IP raw, secret, Authorization, prompt completo, immagini, source URL completa con eventuali query, status URL Mage o output URL.

Error strategy:

- errori attesi tradotti in codici del contratto tramite lookup table;
- errori provider classificati in `definite_failure`, `ambiguous_submission`, `pending`, `invalid_output`;
- zero righe nelle conditional UPDATE non è un errore generico: è conflitto/lease/budget/versione da riconciliare;
- eccezioni inattese diventano `INTERNAL_ERROR` e log strutturato privo di dati sensibili;
- nessun fallback che trasformi un esito billing incerto in "gratuito";
- nessun successo UI senza D1 completed e chiave R2 pubblicata.

GA4 resta rinviata. Log strutturati e usage events sono obbligatori fin dal primo rilascio.

---

## 14. Action plan per executor

### Fase A - Contratti e scaffold condiviso

1. Creare la struttura Worker/Pages indicata e le fixture JSON di catalog/apply/status/image error.
2. Aggiungere `0003_avatar_skins.sql` completo e seed locale del budget globale con `INSERT ... ON CONFLICT DO NOTHING`.
3. Aggiungere catalog-seed Santa/Elfo e registry esplicito dei due club.
4. Pubblicare le fixture al frontend prima dei rispettivi controller, così i due lavori possono procedere in parallelo.
5. Configurare esclusivamente D1/R2 locali e provider mock.

### Track server S - può procedere in parallelo dopo Fase A

**S1. Eligibility**

1. Implementare build manifest, validazione path/hash/placeholder e seed locale.
2. Implementare query player + registry e DTO eligibility.
3. Implementare preflight live con limiti e integrity check.
4. Testare che ogni rifiuto avvenga prima dei mock di budget/rate/provider.

**S2. Catalog e apply**

1. Implementare catalogo globale, availability UTC e DTO condivisi.
2. Implementare apply `200/202`, expected version, completed cache, join pending.
3. Implementare unique generation e gestione della race INSERT -> SELECT.
4. Implementare attempt, idempotency key, massimo tentativi e reset authorization.

**S3. Costi e sicurezza**

1. Implementare reservation atomica budget + attempt in batch.
2. Implementare fixed window rate limit e rilascio reservation sul diniego.
3. Implementare ledger di release/charge/unknown e usage events.
4. Testare concorrenza e billing prima di collegare Mage reale.

**S4. Provider, R2 e recovery**

1. Implementare validazione output e chiavi candidate immutabili.
2. Implementare lease/fencing e conditional UPDATE.
3. Implementare adapter Mage reale e mock, dietro dispatch table e doppio opt-in.
4. Implementare status lazy, recovery admin e reset admin.
5. Implementare image binario con verifiche e header.
6. Verificare localmente timeout, submission incerta, output retention e R2 mancante.

### Track frontend F - può procedere in parallelo usando fixture/mock

**F1. Client e state machine**

1. Creare `avatar-skins.js` con client delle quattro API e validazione DTO.
2. Implementare state derivation con serverTime e tabella di priorità.
3. Implementare intent crescente e protezione da risposte stale.
4. Implementare normalizzazione/persistenza `avatarSkin` e riconciliazione catalogo/status.

**F2. Resolver globale**

1. Introdurre `AVATAR_CONTEXT_POLICIES` e migrare tutti i call site di `playerImageMarkup`.
2. Verificare esplicitamente le due eccezioni Roster/Best Mates.
3. Aggiungere fallback a due livelli e classi object-fit/position.
4. Garantire che pending/failed/expired/version_changed/unknown usino originale.
5. Non aggiungere fetch status nei singoli renderer.

**F3. Profilo e polling**

1. Aggiungere selettore e copy eligibility/errori tramite lookup.
2. Salvare solo dopo `200/202`, sincronizzando col flusso esistente.
3. Implementare polling progressivo con stop su hidden/close/offline/cambio intent.
4. Aggiungere Originale senza chiamate provider o cancellazioni R2.
5. Aggiornare soltanto markup/script/style necessari e cache version esistenti.

### Fase Z - Integrazione locale e verifica

1. Eseguire migrazione e seed soltanto sul D1 locale.
2. Avviare Pages + Service Binding + Worker locali con mock.
3. Verificare entrambi i club locali e assenza di cross-club cache/eligibility.
4. Eseguire tutti i test sotto e il visual test delle viste.
5. Verificare che il network browser non contenga secret, provider status URL o chiamate Mage.
6. Fermarsi prima di commit/deploy/migrazioni remote/real provider e richiedere il gate.

---

## 15. Test obbligatori e criteri di accettazione

### 15.1 Eligibility e registry

- Player presente ma assente dal registry: catalogo non eligible e apply `422`, provider mai chiamato.
- `_full.png` mancante, placeholder rinominato, hash placeholder, symlink, PNG invalido: non eligible.
- File sostituito dopo il seed: `SOURCE_INTEGRITY_MISMATCH`, nessuna reservation.
- Player registry presente ma assente in `club_state`: `PLAYER_NOT_FOUND`.
- Catalogo non raggiungibile: UI fail closed e originale.
- `controvetro-dev` non può usare registry/generation di `controvetro`.

### 15.2 API e state machine

- Cache completed: apply `200` JSON, image `200` binario, nessun nuovo attempt/addebito.
- Prima miss: apply `202`, `avatarSkin` pending salvato, originale ovunque.
- Second apply sullo stesso pending: join `202`, stesso generation ID, attempt invariati.
- Status completed aggiorna la selezione e abilita la skin solo nei contesti ammessi.
- Apply con versione stale: `409 GENERATION_VERSION_CHANGED` e nessun provider call.
- Failed senza reset: nessun retry; reset admin autorizza un solo attempt.
- Al boundary esatto `2027-01-07T00:00:00Z`: originali, apply `410`, R2/avatarSkin conservati.
- Riattivazione stessa versione: cache hit senza addebiti; versione incrementata: `version_changed` e originale fino al nuovo completed.

### 15.3 Concorrenza, budget e recovery

- N apply concorrenti sulla stessa chiave producono una sola nuova submission e un solo attempt attivo.
- Join e status ripetuti non modificano attempt count né finestre submission.
- Quaranta reservation nominali da 27 sono consentite; la successiva riceve `BUDGET_EXHAUSTED` prima del provider.
- Rate limit negato rilascia reservation e non chiama il provider.
- Addebito reale diverso da 27 viene registrato; billing incerto non rilascia Gems.
- Due worker con lease diversi non possono pubblicare entrambi la chiave completed; fencing stale perde.
- Recovery della stessa submission riusa idempotency key e non crea un secondo addebito.
- Nessun Cron/Queue è necessario; dopo chiusura UI la ripresa avviene allo status successivo.
- Output mai recuperato e scaduto presso Mage produce errore esplicito, non completed.

### 15.4 Immagini e frontend

- PNG e JPEG validi sono accettati; HTML/JSON, magic bytes errati, vuoto e oltre 5 MiB sono rifiutati.
- `Content-Length` assente o falso non consente di superare il limite in lettura.
- L'image response ha MIME/length corretti e nessun redirect provider.
- Per un completed si usa lo stesso `generationId`/URL in profilo, fullscreen, classifica, match, dettagli, anteprime, tornei e selezione partecipanti.
- Roster e Best Mates restano sugli originali anche dopo completed e dopo ogni rerender.
- Pending, failed, expired, version_changed, ineligible, unknown ed errore image mostrano originale.
- Non vengono richiesti o creati `_closeup`/`_complete` generati.
- Una risposta lenta di un intent precedente non sovrascrive una selezione più recente.
- Polling si ferma nei casi previsti e non continua a profilo chiuso.
- Nessun addebito/rete Mage nei test locali e nel percorso mock.

### 15.5 Acceptance finale locale

La feature è pronta a richiedere un gate dev soltanto quando:

- tutti i test precedenti passano;
- la migrazione locale è ripetibile e il seed non azzera il budget;
- il flusso mock funziona end-to-end con apply/status/image;
- tutte le viste della matrice sono state verificate visivamente su desktop e mobile;
- Roster e Best Mates non mostrano mai skin;
- un player senza sorgente reale ha richiesta disabilitata con spiegazione e rifiuto server indipendente dalla UI;
- budget, rate limit, idempotenza e fencing dimostrano assenza di duplicazione sotto test concorrenti;
- non sono stati eseguiti commit, deploy, migrazioni remote o chiamate reali non autorizzate.

---

## 16. Trade-off, rischi accettati e gate operativi

### Trade-off e rischi

- **Registry esplicito:** aggiungere/rinnovare un avatar richiede manifest + seed/deploy controllato. È il prezzo per non confondere un placeholder o un file statico con una sorgente eligible.
- **Doppio download sorgente:** il Worker valida il file e Mage lo scarica nuovamente. Aumenta latenza/rete, ma evita upload arbitrari e mantiene il confine di fiducia; CPU Free va misurata.
- **PUSH_DB condiviso:** catalogo/migrazioni/budget sono globali; dev e prod sullo stesso database possono condividere il budget reale. Mock predefinito e gate riducono il rischio, ma la separazione futura richiede binding/database distinti.
- **Whole-state sync:** due dispositivi possono ancora sovrascrivere la selezione tramite last-write-wins. Si accetta nel MVP senza riscrivere sync; D1 conserva la generazione e un nuovo apply può recuperarla come cache hit.
- **Trust club-wide:** chiunque abbia accesso al contesto può richiedere skin per un player. Rate limit, idempotenza e budget mitigano il costo, non sostituiscono la futura ownership.
- **Recovery lazy:** nessuna garanzia di download entro retention se non arrivano richieste/admin; perdita output accettata e visibile come errore.
- **Orfani R2:** fencing con chiavi candidate può lasciare oggetti non pubblicati. Sono bounded dagli attempt e non richiedono un cleaner nel MVP.
- **Qualità output:** JPEG/PNG e alpha/trasparenza dipendono da Mage. Senza conversioni/crop, il real smoke deve approvare estetica e object-fit.
- **Costo nominale:** 27 Gems circa 0,027 USD è il riferimento approvato, ma `billing.gems_charged` resta la fonte di riconciliazione. 1080 Gems garantiscono 40 attempt solo al costo nominale.
- **D1 Free:** SHA-256 sorgente, buffer output e polling devono essere misurati rispetto a 10 ms CPU/128 MB; nessun deploy reale è dato per scontato.

### Gate operativi obbligatori

**Gate 0 - documentazione:** completato con l'approvazione di questo piano.

**Gate 1 - implementazione locale:** autorizza soltanto file locali, test, migrazione D1 locale, R2 locale/emulato e provider mock. Non autorizza commit.

**Gate 2 - integrazione remota dev:** richiede approvazione esplicita separata per commit, migrazione `0003` su D1 remoto, seed registry/catalogo remoto, configurazione binding/secret e deploy dev. Anche il solo deploy remoto senza provider reale richiede questo gate.

**Gate 3 - real-provider smoke dev:** richiede approvazione esplicita, `AVATAR_PROVIDER=mage`, `AVATAR_ALLOW_REAL_PROVIDER=true`, auto-top-up verificato off, budget/ledger pronti e limite di spesa della smoke concordato. Misurare qualità, latenza, `billing.gems_charged`, CPU e download R2.

**Gate 4 - production:** richiede nuova approvazione dopo esiti dev; include migrazioni/deploy production, eventuale riuso del database condiviso e abilitazione reale. Nessuna riattivazione o incremento `generation_version` remoto è implicito.

Ogni gate può essere eseguito indipendentemente e nessun executor deve concatenarli automaticamente.
