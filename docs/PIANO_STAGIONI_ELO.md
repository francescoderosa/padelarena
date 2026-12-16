# Piano stagioni, classifica e persistentElo

## Obiettivo

Introdurre il concetto di stagione nella classifica del club, mantenendo uno
storico consultabile dei vincitori e separando il valore ELO usato dalla
classifica stagionale da quello usato per suggerire abbinamenti equilibrati.

La decisione architetturale principale e':

- `seasonElo`: ELO della stagione corrente, inizializzato a 1000 a ogni nuova
  stagione e usato per la classifica ufficiale;
- `persistentElo`: ELO persistente tra le stagioni, aggiornato da tutte le
  partite valide e usato per suggerire coppie e bilanciare le serate.

Non usare un unico ELO per entrambi gli scopi: la classifica non ripartirebbe
pulita oppure gli abbinamenti perderebbero lo storico della forza dei
giocatori.

## Modello di dominio

In una prima fase il modello resta compatibile con lo stato JSON sincronizzato.

```text
seasons: [
  {
    id,
    name,
    startDate,
    endDate,
    status,
    winnerPlayerId,
    winnerSnapshot,
    closedAt
  }
]
```

Aggiunte alle entita' esistenti:

```text
match.seasonId
tournament.seasonId
player.persistentElo
```

Il `seasonElo` puo' essere calcolato deterministicamente dalle partite della
stagione invece di essere salvato sul giocatore. Alla chiusura della stagione
vanno pero' salvati gli snapshot finali, cosi' l'albo d'oro non cambia in modo
silenzioso se in seguito viene modificato lo storico.

## Regole funzionali confermate

- `startDate` e `endDate` sono inclusivi;
- una sola stagione `active` per club, senza sovrapposizioni;
- possono esistere stagioni future `planned` e stagioni concluse `closed`;
- il frontend assegna automaticamente la stagione attiva e salva `seasonId`;
- un amministratore puo' assegnare una partita retroattiva a una stagione
  storica ancora aperta;
- le partite attuali vengono assegnate alla prima stagione tramite migrazione;
- una partita appartiene alla stagione se `startDate <= match.date <= endDate`;
- la registrazione dopo `endDate` e' consentita finche' la stagione non e'
  stata chiusa;
- non esiste una gestione speciale basata su orari: le partite usano solo la
  data registrata;
- solo partite `completed` contribuiscono alla classifica;
- ogni matchup di una serata torneo contribuisce come partita separata;
- il vincitore e' il miglior `seasonElo` tra i giocatori con almeno tre
  partite;
- gli spareggi sono, nell'ordine, vittorie, differenza set/games, scontro
  diretto, `persistentElo` ed eventuale ex aequo definitivo;
- la chiusura e' manuale e produce snapshot di classifica e albo d'oro;
- una stagione chiusa e' immutabile;
- i giocatori rimossi dal roster restano nello storico tramite id, nome e
  snapshot;
- una stagione senza risultati puo' essere chiusa come `cancelled`;
- una stagione con risultati ma senza giocatori eleggibili puo' essere chiusa
  senza vincitore, registrando la motivazione.

Alla chiusura va verificata la presenza di partite `ongoing`. Non serve una
regola speciale per il loro completamento: la decisione minima e' mostrare un
avviso; la proposta e' impedire la chiusura finche' esistono risultati in corso
non risolti, lasciando eventualmente all'amministratore una chiusura
straordinaria.

## Calcolo ELO

Per ogni partita completata valida:

1. ricostruire il rating stagionale partendo da 1000 per ogni giocatore;
2. ricostruire il `persistentElo` partendo dal valore persistente iniziale e
   includendo le partite in ordine cronologico;
3. applicare la stessa formula ELO attuale ai due rating separatamente;
4. usare `seasonElo` per la classifica e `persistentElo` per i suggerimenti.

I nuovi giocatori partono da `persistentElo = 1000`. In una fase successiva si
puo' introdurre un indicatore di affidabilita' o di rating provvisorio per chi
ha poche partite, senza modificare il modello principale.

Il `persistentElo` non dovrebbe essere azzerato tra le stagioni. Eventuali
correzioni future per inattivita' o decadimento del rating sono opzionali e non
fanno parte della prima versione.

## Albo d'oro

L'albo d'oro deve essere separato dalla classifica attiva e mostrare:

- elenco delle stagioni concluse;
- vincitore e podio opzionale;
- ELO stagionale finale;
- partite giocate, vittorie, sconfitte e pareggi;
- eventuali differenze set/games e altri risultati concordati.

Alla chiusura salvare uno snapshot almeno con:

