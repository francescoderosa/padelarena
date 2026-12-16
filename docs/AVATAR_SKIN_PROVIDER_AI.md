# Avatar Skin — Provider AI, budget e caching

Documento di riferimento per la generazione delle skin avatar tramite provider
di immagini AI. Descrive l'architettura a provider, i flussi sincroni e
asincroni, il sistema di budget a crediti con limite giornaliero, la persistenza
su R2 e come testare tutto in locale.

> **Risposte rapide**
>
> - **Si può testare in locale?** Sì. La suite `npm run test:avatar-skins` copre
>   tutti i flussi con provider mock e un D1 SQLite locale, senza rete né costi.
>   Il worker si può avviare con `wrangler dev`; il provider Cloudflare usa
>   binding reali (Workers AI addebita l'uso anche in locale, Images ha un
>   simulatore offline).
> - **Le immagini restano sul bucket e non vengono rigenerate in produzione?**
>   Sì. Una generazione `completed` è servita da R2 in modo immutabile e non
>   richiama più il provider. Si rigenera solo cambiando
>   `(club, player, skin, generation_version)`, oppure dopo un reset admin di una
>   generazione `failed`.

---

## 1. Architettura a provider

Ogni provider implementa lo stesso contratto di base e calcola **in autonomia**
il proprio costo (Opzione A). Il core non conosce le formule: chiede solo
`reserveCredits()` e riceve l'esito (`accepted` per flussi asincroni,
`completed` per flussi sincroni).

```mermaid
classDiagram
    class AvatarProvider {
        +env
        +name
        +model
        +boolean isAsynchronous
        +reserveCredits()
        +submit(payload)
        +getStatus(payload)
        +downloadOutput(payload)
    }

    class MageProvider {
        +boolean isAsynchronous
        +reserveCredits()
        +submit()
        +getStatus()
        +downloadOutput()
        -pricing()
        -toCredits(gems)
    }

    class CloudflareProvider {
        +boolean isAsynchronous
        +reserveCredits()
        +submit()
        -pricing()
        -creditsFor(pricing)
        -resize(bytes)
    }

    AvatarProvider <|-- MageProvider
    AvatarProvider <|-- CloudflareProvider
```

- `src/providers/base.js` — classe `AvatarProvider` (contratto + helper comuni).
- `src/providers/mage.js` — `MageProvider` asincrono: submit → poll → download.
- `src/providers/cloudflare.js` — `CloudflareProvider` sincrono: un'unica
  chiamata restituisce l'immagine.
- `src/providers/mock.js` — provider finto per i test (factory, non eredita).

### Selezione del provider

`getProvider(env)` legge `AVATAR_PROVIDER`, valida la configurazione del
provider scelto e restituisce l'istanza. In produzione `mock` è vietato.

```mermaid
flowchart TD
    A["getProvider(env)"] --> B{"AVATAR_PROVIDER"}
    B -->|"mock"| C{"ENVIRONMENT = production?"}
    C -->|"sì"| X["SERVICE_NOT_CONFIGURED"]
    C -->|"no"| M["MockProvider"]
    B -->|"mage"| D{"live + API key + base https<br/>+ modello mango-v3-turbo<br/>+ output hosts"}
    D -->|"no"| X
    D -->|"sì"| MG["MageProvider"]
    B -->|"cloudflare"| E{"live + binding AI<br/>+ binding IMAGES"}
    E -->|"no"| X
    E -->|"sì"| CF["CloudflareProvider"]
    B -->|"altro"| X
```

---

## 2. Flussi di generazione

### 2.1 Provider sincrono (Cloudflare / FLUX.2 klein-4b)

Cloudflare restituisce l'immagine nella stessa chiamata. Il vincolo del modello
è che **tutte le immagini di input siano più piccole di 512×512**: la sorgente
viene quindi ridimensionata con il binding `IMAGES` prima dell'invio.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant W as Worker
    participant P as CloudflareProvider
    participant I as IMAGES
    participant AI as Workers AI
    participant R2 as R2

    C->>W: POST /apply
    W->>W: preflightSource + reserveAttempt(credits)
    W->>P: submit({ sourceUrl, prompt })
    P->>P: fetch sorgente
    P->>I: input(bytes).transform(511, scale-down)
    I-->>P: PNG ridotto (< 512×512)
    P->>AI: run(flux-2-klein-4b, multipart)
    AI-->>P: { image: base64 } (binding) / { result: { image } } (REST)
    P-->>W: { kind: "completed", output, gemsCharged }
    W->>I: output.transform(768, 960, scale-down)
    W->>R2: putCandidate(output)
    W-->>C: 200 completed
