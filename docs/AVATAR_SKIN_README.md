# Avatar Skin

## Ambienti e isolamento

L'ambiente dev deve usare esclusivamente queste risorse:

| Risorsa | Dev | Production |
| --- | --- | --- |
| Pages | `controvetro.dev.padelmate.it` | `controvetro.padelmate.it` |
| D1 | `controvetro-dev` | `controvetro-push` |
| R2 generazioni | `controvetro-avatar-dev` | `controvetro-avatar` |
| `CLUB_STATE_ID` | `controvetro-dev` | `controvetro` |
| Sorgenti Worker | R2 `controvetro-avatar-dev`, chiavi `assets/players/*_complete.webp` | R2 `controvetro-avatar`, chiavi `assets/players/*_complete.webp` |

Il Pages project usa il service binding `AVATAR_SKIN_SERVICE=avatar-skin`. Il Worker
dev usa `AVATAR_PROVIDER=cloudflare`, `AI` e `IMAGES`; production mantiene il
provider disabilitato finché non viene abilitato esplicitamente.

## Flusso di generazione e normalizzazione

Ogni generazione produce due varianti a partire da una sola chiamata AI:

1. Il provider (Flux/Cloudflare o Mage) genera l'immagine `complete`, con lo
   sfondo stagionale.
2. L'output viene validato e ridotto, se necessario, per rientrare nelle
   dimensioni configurate dal pricing del provider. Le dimensioni predefinite
   sono `768x960` e possono essere sovrascritte dalla tabella
   `avatar_provider_pricing`.
3. La variante `complete` normalizzata viene salvata in R2 con la chiave
   `complete_r2_key`.
4. Cloudflare Images applica la segmentazione `foreground`, rimuove il bordo
   trasparente residuo (`trim: border`) e ricolloca il soggetto su un canvas
   trasparente standard con `fit: contain` nelle stesse dimensioni del pricing.
5. La variante `full` trasparente viene salvata in R2 con la chiave `r2_key`.

La variante `complete` conserva quindi lo sfondo e il canvas normalizzato,
mentre `full` contiene il soggetto ritagliato e ricollocato su un canvas
uniforme. Questo garantisce dimensioni coerenti quando gli avatar sono mostrati
affiancati o nelle liste. La derivazione di `full` non effettua una seconda
generazione AI e non aggiunge costi o tentativi.

## Riallineamento retroattivo

Per correggere una generazione `completed` già esistente senza rigenerarla è
disponibile l'endpoint admin:

```http
POST /api/admin/skin/realign
Content-Type: application/json
Authorization: <autenticazione admin esistente>
```

Body:

```json
{"generationId":"<generationId>"}
```

L'operazione legge la variante `complete` già presente in R2, applica la stessa
pipeline `foreground -> trim border -> contain` del flusso normale e sovrascrive
solo la variante `full`. Non effettua una nuova chiamata AI, non modifica stato,
tentativi o budget, e registra l'operazione come usage amministrativo
`admin_realign`. L'endpoint richiede i normali permessi admin e deve essere
disponibile sia sul deploy Pages sia sul Worker.

## Smoke test dev

1. Verificare che il catalogo sia raggiungibile e appartenga al club dev:

   ```bash
   curl -sS https://controvetro.dev.padelmate.it/api/avatar-skins/catalog
   ```

   Il risultato atteso contiene `clubId: "controvetro-dev"`, skin attive e
   player con `eligible: true`.

2. Verificare la sorgente pubblica del player scelto. Sono necessari entrambi gli asset:

   ```bash
   curl -I https://controvetro.dev.padelmate.it/assets/players/<playerId>_full.webp
   curl -I https://controvetro.dev.padelmate.it/assets/players/<playerId>_complete.webp
   ```

   Entrambi devono rispondere `200` con `Content-Type: image/webp`. Il preflight del
   Worker usa direttamente l'oggetto `_complete.webp` dal binding R2 per evitare
   timeout o `522` nelle richieste Worker verso Pages; gli URL pubblici servono solo
   per il controllo dal browser.

3. Avviare una sola generazione reale controllata. La chiamata usa Workers AI
   e può consumare crediti:

   ```bash
   curl -i -X POST \
     https://controvetro.dev.padelmate.it/api/avatar-skins/apply \
     -H 'Content-Type: application/json' \
     --data '{"playerId":"<playerId>","skinId":"santa","expectedGenerationVersion":1}'
   ```

