# Avatar Skin: analisi e decisioni

## Stato

- Stato: decisioni approvate per la prima implementazione locale.
- Data revisione: 2026-12-07.
- Piano Cloudflare: Free.
- Ambito: skin Santa ed Elfo richieste esplicitamente dal profilo, con una sola immagine riusata in tutte le viste player tranne Roster e Best Mates.
- Vincolo operativo: adapter Mage implementato localmente, provider mock nei test e nessun commit, deploy, migrazione remota o addebito reale senza nuovo gate.

Il contratto implementation-ready, lo schema D1 completo e la matrice delle viste sono mantenuti in `docs/PIANO_AVATAR_SKIN.md`. Questo documento conserva le motivazioni e le decisioni senza duplicare tutti i dettagli esecutivi.

## Architettura e piano Free

Il flusso previsto è:

```text
Browser
  -> Pages Function /api/avatar-skins
      -> Service Binding
          -> Avatar Skin Worker
              -> D1 PUSH_DB
              -> R2
               -> adapter mock oppure Mage/Mango
```

La documentazione specifica di Pages Functions conferma che il Service Binding Pages-to-Worker è supportato anche nel progetto Pages sul piano Free. Il binding non passa da Internet e non introduce una richiesta a pagamento separata.

Il limite da rispettare è quello Workers Free, condiviso tra Pages Functions e Worker:

- 100.000 richieste al giorno per account;
- 10 ms di CPU per invocazione;
- 128 MB di memoria.

Le richieste agli asset statici non invocano Functions e restano gratuite. R2 e D1 hanno quote gratuite separate, sufficienti per il volume iniziale previsto, da verificare con i percorsi di preflight sorgente e download output.

La configurazione del binding avviene dal progetto Pages:

1. Workers & Pages -> progetto Pages -> Settings -> Bindings;
2. Add -> Service binding;
3. variable name `AVATAR_SKIN_SERVICE`;
4. Worker di destinazione;
5. redeploy del progetto, soltanto dopo il gate remoto.

Il binding è nella direzione Pages Function -> Worker. Non si aggiunge alcuna chiave al browser e non si usa `Origin` come autenticazione.

## Trust model del MVP

Per il primo rilascio i player sono amministrati nel contesto club e non viene introdotta ownership account/player. Il modello è quindi club-wide: la Pages Function accetta un `playerId` soltanto se presente nello stato del club risolto e il Worker verifica catalogo, versione ed eligibility. `clubId`, sorgente, prompt, provider e versione non sono parametri autorevoli del client.

La protezione economica non dipende dall'autenticazione:

- generazione unica per `(club_id, player_id, skin_id, generation_version)`;
- pending esistente restituito come join `202`, senza nuovo attempt;
- completed servito da R2 senza provider;
- budget globale iniziale di 1080 Gems, cioè 40 attempt nominali da 27 Gems;
- rate limit atomico sui soli nuovi attempt;
- retry dopo errore limitati e subordinati a reset admin;
- auto-top-up Mage disattivato;
- join e status non consumano submission slot né prenotano nuovo budget.

Quando verranno introdotti gli account, `resolveRequestContext()` aggiungerà JWT, membership e ownership senza cambiare il contratto della UI.

## Eligibility sorgente: decisione fail-closed

La presenza del player in `club_state` non dimostra che abbia un avatar utilizzabile. Alcuni player mostrano infatti il placeholder ombra e non devono poter avviare una generazione.

La sorgente ammessa è soltanto un `_full.webp` reale registrato server-side. Un registry esplicito per club alimenta `avatar_source_assets` tramite un manifest che verifica path canonico, WebP, dimensione, SHA-256 e hash dei placeholder PNG. Gli asset canonicali hanno dimensione massima `768x960` e lo script di resize non fa upscale. Il client non fornisce URL e il Worker non considera sufficiente la risolvibilità del file statico.