```

Il multipart inviato al binding ha questa forma (confermata dallo schema
ufficiale del modello):

```text
env.AI.run(model, {
  multipart: {
    body: new Response(formData).body,
    contentType: new Response(formData).headers.get("content-type")
  }
})
```

Campi del form: `prompt`, `width`, `height`, `input_image_0`.

Il binding Workers AI restituisce l'immagine in `response.image`; la forma
`response.result.image` appartiene al wrapper REST. Il codice accetta entrambe
le forme. Prima della pubblicazione, il Worker normalizza WebP in PNG e applica
`fit: 'scale-down'` alla dimensione di pricing `768x960`: l'output può essere
più piccolo, ma non viene mai ingrandito né pubblicato oltre il limite.

### 2.2 Provider asincrono (Mage)

Mage accetta la richiesta e va interrogato finché non produce l'output. Il
worker risponde `202 pending` e il client fa polling su `/status`.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant W as Worker
    participant P as MageProvider
    participant M as Mage API
    participant R2 as R2

    C->>W: POST /apply
    W->>W: reserveAttempt(credits)
    W->>P: submit({ sourceUrl, prompt, idempotencyKey })
    P->>M: POST /v1/mango/generate
    M-->>P: request_id + status_url + gems
    P-->>W: { kind: "accepted" }
    W-->>C: 202 pending

    loop polling
        C->>W: POST /status
        W->>P: getStatus({ providerRequestId, providerStatusUrl })
        P->>M: GET status_url
        M-->>P: pending / succeeded / failed
    end

    M-->>P: succeeded + output url
    W->>P: downloadOutput({ outputRef })
    P->>M: GET output
    M-->>P: image bytes
    W->>R2: putCandidate + publish
    W-->>C: completed
```

---

## 3. Apply: cache-hit o nuova generazione

`ensureGeneration` crea (o riusa) una riga unica per
`(club_id, player_id, skin_id, generation_version)`. Se è già `completed`, il
worker serve l'asset da R2 senza spendere crediti né chiamare il provider.

```mermaid
flowchart TD
    A["POST /apply"] --> B["valida player/skin + preflightSource"]
    B --> C["ensureGeneration (club, player, skin, version)"]
    C --> D{"status = completed?"}
    D -->|"sì"| E["requirePublishedHead"] --> F["200 completed<br/>cache_hit, 0 crediti"]
    D -->|"no"| G{"pending con attempt attivo?"}
    G -->|"sì"| H["202 pending (join)"]
    G -->|"no"| I{"failed senza retry_authorized?"}
    I -->|"sì"| J["409 GENERATION_FAILED"]
    I -->|"no"| K{"attempt_count ≥ maxAttempts?"}
    K -->|"sì"| L["409 ATTEMPT_LIMIT_REACHED"]
    K -->|"no"| M["acquireLease"]
    M --> N["credits = provider.reserveCredits()"]
    N --> O["reserveAttempt + rate limits"]
    O --> P{"provider sincrono?"}
    P -->|"Cloudflare"| Q["submit → completed → publish → 200"]
    P -->|"Mage"| R["submit → accepted → 202 pending"]
```

---

## 4. Budget: crediti, limite giornaliero e rollover UTC

L'unità di misura è il **credito**: 1 credito = `AVATAR_CREDIT_USD_MICROS`
microdollari di USD (default `1000` → $0.001). Il limite è **giornaliero su
giorno UTC** (mezzanotte UTC), lo stesso confine usato da Cloudflare per il
reset dei Neurons gratuiti.