```text
playerId
playerName
finalPosition
seasonElo
played
wins
losses
draws
```

## Piano di implementazione

### Fase 1: definizione e migrazione

- confermare regole sulle date, chiusura, spareggi e retroattivita';
- aggiungere la collezione `seasons` allo stato applicativo;
- creare la prima stagione storica;
- assegnare le partite e le serate esistenti in base alla data;
- definire come trattare eventuali dati precedenti senza stagione.

### Fase 2: classifica stagionale

- introdurre la stagione attiva e il selettore storico;
- filtrare partite, statistiche e classifica per `seasonId`;
- calcolare il `seasonElo` partendo da 1000;
- aggiornare ranking, profilo giocatore e dettaglio partita per usare il
  contesto della stagione;
- impedire che partite fuori periodo entrino nella stagione.

### Fase 3: persistentElo

- introdurre il calcolo separato del `persistentElo`;
- aggiornare il valore quando vengono aggiunte o modificate partite valide;
- usare il valore persistente per il bilanciamento delle coppie;
- sostituire gradualmente le proposte basate solo su varianti predefinite con
  suggerimenti basati sulla distanza tra gli ELO delle coppie;
- mostrare eventualmente il valore solo nei contesti di suggerimento, non
  confonderlo con la classifica stagionale.

### Fase 4: chiusura stagione e albo d'oro

- aggiungere apertura, chiusura e stato della stagione;
- calcolare vincitore e podio alla chiusura;
- salvare gli snapshot finali;
- bloccare modifiche e inserimenti nella stagione chiusa;
- aggiungere pagina o sezione dedicata all'albo d'oro.
- aggiungere una rotta amministrativa dedicata alla chiusura, ad esempio
  `POST /api/seasons/:id/close`, con validazione server-side;

### Fase 5: interfaccia utente

- mostrare nella classifica il nome, il periodo e lo stato della stagione
  attiva;
- mostrare nella UI operativa solo la stagione corrente;
- aggiungere una sezione albo d'oro con vincitori, podio e risultati finali
  delle stagioni concluse;
- non aggiungere in questa fase controlli UI per creare, aprire o chiudere
  stagioni: queste operazioni passano da rotte dedicate e saranno esposte in
  futuro nell'area amministrativa;
- mostrare la stagione assegnata nella creazione e nel dettaglio di partite e
  tornei;
- consentire la selezione manuale della stagione solo per inserimenti
  retroattivi autorizzati;
- validare nel frontend che la data scelta rientri nel periodo della stagione;
- mostrare nella chiusura un riepilogo con classifica, vincitore, eventuali
  partite `ongoing` e avviso di irreversibilita';
- mantenere `persistentElo` nei contesti di suggerimento e non confonderlo con
  il valore ufficiale mostrato nella classifica stagionale.

Per la data del torneo su mobile, mantenere il controllo nativo
`input type="date"`, ma renderizzarlo come il campo del titolo `Titolo Torneo /
serata`: stesso contenitore, stessa larghezza full-width, stessa spaziatura e
label sopra il campo. Evitare di forzare il formato tramite CSS: il testo
visualizzato del controllo nativo dipende dal browser e dal sistema operativo.

### Fase 6: protezioni backend

- replicare in `functions/api/sync.js` le regole di chiusura già applicate a
  partite e serate scadute;
- impedire modifiche a risultati appartenenti a stagioni chiuse;
- impedire assegnazioni incoerenti di `seasonId`;
- impedire la chiusura di una stagione con partite `ongoing`;
- esporre le operazioni di creazione, apertura e chiusura tramite rotte
  dedicate, senza dipendere da controlli frontend;
- mantenere la validazione server-side, senza affidarsi solo al frontend.

### Fase 7: evoluzione D1

La prima versione puo' usare il documento JSON. Quando aumenteranno stagioni,
storico e consultazioni, valutare la normalizzazione in D1 con tabelle
`seasons`, `matches`, `rankings` e `season_results`, tutte separate per
`club_id`.

## Rischi e punti di attenzione

- cancellare o modificare uno storico puo' alterare una classifica ricostruita;
  per questo la chiusura deve produrre snapshot;
- il campo `player.elo` attuale e' derivato da tutte le partite e non deve
  essere reinterpretato senza una migrazione esplicita;
- le date delle partite sono attualmente il principale riferimento temporale;
  per casi complessi potrebbe servire anche `createdAt` o `completedAt`;
- la sincronizzazione e' ancora last-write-wins a livello di stato JSON, quindi
  la gestione delle stagioni non risolve da sola i conflitti multi-dispositivo;
- i giocatori rimossi dal roster devono restare identificabili nello storico
  tramite snapshot o dati denormalizzati.