Il catalogo restituisce per ogni player `eligible` e `reasonCode`. Se manca il record, la UI assume non eligible, disabilita la richiesta e spiega che serve un full-body reale registrato. L'apply ripete comunque i controlli, inclusa l'integrità della sorgente live, prima di budget, rate limit e provider. File assente, placeholder, metadata ambigui o hash diverso producono sempre rifiuto fail-closed.

Questo comporta un aggiornamento controllato del registry quando cambiano player o asset, ma evita spese su sorgenti non valide e falsi positivi basati sul solo HTTP 200.

## Decisione provider: asincrona

L'invocazione predefinita al provider è asincrona, non una chiamata bloccante dal browser fino al completamento dell'immagine. Per il MVP il provider reale candidato è Mage con Mango V3 Turbo.

`MAGE_MODEL_ID` è una variabile non sensibile nel `wrangler.toml` del Worker avatar, con valore iniziale:

```toml
[vars]
MAGE_MODEL_ID = "mango-v3-turbo"
AVATAR_PROVIDER = "mock"
AVATAR_ALLOW_REAL_PROVIDER = "false"
```

La chiave `MAGE_API_KEY` resta un secret Wrangler. Il percorso reale richiede sia `AVATAR_PROVIDER=mage` sia `AVATAR_ALLOW_REAL_PROVIDER=true`, oltre al gate operativo. L'adapter Mage reale fa parte dell'implementazione locale, ma tutti i test ordinari usano mock/fetch stub senza addebiti.

### Flusso deciso

1. Il Worker verifica player, catalogo, expected version, date, registry e sorgente reale.
2. Se esiste completed valido, apply restituisce `200` JSON con `imageUrl`; non restituisce bytes nello stesso endpoint.
3. In caso di cache miss riserva budget/rate slot e crea un attempt idempotente.
4. Mage riceve la richiesta e il Worker salva `request_id`, `status_url` e riferimenti attempt.
5. Apply restituisce `202` JSON; una richiesta sullo stesso pending fa join con lo stesso generation ID senza nuovi slot.
6. La UI verifica lo stato all'apertura del profilo e con polling progressivo soltanto mentre il profilo è visibile.
7. Al completamento il Worker scarica e valida l'output, lo salva in R2, aggiorna D1 e pubblica il riferimento servibile.
8. `GET /api/avatar-skins/image` restituisce il binario PNG/JPEG separatamente; gli errori restano JSON.

La documentazione Mage consultata espone polling, `status_url` e `cancel_url`, ma non un webhook pubblico documentato. Per il MVP non esistono polling continui in background, Cron o Queue. Se la UI viene chiusa, la generazione Mage continua; alla visita successiva la recovery lazy verifica lo stato e materializza il risultato. Il `status_url` Mage non viene mai esposto al browser.

La UI salva `player.avatarSkin` sia dopo `200` sia dopo `202`. In pending continua però a mostrare l'originale; soltanto lo stato derivato `completed` abilita la skin. Gli stati derivati `expired` e `version_changed` non sovrascrivono lo stato D1 e mostrano anch'essi l'originale.

## Due varianti dalla stessa generazione

La generazione parte esclusivamente dal `_complete.webp` e produce una sola immagine AI per combinazione club/player/skin/versione, con il relativo sfondo stagionale. Prima della pubblicazione l'output viene limitato a `768x960` con `fit: scale-down`, senza upscale.

Il Worker conserva l'output AI come variante `complete` per il profilo e applica Cloudflare Images `segment: foreground` allo stesso output per derivare la variante `full` trasparente. Le due varianti condividono generation ID, attempt e costo: non viene effettuata una seconda chiamata AI. Non vengono generati `_closeup` o crop specifici per viewport.

Un resolver frontend centralizzato usa lo stesso generation ID in:

- profilo, tramite la variante `complete`;
- fullscreen e classifica, tramite la variante `full`;
- card match, vincitori e dettagli match, tramite la variante `full`;
- anteprime squadra e risultato, tramite la variante `full`;
- tornei e relative anteprime, tramite la variante `full`;
- selezione partecipanti, tramite la variante `full`;
- ogni altra vista player presente o futura, tramite la policy predefinita.