`reserveAttempt` esegue in un unico batch D1: rollover del periodo, inserimento
della prenotazione (se c'è capienza), aggiornamento della generazione e
riconciliazione del ledger.

```mermaid
flowchart TD
    A["reserveAttempt(credits)"] --> B["rollover UTC<br/>period_start / period_end"]
    B --> C{"nuovo giorno UTC?"}
    C -->|"sì"| D["reset reserved/spent/released<br/>+ ricarica limit_gems"]
    C -->|"no"| E["mantieni i contatori"]
    D --> F{"limit_gems − spent − reserved ≥ credits?"}
    E --> F
    F -->|"no"| X["BUDGET_EXHAUSTED"]
    F -->|"sì"| G{"total cap<br/>lifetime_spent + reserved + credits ≤ lifetime_limit?"}
    G -->|"no"| X
    G -->|"sì"| H["INSERT attempt (reserved)<br/>+ update generation"]
    H --> I["reconcile:<br/>reserved/spent/released del giorno<br/>+ lifetime_spent"]
    I --> J["submit al provider"]
```

Lo storico non viene perso: il dettaglio per tentativo resta in
`avatar_attempts` e in `avatar_usage_events`; `lifetime_spent_gems` accumula il
totale speso su tutti i periodi.

---

## 5. Costi e conversione

I tassi sono modificabili a runtime nella tabella D1
`avatar_provider_pricing(provider, model, pricing_json, ...)`, senza redeploy.
I provider caricano il pricing alla prima richiesta e lo tengono in cache per
l'istanza.

### Mage

```text
credits = round(gems × usdPerGemMicros / creditUnitMicros)
```

Default `usdPerGemMicros = 1000`: 1 gem = 1 credito, quindi 27 gems = 27
crediti. La risposta di Mage resta la fonte autorevole del numero di gems.

### Cloudflare (FLUX.2 klein-4b)

```text
inputTiles  = ceil(inputW / 512) × ceil(inputH / 512)   // input ridotto → 1
outputTiles = ceil(width / 512)  × ceil(height / 512)
neurons     = inputTiles × 5.37 + outputTiles × 26.05
credits     = max(1, ceil(neurons × usdPerNeuronMicros / creditUnitMicros))
```

Con output 768×960 (4:5) → 4 tile di output → ~109.6 Neurons → 2 crediti.
Il piano Free Cloudflare offre 10.000 Neurons/giorno ≈ $0.11: il default
`AVATAR_BUDGET_DAILY_CREDITS = 110` modella proprio questa quota.

### Confronto indicativo

| Provider / modello | Costo per immagine | Crediti (~) |
| --- | --- | --- |
| Cloudflare FLUX.2 klein-4b (768×960) | ~$0.0012 | 2 |
| Mage Mango V3 Turbo | ~$0.027–0.042 | 27 |
| Cloudflare FLUX.2 klein-9b | ~$0.017 | 17 |
| Cloudflare FLUX.2 dev (25 step) | ~$0.046–0.067 | 46–67 |

---

## 6. Configurazione

Variabili principali (worker `workers/avatar-skin/wrangler.toml`):

| Variabile | Default | Significato |
| --- | --- | --- |
| `AVATAR_PROVIDER` | `mock` | `mock` \| `mage` \| `cloudflare` |
| `ALLOW_AVATAR_PROVIDER_LIVE` | `false` | abilita i provider reali |
| `AVATAR_BUDGET_DAILY_CREDITS` | `110` | limite crediti per giorno UTC |
| `AVATAR_BUDGET_TOTAL_CREDITS` | *(assente)* | cap totale lifetime (opzionale) |
| `AVATAR_CREDIT_USD_MICROS` | `1000` | microdollari per credito |
| `AVATAR_PROVIDER_SUBMIT_TIMEOUT_MS` | `30000` | timeout submit/poll/download |
| `CLOUDFLARE_MODEL_ID` | `@cf/black-forest-labs/flux-2-klein-4b` | modello Cloudflare |
| `MAGE_API_BASE_URL` / `MAGE_MODEL_ID` / `MAGE_OUTPUT_HOSTS` | — | config Mage |
| `AVATAR_MAX_ATTEMPTS` | `3` | tentativi massimi per generazione |

Binding richiesti: `AI` (Workers AI), `IMAGES` (resize), `PUSH_DB` (D1),
`AVATAR_GENERATED_BUCKET` (R2). Le migrazioni vivono nella root `migrations/`
(0001–0004); il worker punta lì con `migrations_dir` nel blocco D1.

Esempio di aggiornamento del tasso Mage:

```sql
UPDATE avatar_provider_pricing
SET pricing_json = '{"usdPerGemMicros":1560}',
    updated_at = strftime('%s','now') * 1000
WHERE provider = 'mage' AND model = 'mango-v3-turbo';
```

### Verificare il budget calcolato dall'app

Il budget applicativo è globale per il database e viene registrato in D1 nella
tabella `avatar_budget_accounts`. Il residuo giornaliero è calcolato come
`limit_gems - spent_gems - reserved_gems`; gli importi `reserved_gems` sono
ancora impegnati da tentativi non conclusi. Per leggere il valore sul database
locale:

```bash
npx wrangler d1 execute controvetro-push \
  --local \
  --config workers/avatar-skin/wrangler.toml \
  --command "SELECT limit_gems, spent_gems, reserved_gems, released_gems, lifetime_limit_gems, lifetime_spent_gems, period_start, period_end FROM avatar_budget_accounts WHERE budget_id = 'global'"
```

Per il database remoto usare lo stesso comando sostituendo `--local` con
`--remote`. Se `lifetime_limit_gems` è valorizzato, il cap lifetime va
verificato considerando anche gli importi ancora riservati negli
`avatar_attempts`. Questo è il credito interno dell'app, non il credito residuo
reale dell'account Cloudflare o Mage.

---

## 7. Persistenza e cache su R2

Le immagini generate vengono salvate in R2 con chiave:

```text
avatars/{club}/{player}/{skin}/v{version}/{generation_id}/{attempt_id}-{fencing}.{png|jpg}
```

Il record della generazione conserva `r2_key`, `output_sha256`,
`output_bytes` e `output_mime`; `requirePublishedHead` verifica che l'oggetto
esista e corrisponda ai metadati prima di servirlo.

`streamPublished` risponde con header immutabili:

```text
Cache-Control: public, max-age=31536000, immutable
ETag: "<sha256>"
X-Content-Type-Options: nosniff
```

### Elencare gli oggetti R2

La versione Wrangler in uso non espone un comando `r2 object list`. R2 espone
un'API compatibile con il protocollo S3: il comando seguente usa quindi il
client `aws s3` solo come client del protocollo, senza usare bucket o servizi
AWS. Le credenziali sono generate dal dashboard Cloudflare R2:

```bash
AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
aws s3 ls s3://controvetro-avatar/avatars/ \
  --recursive \
  --endpoint-url "https://${CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com" \
  --region auto
```

Per l'ambiente dev sostituire il bucket con `controvetro-avatar-dev`. Le
variabili `R2_ACCESS_KEY_ID` e `R2_SECRET_ACCESS_KEY` sono credenziali S3 di
R2; i nomi `AWS_ACCESS_KEY_ID` e `AWS_SECRET_ACCESS_KEY` nell'esempio sono
richiesti dal client `aws s3` e non indicano un account AWS. In locale, per un
elenco applicativo delle immagini pubblicate, si possono interrogare le chiavi
salvate in D1:

```bash
npx wrangler d1 execute controvetro-push \
  --local \
  --config workers/avatar-skin/wrangler.toml \
  --command "SELECT generation_id, r2_key, output_mime, output_bytes, completed_at FROM avatar_generations WHERE status = 'completed' AND r2_key IS NOT NULL ORDER BY completed_at DESC"
```

**Quindi:** per la stessa `(club, player, skin, generation_version)` l'immagine
non viene mai rigenerata: viene servita da R2. La generazione riparte solo se:

- cambia `generation_version` della skin (nuova riga, nuova chiave);
- è un player/skin diverso;
- una generazione `failed` viene resettata/ritentata dall'admin (fino a
  `maxAttempts`).

