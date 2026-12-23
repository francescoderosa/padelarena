# Avatar Skin — Recap debug (2026-12-08)

Branch: `feature/avatar-skins`
Obiettivo: far funzionare la generazione avatar con provider Cloudflare FLUX.2 in locale, con budget/crediti, rate limit, recovery e storage R2/D1.

Stato: **la generazione reale Cloudflare funziona** (JPEG valido pubblicato). Restano da chiudere alcune rifiniture e la gestione esplicita degli errori credito/key.

Stack locale: **fermato** (porte 8787/8788/8789 libere).

---

## 1. Cosa funziona oggi

- `npm run test:avatar-skins` verde (33/33).
- E2E mock completo: apply → 202 → status completed → immagine PNG.
- E2E Cloudflare reale: apply → 200 completed → immagine JPEG 813.414 byte servita con `Content-Type: image/jpeg`.
- Budget/crediti, rate limit, lease, recovery, pubblicazione R2 e `headPublished` con verifica `sha256`.
- Admin auth con shared secret `PUSH_ADMIN_SECRET` (se configurato), fallback header statico.
- `start-all.sh` avvia Pages + Worker + asset server con stato persistente esterno.

---

## 2. Problemi incontrati e soluzioni

### 2.1 `PROVIDER_OUTPUT_INVALID` con Cloudflare FLUX.2 (bloccante)
- Errore: apply falliva con 502 `PROVIDER_OUTPUT_INVALID`, DB `error_detail = "empty_image"`.
- Causa reale: il binding Workers AI restituisce l'immagine **top-level** `{ image: <base64> }`, non solo `{ result: { image: <base64> } }` (quest'ultima è la forma REST).
- Fix applicato: `const encoded = response?.result?.image ?? response?.image;` in `workers/avatar-skin/src/providers/cloudflare.js`.
- **Da fare**: rimuovere il `console.log('cloudflare-ai-response', ...)` temporaneo rimasto nel file.

### 2.2 Output non sempre PNG (WebP/JPEG)
- FLUX.2 può restituire JPEG; il binding può restituire WebP.
- Fix: `detectOutputMime` riconosce PNG/JPEG/WebP; `transcodeToPng` + `ensureStorableOutput` in `workers/avatar-skin/src/images.js` normalizzano WebP→PNG via binding `IMAGES`; `cloudflare.js` transcodifica WebP prima di rispondere; `recovery.js` applica `ensureStorableOutput` come rete di sicurezza anche per altri provider.
- Il DB CHECK su `output_mime` ammette solo `image/png` e `image/jpeg`: non salvare mai WebP.

### 2.3 `ProviderError` senza dettaglio
- `ProviderError` non aveva `detail`, quindi `error_detail` restava spesso null.
- Fix: `detail` nel costruttore; `recovery.js` lo persiste in `error_detail` (max 160 char), altrimenti usa `safeProviderCode`.
- I catch di validazione output salvano `detail: 'output_validation'`.

### 2.4 Fallimenti definitivi mascherati da `PROVIDER_UNAVAILABLE`
- `submitAttempt` lanciava sempre `PROVIDER_UNAVAILABLE` per errori definitivi, perdendo il codice vero (es. `PROVIDER_OUTPUT_INVALID`).
- Fix: `throw new AvatarError(safeProviderCode(error.code, 'PROVIDER_UNAVAILABLE'), { details: { generationId } })`.

### 2.5 Generazioni "failed" non ritentabili
- `failReservationGeneration` e `releaseReservedAttempt` non impostavano `retry_authorized`.
- Effetto: dopo budget/rate-limit la generazione restava failed senza possibilità di retry.
- Fix in `workers/avatar-skin/src/budget.js`:
  - `failReservationGeneration`: `retry_authorized = CASE WHEN ? IN ('BUDGET_EXHAUSTED','RATE_LIMITED') THEN 1 ELSE retry_authorized END`.
  - `releaseReservedAttempt`: `retry_authorized = 1`.

### 2.6 Reservations "leakate" su errore rate-limit
- Con `AVATAR_RATE_LIMIT_SALT` mancante, `ipBucket` lanciava `SERVICE_NOT_CONFIGURED` **dopo** `reserveAttempt`: generazione pending + reserved, nessuna rate window, `provider_request_id`/`next_poll_at` null; il successivo apply rispondeva 202 con path `generation_joined`.
- Fix:
  - `.env` non aveva il salt; `start-all.sh` ora default `AVATAR_RATE_LIMIT_SALT=local-dev-avatar-rate-limit-salt` e lo passa al worker.
  - `generations.js` avvolge `acquireRateLimits` in try/catch e chiama `releaseReservedAttempt(..., error.code || 'INTERNAL_ERROR')` per errori diversi da `RATE_LIMITED`.