Le uniche eccezioni esplicite sono Roster e Best Mates, che restano sugli asset originali anche quando `avatarSkin` è completed. L'adattamento visivo avviene soltanto con classi CSS `object-fit` e `object-position`. Pending, failed, scadenza, cambio versione, eligibility incerta o errore immagine ricadono sull'originale del contesto.

## Scadenza e conservazione

Santa ed Elfo hanno `event_end_at = 2027-01-07T00:00:00Z`. A quell'istante:

- ogni vista torna all'originale;
- nuovi apply sono rifiutati server-side;
- gli oggetti R2 e la selezione `avatarSkin` restano conservati;
- nessun cleaner o migrazione di stato cancella la cache.

Una futura riattivazione con la stessa `generation_version` riusa i completed senza addebiti. Un cambio prompt/modello incrementa invece la versione e richiede nuovi attempt, mostrando `version_changed` finché il nuovo asset non è completed.

## Attesa, CPU e quote Cloudflare

Il tempo trascorso aspettando una risposta esterna non si converte proporzionalmente in CPU Cloudflare. Il limite Free di 10 ms riguarda il tempo CPU effettivamente usato dall'invocazione, non i secondi trascorsi mentre una connessione esterna è in attesa.

Questo non significa che l'attesa sia priva di effetti operativi:

- una chiamata sincrona terrebbe aperte Pages Function, Service Binding e connessione browser;
- timeout, disconnessioni del browser e provider lenti renderebbero il flusso fragile;
- ogni richiesta alla Pages Function e al Worker deve rispettare le quote giornaliere;
- verifiche troppo frequenti dello stato aggiungerebbero richieste Cloudflare e Mage;
- preflight sorgente, hash e download output consumano CPU/memoria;
- la generazione Mage resta soggetta al prezzo del modello/provider.

Il flusso asincrono riduce il tempo di connessione aperta e rende più prevedibili retry, idempotenza e costi. Le verifiche lazy rispettano un intervallo minimo persistito in D1, così richieste ravvicinate non interrogano continuamente Mage.

## Stima costi

Sul piano Free il costo Cloudflare atteso è zero finché restiamo nelle quote:

| Voce | Trattamento iniziale |
|---|---|
| Pages e asset statici | gratuiti |
| Pages Functions e Worker | quota condivisa di 100.000 richieste/giorno |
| Service Binding | nessun costo aggiuntivo |
| D1 | `PUSH_DB` iniziale, quota gratuita e storage ridotto |
| R2 | 10 GB, 1M Class A e 10M Class B/mese gratuiti |
| Secret e binding | nessun costo separato |
| Mage/Mango | Gems prepagate, auto-top-up off |

Il riferimento approvato per Mango V3 Turbo è 27 Gems per attempt, circa 0,027 USD ai parametri iniziali. Il budget globale iniziale di 1080 Gems equivale quindi a 40 attempt nominali e circa 1,08 USD. Il Worker registra comunque il valore reale `billing.gems_charged`; se diverso, riconcilia il ledger e blocca nuovi attempt quando il residuo è inferiore a 27 Gems.

Una cache hit R2, un join pending e uno status non aprono un nuovo attempt. Ogni nuovo attempt prenota 27 Gems in modo atomico prima del provider. Un rifiuto certo senza addebito rilascia la prenotazione; un billing incerto dopo accettazione non viene trattato come gratuito.

Il budget è globale per database, non per club. Se dev e production usano lo stesso `PUSH_DB` remoto con provider reale abilitato, condividono lo stesso limite. Il mock locale simula il ledger senza addebiti esterni.

## Recovery, lease e retention

La recovery è condivisa da status e admin recovery. Un lease condizionato impedisce elaborazioni concorrenti e un fencing token crescente impedisce a un worker stale di pubblicare il risultato. Le chiavi R2 candidate contengono attempt/fencing; soltanto la chiave pubblicata dalla generazione completed è servibile.