Attenzione: una generazione `completed` **non** può essere resettata. Se
l'oggetto R2 viene eliminato, `requirePublishedHead` fallisce con
`ASSET_UNAVAILABLE` e non c'è rigenerazione automatica.

### Rigenerare una skin o un singolo giocatore

**Bump della versione (consigliato, tutti i giocatori della skin).** Incrementa
`generation_version` della skin: si crea una nuova riga di generazione, quindi
nuova chiave R2 e nuova immagine per ogni giocatore che la richiede. La vecchia
immagine resta in R2 ma non viene più servita.

```sql
UPDATE avatar_skins
SET generation_version = generation_version + 1,
    updated_at = <now_ms>   -- es. unixepoch() * 1000
WHERE skin_id = 'santa';
```

Il client che invia ancora la versione precedente riceve
`GENERATION_VERSION_CHANGED` con `currentGenerationVersion` e deve rifare
`apply` con la nuova versione. Modificare solo il `prompt` **senza** bump non
rigenera nulla (cache-hit sulla generazione completata): per applicare un nuovo
prompt serve sempre il bump di versione.

**Un solo giocatore, stessa versione.** Non esiste un endpoint dedicato. Si
eliminano a mano i tentativi e poi la generazione, quindi si rifà `apply`:

```sql
DELETE FROM avatar_attempts
WHERE generation_id = '<generation_id>';

DELETE FROM avatar_generations
WHERE generation_id = '<generation_id>' AND club_id = '<club_id>';
```

