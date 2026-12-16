# Piano Analytics GA4

- **Data:** 2026-11-18
- **Stato:** proposta da rivalutare; non ancora implementata
- **Ambito:** PWA vanilla JavaScript di PadelMate Controvetro

## 1. Obiettivo

Ottenere una misurazione minima e affidabile dell'utilizzo delle funzionalità, utile a guidare le decisioni di prodotto, senza confondere product analytics, dati sportivi, metriche server e diagnostica tecnica.

Il piano non richiede React, Firebase, un router, URL reali per le tab o un backend analytics dedicato.

## 2. Contesto verificato

- Frontend statico in vanilla JavaScript (`index.html`, `app.js`), senza framework, build o router.
- Quattro tab mostrate/nascoste via CSS: Classifica, Battaglie, Serate e Roster. Cambi di tab non modificano URL, hash o History API.
- Stato sportivo in `localStorage`; modifiche possibili anche offline.
- Sincronizzazione cloud tramite Cloudflare Pages Function `GET/PUT /api/sync` e D1, con salvataggio dell'intero documento JSON.
- Auto-push con debounce, auto-pull periodico e push/pull manuale.
- Nessun login o account: i giocatori sportivi non sono utenti applicativi.
- `installId` anonimo per Web Push, non adatto come `user_id` GA.
- Nessuna analytics, CMP o gestione del consenso analytics esistente.
- Logging attuale limitato a console/toast e log Cloudflare; nessun error monitoring centralizzato.

## 3. Decisioni architetturali proposte

### Scelta dello strumento

Usare **GA4 tramite `gtag.js` diretto**, senza Google Tag Manager nel primo rilascio.

GA4 è adatto a misurare utilizzo aggregato, eventi personalizzati e navigazione virtuale. Non deve diventare:

- fonte ufficiale per partite, tornei, ELO o dati sportivi;
- prova della persistenza cloud;
- sistema di uptime/alerting;
- repository di crash, stack trace o payload.

### Integrazione applicativa

Introdurre un piccolo wrapper `trackEvent` tra dominio applicativo e GA4:

```text
Azione utente
  → operazione effettivamente completata
  → wrapper analytics con eventi/parametri consentiti
  → controllo ambiente e consenso
  → gtag.js
  → GA4
```

Il wrapper dovrà:

- accettare soltanto eventi e parametri presenti in un registry/allowlist;
- essere best effort e non bloccante: un problema analytics non deve ostacolare alcuna operazione applicativa;
- scartare eventi se consenso mancante/revocado o configurazione non valida;
- evitare fallback accidentalmente indirizzati alla proprietà di produzione;
- non persistire una coda di eventi pre-consenso o offline nel MVP.

### Ambienti

- Separare sviluppo/collaudo e produzione tramite configurazione basata su `APP_ENV`.
- Utilizzare una proprietà/stream GA4 dedicata al collaudo oppure disabilitare analytics fuori produzione.
- Non inviare traffico dev alla proprietà di produzione.
- Consultare report e key events soltanto sulla proprietà di produzione.

## 4. Navigazione virtuale

GA4 non può rilevare automaticamente le tab come normali navigazioni. Inviare `page_view` virtuali manuali e disattivare il page view automatico per evitare duplicati.

| Tab | `view` | Titolo virtuale |
|---|---|---|
| Classifica | `ranking` | Classifica |
| Battaglie | `matches` | Battaglie |
| Serate | `tournaments` | Serate |
| Roster | `players` | Roster |

Regole:

- un solo `page_view` all'apertura, dopo l'eventuale consenso;
- un `page_view` per ogni cambio effettivo di tab;
- nessun evento riaprendo la tab già attiva, su sync o ritorno in foreground;
- utilizzare `page_title` e una `page_location` virtuale controllata, senza modificare URL reale, hash o History API;
- dopo un consenso concesso ad app già aperta, inviare un solo page view per la tab corrente e nessun backfill.

## 5. Measurement plan MVP

Nove eventi core, con soli parametri allowlist.