### 2.7 `headPublished` senza verifica integrità
- Controllava solo size e content-type.
- Fix: richiede `head.customMetadata?.sha256 === generation.output_sha256`.
- **Da verificare**: i test che creano oggetti R2 senza `customMetadata` potrebbero rompersi; controllare `workers/avatar-skin/test/helpers/context.mjs` e i test service.

### 2.8 Admin auth con header statico
- Il worker si fidava di `X-Avatar-Admin-Authenticated: 1` (bypassabile se il worker fosse raggiungibile).
- Fix: se `env.PUSH_ADMIN_SECRET` è impostato, richiede `X-Avatar-Admin-Secret`; altrimenti fallback al vecchio header. `functions/api/_club.js` inoltra il secret; `start-all.sh` passa `--var PUSH_ADMIN_SECRET` se presente.
- **Da fare in produzione**: `wrangler secret put PUSH_ADMIN_SECRET --config workers/avatar-skin/wrangler.toml`, altrimenti resta il fallback.

### 2.9 Routing locale / Pages 503
- Richieste con path suffix (`/api/avatar-skins/...`) davano 404: risolto con `functions/api/avatar-skins/[[path]].js` catch-all che restituisce JSON.
- Un worker `avatar-skin` duplicato/stantio causava 503: risolto con `WORKER_NAME` univoco (`avatar-skin-local-$$`) + `pkill`.
- `wrangler pages dev .` che osserva `.wrangler/state` causava 503 intermittenti e uccideva apply in corso: usare `PERSIST_DIR` esterno (copia dello stato), non la directory di default.

### 2.10 Ipotesi credito esaurito / key non definita
- L'utente ha chiesto di considerare credito Cloudflare esaurito o key mancante.
- Evidenza: l'ultima generazione reale è **completata** e l'immagine è servita → key/auth e credito erano validi in quel momento. Il fallimento `empty_image` era la forma della risposta, non il credito.
- Comportamento attuale:
  - Errori applicativi del binding: `{ success: false, errors: [{ code, message }] }` → oggi mappati a `PROVIDER_UNAVAILABLE` senza dettaglio.
  - Eccezioni di auth/key: il `catch` le tratta come `ambiguous_submission` (conservativo, reservation tenuta).
- **Da fare**: arricchire `cloudflare.js` per estrarre `errors[0].code/message` in `detail` (es. `ai_error:3006:out of credits`), loggare l'eccezione di `AI.run` e aggiungere test per `success:false` e per la forma `{ image }` top-level.

### 2.11 Documentazione forma risposta
- `docs/AVATAR_SKIN_PROVIDER_AI.md` dice solo `{ result: { image: base64 } }`.
- **Da correggere**: binding Workers AI → `{ image }`; REST API → `{ result: { image } }`. Il codice accetta entrambe.

### 2.12 Coordinamento con worktree resize immagini
- Worktree `/Volumes/nomad/dev/padelmate-controvetro-resize` (`chore/resize-player-images`, da master `3b22a4c`), non committato: 51 varianti → WebP canonical ~3.05 MB + `_raw.webp` ~25.5 MB; `app.js` usa `.webp`; cache bump `?v=4.19` / `controvetro-v4.19`; placeholder PNG.
- Il merge WebP è stato completato: sorgenti canonicali `_full.webp`, `_closeup.webp` e `_complete.webp`; i placeholder restano PNG.

---

## 3. File modificati in questa sessione

- `workers/avatar-skin/src/providers/errors.js` — `detail`.
- `workers/avatar-skin/src/images.js` — WebP, `transcodeToPng`, `ensureStorableOutput`, `fitOutputWithin` con `scale-down`.
- `workers/avatar-skin/src/providers/cloudflare.js` — MIME detection/transcode, data URL, fallback `response.image`, dettagli errore.
- `workers/avatar-skin/src/recovery.js` — `error_detail`, codici errore, `ensureStorableOutput` e dimensionamento comune per provider.
- `workers/avatar-skin/src/budget.js` — `retry_authorized`.
- `workers/avatar-skin/src/r2.js` — check `sha256`.
- `workers/avatar-skin/src/index.js` — admin secret.
- `workers/avatar-skin/src/generations.js` — release reservation su errore rate-limit.
- `functions/api/_club.js` — forward admin secret.
- `functions/api/avatar-skins/[[path]].js` — catch-all locale.
- `scripts/start-all.sh` — salt default, `PUSH_ADMIN_SECRET`, `WORKER_NAME` univoco, `PERSIST_DIR`.
- `workers/avatar-skin/test/cloudflare.test.mjs` — test WebP/data URL, `output` calls.
- `docs/AVATAR_SKIN_PROVIDER_AI.md` — binding `{ image }`/REST `{ result: { image } }`, output `768x960` e `fit: scale-down`.