Effetti collaterali: gli eventuali crediti riservati/addebitati per quei
tentativi vengono riconciliati (liberati), e il vecchio oggetto R2 resta orfano
(pulizia manuale). La FK `avatar_attempts.generation_id` non ha
`ON DELETE CASCADE`, per questo va cancellata prima la tabella dei tentativi.

**Generazione fallita.** Se lo stato è `failed` e `attempt_count < maxAttempts`
(3), usa il reset admin e poi rifai `apply`. L'endpoint vive sul worker, non sul
proxy Pages (che espone solo `catalog/apply/status/image`):

```bash
curl -X POST http://localhost:8787/admin/reset \
  -H "X-Avatar-Club-Id: controvetro-dev" \
  -H "X-Avatar-Admin-Authenticated: 1" \
  -H "Content-Type: application/json" \
  -d '{"generationId":"<generation_id>"}'
```

In produzione usa `X-Avatar-Club-Id: controvetro`. Una generazione `completed`
non è resettabile: per rigenerarla serve il bump di versione (o la cancellazione
manuale qui sopra).

---

## 8. Test in locale

### Test automatici (consigliato)

Usano provider mock e un D1 SQLite temporaneo: nessuna rete, nessun costo.

```bash
npm run test:avatar-skins
```

La suite applica le migrazioni `0002`, `0003`, `0004` e copre: cache-hit,
polling, refund, retry, lease/fencing, rate limit, budget giornaliero e cap
totale, provider Cloudflare (con AI/IMAGES finti).

### Avvio completo in locale (app + worker)

Il modo più semplice è `make start-all` dalla root:

```bash
make start-all                 # provider Cloudflare (richiede npx wrangler login)
make start-all PROVIDER=mock   # senza AI reale, nessun costo
make start-all PROVIDER=mage   # provider Mage (richiede MAGE_API_KEY)
```

Avvia in un solo comando:

- migrazioni e seed sul D1 locale condiviso (`.wrangler/state`) con il club di `.env`;
- server degli asset sorgente (solo `assets/`) su `127.0.0.1:8788`;
- worker `avatar-skin` su `8787` con il `CLUB_STATE_ID` di `.env`;
- app Pages su `8789` con il service binding verso il worker.

Apri `http://localhost:8789`, scegli un giocatore e applica una skin. `Ctrl-C`
ferma tutto.

#### Passi manuali (equivalente)

1. Migrazioni e seed sul D1 condiviso, registrando gli asset sotto il club locale
   (in `make start-all` viene passato automaticamente il valore di `.env`):

   ```bash
   CI=1 npx wrangler d1 migrations apply controvetro-push --local \
     --config workers/avatar-skin/wrangler.toml --persist-to .wrangler/state
   node scripts/avatar-skins/seed-local.mjs --execute-local \
     --persist-to .wrangler/state --club-id controvetro-local
   ```