| Evento | Trigger | Parametri ammessi | Note |
|---|---|---|---|
| `page_view` | Apertura o cambio tab effettivo | `view`, `page_title`, `page_location` virtuale | Manuale, senza duplicati |
| `match_saved` | Creazione o aggiornamento esplicito salvato localmente | `operation=create\|update` | Non dimostra successo cloud |
| `match_completed` | Prima transizione da non completata a completata | Nessuno | **Key event** |
| `match_deleted` | Eliminazione confermata e completata | Nessuno | Non sostituisce audit log |
| `tournament_created` | Nuova serata effettivamente creata | Nessuno | **Key event** |
| `tournament_deleted` | Eliminazione confermata e completata | Nessuno | Non sostituisce audit log |
| `player_saved` | Aggiunta o modifica giocatore completata | `operation=create\|update` | Nessun dato del giocatore |
| `player_deleted` | Eliminazione confermata e completata | Nessuno | Non sostituisce audit log |
| `manual_sync` | Push/pull esplicitamente richiesto e concluso | `direction=push\|pull`, `result=success\|failure` | Solo interazione manuale |

I parametri personalizzati necessari andranno registrati anche nelle definizioni custom di GA4 per poter essere consultati nei report.

### Key events

Impostare come key events:

- `match_completed`;
- `tournament_created`.

Conteggio **per evento**, non per sessione: più partite/tornei possono essere completati/creati nella stessa sessione. Restano indicatori di prodotto, non totali sportivi ufficiali.

### Eventi successivi/opzionali

Aggiungere solo se utili a decisioni concrete:

- `tournament_completed`: distingue serate create da serate portate a termine; candidato come prima estensione;
- `pwa_installed`: evento browser `appinstalled`, con copertura non uniforme;
- `push_subscription_updated`: dopo attivazione/disattivazione effettiva, con `status=enabled|disabled`;
- eventuali visualizzazioni di dettaglio o altri passaggi del funnel, solo dopo aver verificato l'utilità dei dati iniziali.

## 6. Regole anti-duplicazione e casi particolari

- Emettere `match_completed` soltanto sulla transizione `non completata → completata` con risultato valido.
- Non riemetterlo all'apertura o al salvataggio di una partita già completata.
- Se il prodotto consentirà la riapertura, la prima finalizzazione resta il default proposto per il key event.
- Non associare ogni chiamata tecnica a `saveMatch` a una creazione esplicita.
- Una partita `ongoing` creata tecnicamente all'apertura di un matchup non deve produrre `match_saved(operation=create)` né `match_completed` se l'utente annulla.
- Non dedurre il numero di matchup annullati confrontando creazioni e completamenti.
- Non emettere eventi da rerender o successivi aggiornamenti di sincronizzazione.
- In caso di persistenza locale fallita, nessun evento di successo.
- In caso di sync manuale fallita, emettere soltanto `manual_sync(result=failure)` con parametri sanitizzati.

## 7. Cosa non tracciare

Escludere esplicitamente:

- auto-pull, auto-push e polling periodico;
- click indiscriminati, keystroke, selezioni intermedie e generiche aperture modali;
- nomi, avatar, ID o associazioni di giocatori, coppie, partite e tornei;
- punteggi, ELO e statistiche riferibili a singole persone;
- `installId` come `user_id`;
- admin secret, endpoint/token Web Push e contenuti delle notifiche;
- payload JSON di sync e contenuto del `localStorage`;
- URL con query/fragment non verificati;
- stack trace, messaggi di errore grezzi e response body.

Con dispositivi condivisi, assenza di account, consenso negato, ad-blocker e uso offline, GA4 misura una parte del comportamento osservabile. I suoi “utenti” rappresentano approssimativamente browser/dispositivi, non persone certe.

## 8. Privacy e consenso

Strategia iniziale prudente proposta: **Consent Mode basic**, con analytics negato e nessun caricamento di `gtag.js` o richiesta GA prima dell'opt-in.

Prima della produzione:

- predisporre CMP/banner e informativa privacy, inclusa revoca;
- non riutilizzare il consenso alle notifiche come consenso analytics;
- non accodare eventi precedenti al consenso;
- bloccare gli invii successivi alla revoca;
- disattivare Google Signals, personalizzazione pubblicitaria e usi ads non necessari;
- impostare retention minima disponibile e accessi limitati;
- verificare fornitore, condivisione dati e trasferimenti internazionali con il referente competente per il contesto italiano/europeo.

GA4 non va descritto come tracciamento completamente anonimo. Questo piano non costituisce un parere legale.

## 9. Separazione tra analytics, metriche server e diagnostica