4. Se la risposta è `202`, interrogare il `statusUrl` restituito fino a
   `status: "completed"`.

5. Verificare entrambe le varianti:

   - `imageUrl` o `variant=full`: PNG con sfondo trasparente;
   - `completeImageUrl` o `variant=complete`: PNG con lo sfondo stagionale.

   La variante `full` viene ottenuta con Cloudflare Images usando la
   segmentazione `foreground`; non viene effettuata una seconda generazione AI.

6. Verificare il record D1 dev:

   ```sql
   SELECT club_id, player_id, skin_id, status,
          r2_key, complete_r2_key,
          output_mime, complete_output_mime
   FROM avatar_generations
   ORDER BY created_at DESC
   LIMIT 1;
   ```

   Le chiavi devono appartenere al bucket R2 dev e i MIME devono essere PNG.

7. Ricaricare la pagina dev e verificare che la skin resti associata al player.
   Controllare anche il rendering nei contesti profilo, fullscreen, classifica,
   partita e selezione giocatori.

## Stato corrente

Al 17 dicembre 2026 il percorso dev fino a Workers AI è operativo:

- il Worker usa direttamente `AVATAR_SOURCE_BUCKET` per leggere gli asset R2;
- `AVATAR_RATE_LIMIT_SALT` è configurato come secret sul Worker dev;
- Workers Logs è abilitato sul Worker dev con sampling al 100% e invocation logs;
- il vecchio errore Worker->Pages `522` non si verifica più nel preflight.

La prima generazione reale controllata (`mvvjcutrvaae`, skin `elf`) è stata
rifiutata da Workers AI con `PROVIDER_CONTENT_FILTERED` (errore Cloudflare 3030,
`Your output has been flagged`). La generazione è terminale `failed`, senza
output R2, e non va ritentata automaticamente. Non è ancora disponibile una
generazione end-to-end completata.

Il client aveva inizialmente mostrato questo errore come `INTERNAL_ERROR` perché
mancava la relativa mappatura in `avatar-skins.js`; la mappatura è stata aggiunta,
ma richiede un nuovo deploy Pages dev per essere visibile online.

## Troubleshooting

- `SOURCE_NOT_REGISTERED`: il player non è presente nel registry/manifest o non
  è eligible.
- `SOURCE_METADATA_INVALID` o `SOURCE_INTEGRITY_MISMATCH`: registry D1 e
  manifest non corrispondono all'asset pubblicato.
- `SOURCE_MISSING`: manca la chiave `assets/players/<playerId>_complete.webp`
  nel bucket R2 dell'ambiente.
- `SOURCE_UNAVAILABLE`: il Worker non riesce a scaricare la sorgente; verificare
  il binding `AVATAR_SOURCE_BUCKET`, la presenza della chiave `_complete.webp`, il
  deployment Worker e la risposta HTTP dell'asset pubblico. Il fallback HTTP usa
  `AVATAR_SOURCE_BASE_URL` e `AVATAR_SOURCE_ALLOWED_ORIGINS`; un `522` Worker->Pages
  non deve essere risolto ritentando, ma caricando la sorgente nel bucket R2.
- `SERVICE_NOT_CONFIGURED` durante `apply`: verificare anche il secret
  `AVATAR_RATE_LIMIT_SALT` (almeno 16 caratteri) nel Worker dev. Il catalogo può
  funzionare anche quando questo secret manca, perché viene controllato solo nel
  flusso di generazione.
- `SERVICE_NOT_CONFIGURED`: verificare i binding Pages/Worker, in particolare
  `PUSH_DB`, `AVATAR_SKIN_SERVICE`, `AI`, `IMAGES` e R2.
- Il messaggio di filtro contenuti del provider è un rifiuto definitivo e non
  deve essere ritentato automaticamente.

Per un test senza costi usare il provider mock in locale:

```bash
make start-all PROVIDER=mock
```

Per seguire le richieste live del Worker dev senza consumare crediti:

```bash
npx wrangler tail avatar-skin \
  --config workers/avatar-skin/wrangler.toml \
  --format json
```

La persistenza nella dashboard richiede il blocco `[observability]` nel
`wrangler.toml` e un nuovo deploy. `invocation_logs` va lasciato attivo; non
impostare `enabled = false` nella sezione `observability.logs`.