Non vengono introdotti Cron, Queue o Durable Objects. Se nessuno richiede status/recovery, un output può restare presso Mage oltre la retention documentata di 30 giorni e andare perduto. In quel caso il servizio fallisce esplicitamente: non simula completed e richiede reset/nuovo attempt secondo limiti e budget.

L'admin minimo comprende soltanto:

- recovery di un pending/submission incerta con la stessa idempotency key, senza nuovo attempt;
- reset di un failed che autorizza un solo successivo apply, senza chiamare provider o azzerare la storia.

Non viene creato un CMS per catalogo, prompt, date o budget.

## Decisioni operative

- mantenere il piano Cloudflare Free;
- usare Service Binding Pages-to-Worker;
- non introdurre KV, Durable Objects, Queue Cloudflare, Cron o Analytics Engine nel primo rilascio;
- usare D1 per registry, catalogo, generazioni, attempt, idempotenza, budget, rate limit ed eventi tecnici;
- iniziare con le tabelle `avatar_*` nello stesso `PUSH_DB`;
- separare `controvetro-dev` e `controvetro` tramite `club_id` nei dati club;
- considerare schema, catalogo, migrazioni e budget globali per il database condiviso, documentando l'accoppiamento dev/prod;
- usare R2 per immagini generate e cache, senza cancellazioni alla scadenza;
- mantenere `avatarSkin` nel `club_state` esistente senza riscrivere il sync whole-state;
- separare apply/status JSON e image binario;
- usare Mage/Mango asincrono come adapter reale candidato e mock come default locale/test;
- restituire `200` JSON per completed e `202` JSON per nuovo pending/join;
- salvare la selezione dopo entrambe le risposte valide, ma mostrare la skin soltanto a completed;
- applicare intent UI crescenti per ignorare risposte stale senza cancellare generazioni server;
- validare output PNG/JPEG tramite magic bytes e limite di 5 MiB, con R2 Content-Length oppure buffer limitato;
- non esporre secret, prompt completo, URL sorgente arbitrari o provider status URL al browser;
- misurare separatamente richieste, CPU, cache hit/miss, attempt, recovery e costo provider effettivo.

## Rischi e verifiche

Prima di qualsiasi rilascio remoto bisogna verificare:

- Service Binding funzionante dopo redeploy su ambiente Pages Free;
- CPU effettiva di Pages Function e Worker, inclusi hash sorgente e download/upload output;
- registry corretto per entrambi i club e assenza di falsi eligible con placeholder;
- timeout e comportamento se il browser si disconnette;
- polling Mage e idempotenza della recovery di submission incerte;
- conteggio reale delle verifiche lazy nelle richieste giornaliere;
- costo effettivo, latenza e qualità di Mango V3 Turbo;
- auto-top-up disattivato e budget globale condiviso correttamente;
- blocco delle richieste duplicate sulla stessa combinazione club/player/skin/versione;
- fencing sotto recovery concorrente e impossibilità di pubblicare una chiave R2 stale;
- comportamento al boundary UTC del 7 gennaio 2027 e riattivazione senza addebiti;
- uso dello stesso asset in tutte le viste, con Roster e Best Mates sempre originali;
- nessun commit, deploy, migrazione remota o real smoke senza il gate specifico.

Il whole-state sync conserva il rischio last-write-wins fra dispositivi. Non viene riscritto per questa feature: D1 resta autoritativo sulla generazione e un nuovo apply può recuperare la selezione come cache hit.

## Riferimenti tecnici

- [Cloudflare Pages Functions bindings](https://developers.cloudflare.com/pages/functions/bindings/)
- [Cloudflare Workers pricing e limiti](https://developers.cloudflare.com/workers/platform/pricing/)
- [Mage Mango API](https://docs.mage.space/api/models/mango)
- [Mage API requests](https://docs.mage.space/api/requests)
- [Mage API inputs](https://docs.mage.space/api/inputs)
- [Mage API authentication](https://docs.mage.space/api/authentication)