2. Worker locale con il club di `.env` (nel repo attuale `controvetro-local`) e
   provider reale:

   ```bash
   npx wrangler dev --config workers/avatar-skin/wrangler.toml \
     --persist-to .wrangler/state \
     --var CLUB_STATE_ID:controvetro-local \
     --var SOURCE_CLUB_ALIAS:controvetro \
     --var AVATAR_PROVIDER:cloudflare \
     --var ALLOW_AVATAR_PROVIDER_LIVE:true
   ```

   `SOURCE_CLUB_ALIAS:controvetro` serve solo in locale: `source-registry.json` e
   `source-manifest.json` sono generati con le chiavi `controvetro`/`controvetro-dev`,
   quindi l'alias fa usare quei metadati mentre `club_state` e gli asset restano
   sotto `controvetro-local`. `make start-all` lo imposta automaticamente.

   Per il mock: `--var AVATAR_PROVIDER:mock --var ALLOW_AVATAR_PROVIDER_LIVE:false`.

3. App Pages con il service binding (il worker del passo 2 deve restare attivo):

   ```bash
   npx wrangler pages dev . --port 8789 \
     --service AVATAR_SKIN_SERVICE=avatar-skin \
     --persist-to .wrangler/state
   ```

4. Asset sorgente: `make start-all` usa una directory temporanea che espone solo
   `assets/`. In alternativa, dalla root:

   ```bash
   python3 -m http.server 8788 --bind 127.0.0.1
   ```

   (espone tutta la repo su localhost: usalo solo in locale).

Note:

- Il club locale è `controvetro-local` (da `.env`); le allowlist di app e worker
  includono `controvetro`, `controvetro-dev` e `controvetro-local`.
- `--club-id <club>` riscrive il `club_id` di `avatar_source_assets`; con
  `SOURCE_CLUB_ALIAS` i metadati del manifest restano quelli di `controvetro`.
  Servono entrambi: senza `--club-id` l'asset non è nel D1 locale, senza alias
  il manifest non ha la chiave `controvetro-local`.
- Con il D1 condiviso il worker legge `club_state` e gli asset dal D1 dell'app.
  Un giocatore non presente nel manifest resta `SOURCE_NOT_REGISTERED`.
- Con `AVATAR_PROVIDER=mock` la generazione è simulata e non consuma crediti; il
  flusso completo è coperto anche da `npm run test:avatar-skins`.
- Il binding `AI` è remoto anche in locale: `wrangler dev` richiede
  `npx wrangler login`. Un errore transitorio `remote proxy session` /
  `edge-preview` si risolve riprovando.
- Per il provider Cloudflare reale vedi la sezione successiva.

### Provider Cloudflare reale

```bash
wrangler login
npx wrangler dev --config workers/avatar-skin/wrangler.toml \
  --var AVATAR_PROVIDER:cloudflare \
  --var ALLOW_AVATAR_PROVIDER_LIVE:true
```

- **Workers AI** accede sempre all'account reale: anche in locale comporta
  consumo e addebito.
- **Images** in `wrangler dev` usa un simulatore offline a bassa fedeltà (il
  resize funziona); con `--remote` usa l'API reale ad alta fedeltà.
- Il provider rifetcha la sorgente per inviarla a Cloudflare, perché il payload
  degli attempt è JSON e non trasporta binari.

---

## 9. Caveat

- Cloudflare è sincrono: l'intera generazione avviene dentro una singola
  invocazione del Worker. FLUX.2 klein-4b è veloce e adatto; modelli più lenti
  (es. `flux-2-dev`) sono rischiosi lì dentro.
- Cloudflare non restituisce un costo autorevole per risposta: il ledger usa
  una **stima** calcolata dai tile/Neurons.
- Il resize a 511×511 è obbligatorio per rispettare il vincolo "< 512×512".
- Se `publishOutput` fallisce dopo un submit sincrono, l'attempt può restare
  `pending` senza `provider_request_id` e un recovery successivo può
  ri-sottomettere (doppio costo).
- Il tasso gems→crediti di Mage è configurabile: con valori diversi da 1:1
  verificare che il budget giornaliero resti coerente.