| Esigenza | Strumento/fonte |
|---|---|
| Uso aggregato delle funzionalità e navigazione | GA4 |
| Dati sportivi effettivamente persistiti | D1/backend |
| Stato sportivo sul dispositivo | `localStorage` |
| Status, latenza ed errori delle Functions/API | Cloudflare Pages/D1 |
| Eccezioni JavaScript, rejection e stack trace | Sentry, in fase separata |

Cloudflare dovrebbe coprire, secondo le metriche disponibili:

- invocazioni GET/PUT di `/api/sync`;
- percentuali `2xx`, `4xx`, `5xx`;
- latenza e fallimenti delle Functions;
- errori D1;
- log strutturati e sanitizzati, senza payload sportivi o segreti.

Per un eventuale Sentry successivo:

- `sendDefaultPii: false`;
- niente Session Replay iniziale;
- scrub di URL, breadcrumb e payload;
- autonoma valutazione privacy: il consenso analytics non copre automaticamente l'error monitoring.

Non introdurre nel MVP GA4 server-side, Measurement Protocol o una coda analytics nel service worker.

## 10. Report e KPI iniziali

1. **Valore core:** browser/dispositivi attivi con almeno un `match_completed` o `tournament_created`, più key events per utente attivo GA.
2. **Adozione:** utilizzo di partite, serate e roster.
3. **Navigazione:** page views e utenti GA per tab virtuale.
4. **Workflow partite:** distribuzione di creazioni/aggiornamenti e completamenti; report esplorativi, non statistiche ufficiali né funnel della stessa partita.
5. **Affidabilità percepita:** percentuale `failure/(success+failure)` per `manual_sync`, separando push e pull; non è uno SLI del servizio.

Visite totali, tempo di permanenza e utenti totali non sono KPI principali. La corrispondenza numerica tra GA e D1/localStorage non è un obiettivo né un criterio di accettazione.

## 11. QA e criteri di accettazione

Prima del rilascio produttivo:

- collaudo su ambiente/proprietà dev con `debug_mode` e DebugView;
- verifica tramite rete che prima del consenso non partano richieste GA;
- un solo page view iniziale e uno per ogni cambio tab;
- nessun doppio `match_completed` su edit ripetuti;
- nessuna falsa creazione da `ongoing` provvisorie annullate;
- nessun evento di successo se l'operazione applicativa fallisce;
- `manual_sync` coerente con l'esito effettivo dell'interazione;
- eventi e parametri conformi al registry;
- ispezione dei payload per escludere nomi, ID, endpoint, token e altri dati personali;
- prova offline e con ad-blocker, senza crash o blocchi delle funzioni applicative;
- verifica che dev/QA non alimentino la produzione;
- controllo della disponibilità dei parametri custom nei report GA4.

## 12. Rollout proposto

### Fase 1 — Definizione

Confermare semantiche di creazione/completamento, registry, host canonico virtuale, perimetro privacy, CMP e report.

### Fase 2 — Collaudo

Implementare wrapper, configurazione ambienti, caricamento `gtag` post-consenso, page view virtuali ed eventi core. Validare tutto senza attivare la raccolta produttiva.

### Fase 3 — Produzione

Attivare dopo QA, configurare i due key events e osservare i report senza ampliare subito il numero di eventi.

### Fase 4 — Incrementi

Valutare `tournament_completed`, installazione e push solo se necessari. Rafforzare Cloudflare e introdurre Sentry in un workstream distinto.

## 13. Decisioni ancora aperte

- CMP da utilizzare e revisione finale dell'informativa.
- Host/percorso canonico da usare nei page view virtuali.
- Semantica definitiva di “partita creata esplicitamente” e gestione delle ongoing provvisorie.
- Eventuale supporto futuro alla riapertura delle partite completate.
- Inserimento di `tournament_completed` nel MVP o nella prima estensione.
- Utilità immediata degli eventi PWA/push.
- Proprietà GA4, responsabili degli accessi e configurazione degli ambienti.

## Raccomandazione finale

Adottare **GA4 diretto, con pochi eventi ben definiti e produzione solo dopo consenso e QA**. Mantenere Cloudflare come fonte delle metriche server e prevedere Sentry separatamente per la diagnostica. Non usare GA4 come sostituto del database sportivo, di un audit log o di un sistema di error monitoring.