---

## 4. Evidenze E2E

### Mock
- State: `/var/folders/v9/7zy2rtmx74x9pn3y1_rknng40000gn/T/avatar-state-copy-1796744028`
- Generation: `14f2f0ad-0c17-4853-b191-a6d5ed171b96` — player `mvvjcutrf2ic`, skin `santa`
- Apply 202 con `nextPollAt` +30s, `provider_request_id` mock, rate windows create; dopo ~31s completed; image 200 `image/png` 68 byte.

### Cloudflare reale
- Generation fallita: `63c96749-c887-49d2-916d-3e15af099a88` — player `mvvjcutrtilb`, skin `santa` → 502 `PROVIDER_OUTPUT_INVALID`, `error_detail="empty_image"`.
- Generation riuscita: `dce8a61b-7c16-4b8a-8444-5768b2351991` — player `mvvl55fl2w0c`, skin `santa` → 200 completed; image 200 `image/jpeg` 813.414 byte (magic `ff d8 ff e0`).
- Stack usato: Pages 8789, Worker 8787, assets 8788; `PERSIST_DIR` = copia stato; log in `/tmp/avatar-e2e-cf-1796744141`; PID `/tmp/avatar-e2e-pid` (ora fermo).

---

## 5. Stato dev aggiornato (17 dicembre 2026)

- Il preflight delle sorgenti dev legge `assets/players/*_complete.webp` dal
  binding R2 `controvetro-avatar-dev`; il fetch Worker->Pages non è più usato
  per la generazione e il precedente errore HTTP 522 è stato aggirato.
- Il Worker dev ha il secret `AVATAR_RATE_LIMIT_SALT`; senza questo secret il
  catalogo funzionava, ma `apply` falliva con `SERVICE_NOT_CONFIGURED`.
- La prima chiamata reale con `mvvjcutrvaae` e skin `elf` ha raggiunto Workers
  AI, che ha risposto con il filtro di sicurezza Cloudflare 3030 (`output has
  been flagged`). Il record D1 è terminale `failed` con
  `PROVIDER_CONTENT_FILTERED`; nessun output è stato pubblicato su R2.
- In locale il test usuale usa `PROVIDER=mock`, che non chiama Workers AI e non
  può riprodurre questo filtro. Il client ora mappa `PROVIDER_CONTENT_FILTERED`
  a un messaggio esplicito invece del generico `INTERNAL_ERROR`; serve un nuovo
  deploy Pages dev per pubblicare questa modifica.
- Test verificati dopo le modifiche: `38/38` test avatar verdi e `git diff --check`
  pulito.

## 6. Prossimi passi (in ordine)

1. Rivedere `headPublished` strict `sha256` contro i test (mock R2 con/senza `customMetadata`).
2. Eseguire un nuovo E2E mock + reale pulito.
4. Decidere deploy admin secret: `wrangler secret put PUSH_ADMIN_SECRET --config workers/avatar-skin/wrangler.toml` e documentarlo.
5. Pulire file temporanei: `/tmp/avatar-e2e-pid`, `/tmp/avatar-e2e-log`, `/tmp/avatar-state-copy`, `/tmp/avatar-e2e-cf-*`, `/tmp/avatar-assets.*` (lo stato copiato può essere conservato per riprendere i test).

---

## 7. Comandi utili per riprendere

```bash
# test worker
npm run test:avatar-skins

# stack locale con Cloudflare reale
make start-all PROVIDER=cloudflare

# stack locale mock
make start-all PROVIDER=mock

# stop
kill "$(cat /tmp/avatar-e2e-pid)"   # se avviato con PID tracciato
# oppure Ctrl-C sul terminale di start-all
```

Note:
- `.env` deve contenere `PUSH_ADMIN_SECRET` solo se si vuole il secret admin; altrimenti fallback.
- `AVATAR_RATE_LIMIT_SALT` ha default in `start-all.sh`; in produzione va impostato.
- Non usare `.wrangler/state` come `PERSIST_DIR` durante i test E2E: copiarlo in una directory temporanea.
