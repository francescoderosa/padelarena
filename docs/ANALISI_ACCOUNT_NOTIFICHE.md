# Analisi e piano: account e notifiche push

**Stato:** analisi iniziale, aggiornata con direzione piattaforma multiclub
**Data:** 2026-11-07
**Progetto:** Controvetro PWA

## Obiettivo

Preparare il progetto per:

1. l'introduzione futura di un'API per la gestione degli account;
2. l'aggiunta delle notifiche push, inizialmente generiche e in seguito personalizzate e legate a eventi applicativi.

## Situazione attuale

- Frontend statico vanilla JavaScript/PWA: `index.html`, `app.js`, `style.css`.
- Stato principale salvato in `localStorage` con chiave `padelRanking_v2`.
- Il modello principale contiene `players`, `matches`, `tournaments` e `updatedAt`.
- La sincronizzazione multi-dispositivo avviene tramite JSONBin, attraverso `functions/api/sync.js`.
- Il payload viene sincronizzato interamente con una strategia last-write-wins basata su `updatedAt`.
- Gli ID vengono generati localmente con `Date.now() + Math.random()`.
- Non esistono autenticazione, account, database applicativo o API di dominio nell'app club.
- Il Service Worker gestisce cache e modalità offline, ma non gestisce ancora `push` o `notification`.
- I `players` rappresentano entità sportive condivise e non account utente.

## Direzione architetturale

Controvetro deve poter diventare un club, cioè un ramo di una piattaforma multiclub. L'autenticazione, la gestione degli account, i token e l'ownership saranno responsabilità di un **Account Service centralizzato e separato**.

La separazione prevista è quindi:

```text
Piattaforma centrale
  Account Service
    account, autenticazione, token, ownership, membership, ruoli

Club / Controvetro
  Club Service
    giocatori, partite, tornei, ranking, eventi del club

Client PWA
  interfaccia e cache offline del club
```

L'app non deve implementare una propria autenticazione parallela. Dovrà invece essere predisposta a ricevere dal servizio centrale un'identità autenticata e il contesto del club corrente.

### JSONBin: acceleratore iniziale, possibile collo di bottiglia

JSONBin ha svolto correttamente il ruolo di soluzione rapida per rendere disponibile il prodotto. Tuttavia, il modello attuale di documento condiviso e last-write-wins può diventare un limite per:

- dati separati per club;
- autorizzazione e membership;
- aggiornamenti concorrenti;
- notifiche personalizzate;
- ricerca e interrogazione parziale dei dati;
- storico eventi e audit;
- job asincroni e retry delle notifiche.

Non è necessario aspettare il servizio account per sostituirlo. La decisione va valutata subito, mantenendo però indipendente il backend del club dall'Account Service. La sostituzione consigliata è verso un database applicativo relazionale, con Supabase oppure Cloudflare D1/Functions come candidati principali.

La scelta non deve introdurre account o ownership nell'app: deve solo fornire una persistenza robusta per i dati del club e API compatibili con il futuro contesto `clubId`.

## Principi architetturali

### Separare player e account

Un giocatore può esistere senza account e un account può essere collegato in un secondo momento a un giocatore. Non bisogna quindi trasformare direttamente `player` in `account`.

Modello concettuale:

```text
account
  id
  email / provider
  display_name
  created_at
  updated_at

player
  id
  name
  emoji
  elo
  account_id nullable
```

### Separare i domini

Il sistema dovrebbe distinguere:

1. dati sportivi condivisi: giocatori, partite, tornei e ranking;
2. identità e account: sessioni, profili, associazioni e permessi;
3. notifiche: dispositivi, preferenze, eventi, consegne e retry.

### Non usare JSONBin come fondazione definitiva

JSONBin può rimanere temporaneamente per la sincronizzazione legacy, ma non dovrebbe diventare la base definitiva del Club Service e non dovrebbe ospitare account, token, iscrizioni push o preferenze private.

### Separare Account Service e Club Service

Il Club Service può ricevere dal servizio centrale un contesto già autenticato, ad esempio:

```text
accountId
clubId
membershipId
roles / permissions
```

Il Club Service deve validare il contesto ricevuto, ma non deve diventare proprietario delle credenziali o del ciclo di vita dell'account. I riferimenti a `accountId` possono essere introdotti quando il contratto tra i due servizi sarà definito.

## Rischi attuali

- Il payload condiviso non distingue dati pubblici e privati.
- `updatedAt` da solo non è sufficiente per gestire conflitti tra più utenti.
- Gli ID locali possono creare collisioni o difficoltà durante la migrazione.
- Il codice UI accede direttamente a `localStorage` e a `/api/sync`.
- Le eliminazioni sono distruttive e non esiste audit log.
- Non è ancora definito il contratto tra club, account service, membership e permessi.
- Le notifiche push richiedono un backend per subscription, autenticazione VAPID, invio e gestione degli errori.

## Architettura target

```text
Frontend PWA
  -> layer storage/API
  -> API applicativa
  -> autenticazione e autorizzazione
  -> database applicativo
  -> servizio notifiche push
```

Il frontend deve mantenere il fallback offline, ma non deve conoscere i dettagli della persistenza remota.

## Piano incrementale

### Fase 1: versionare e stabilizzare il modello dati

Introdurre un envelope esplicito:

```js
{
  schemaVersion: 1,
  clubId: "...",
  updatedAt: "...",
  players: [],
  matches: [],
  tournaments: []
}
```

Attività:

- separare dati condivisi, preferenze locali e metadati tecnici;
- aggiungere `createdAt` e `updatedAt` alle entità principali;
- rendere gli ID persistenti e più robusti;
- introdurre `clubId`;
- creare `migrateState(rawState)`, `normalizeState(state)` e `validateState(state)`;
- mantenere la compatibilità con i dati già presenti in `localStorage`.

### Fase 2: introdurre un layer API/storage

Il codice UI non dovrebbe chiamare direttamente `localStorage` o `fetch('/api/sync')`.

Funzioni previste:

```js
loadLeagueState()
saveLeagueState(state)
pullLeagueState()
pushLeagueState(state)
getCurrentAccount()
```

Struttura possibile:

```text
storage/
  localState
  cloudState

api/
  client
  sync
  accounts
  notifications
```

Questa fase consente di cambiare backend senza riscrivere il dominio e mantiene il fallback offline.

### Fase 3: sostituire JSONBin con il Club Service

Questa fase può essere eseguita prima che l'Account Service sia pronto. Il backend del club deve essere multi-club-ready, senza gestire direttamente autenticazione e ownership.

Il primo contratto può essere basato su un `clubId` tecnico o su una configurazione di ambiente. In seguito il contesto verrà fornito dall'Account Service.

Endpoint futuri:

```text
GET    /api/clubs/:clubId/state
PUT    /api/clubs/:clubId/state
GET    /api/clubs/:clubId/players
POST   /api/clubs/:clubId/players
PATCH  /api/clubs/:clubId/players/:id
GET    /api/clubs/:clubId/matches
POST   /api/clubs/:clubId/matches
GET    /api/clubs/:clubId/tournaments
POST   /api/clubs/:clubId/tournaments
GET    /api/clubs/:clubId/events
```

Opzioni tecnologiche:

- **Supabase:** PostgreSQL, API, realtime e strumenti già disponibili per un'evoluzione rapida;
- **Cloudflare D1/Functions:** continuità con l'infrastruttura attuale e controllo diretto sul runtime;
- **PostgreSQL gestito con API proprie:** maggiore controllo, ma più infrastruttura da mantenere.

La decisione dovrebbe basarsi soprattutto sulla compatibilità con il futuro Account Service, non sull'autenticazione integrata del provider scelto.

### Fase 4: collegare l'Account Service

- mantenere il funzionamento offline dove possibile;
- ricevere dal servizio centrale la sessione o il contesto autorizzato;
- usare `clubId` come identificativo del ramo corrente;
- delegare al servizio centrale account, membership, ownership e ruoli;
- salvare nel Club Service solo i riferimenti necessari, come `accountId` o `membershipId`;
- definire il contratto tra i due servizi prima di introdurre permessi nella UI.

Migrazione prevista:

```text
stato JSONBin attuale
        -> import iniziale nel Club Service
club + players + matches + tournaments
        -> collegamento futuro all'Account Service
```

### Fase 5: notifiche push generiche

Componenti necessari:

- richiesta esplicita del permesso browser;
- `PushManager` nel frontend;
- evento `push` nel Service Worker;
- chiavi VAPID lato server;
- endpoint per creare e rimuovere subscription;
- servizio server-side di invio;
- gestione di errori e subscription scadute.

Modello iniziale:

```text
push_subscription
  id
  account_id nullable
  endpoint
  p256dh
  auth
  user_agent
  enabled
  created_at
  last_seen_at
```

Prima versione consigliata:

- notifiche broadcast generiche;
- attivazione manuale dalle impostazioni;
- nessuna personalizzazione;
- possibilità di disattivare un dispositivo;
- registrazione degli errori di consegna.

### Fase 6: notifiche basate su eventi

Introdurre un modello event-driven:

```text
domain_event
  id
  type
  aggregate_type
  aggregate_id
  payload
  occurred_at
  processed_at
```

Eventi iniziali possibili:

```text
match.created
match.completed
tournament.created
tournament.completed
player.joined
ranking.updated
```

Flusso:

```text
azione applicativa
  -> salvataggio dati
  -> evento di dominio
  -> selezione destinatari
  -> creazione notifiche
  -> invio push
  -> registrazione esito
```

Modello notifiche:

```text
notification
  id
  account_id
  event_id
  type
  title
  body
  url
  read_at
  delivered_at
  created_at
```

## Priorità

1. Versionare e validare lo stato locale.
2. Separare storage/API dal codice UI.
3. Introdurre `clubId`, timestamp e identificativi stabili.
4. Scegliere e costruire il Club Service, sostituendo progressivamente JSONBin.
5. Implementare subscription push generiche nel Club Service.
6. Definire il contratto con l'Account Service centrale.
7. Collegare membership, account e preferenze personali.
8. Introdurre eventi di dominio e notifiche personalizzate.

## Decisioni aperte

1. Backend Club Service: Cloudflare D1/Functions, Supabase o PostgreSQL gestito.
2. Contratto Account Service/Club Service: token, claims, introspection o gateway centrale.
3. Identificatore del ramo: `clubId` e relativa strategia di configurazione iniziale.
4. Strategia di migrazione JSONBin: import una tantum oppure periodo di doppia scrittura.
5. Notifiche anonime: consentite nella prima versione oppure solo quando esiste un account.
6. Permessi del club: definiti dal Club Service o derivati interamente dal servizio centrale.

## Prossimo passo consigliato

Procedere con le fasi 1 e 2 senza introdurre ancora login, token o ownership. In parallelo, valutare subito la sostituzione di JSONBin e progettare il Club Service con `clubId`, così da non investire ulteriormente in un formato che potrebbe diventare un collo di bottiglia.
