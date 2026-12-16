# Piano statistiche profilo: ELO trend e Best Mates

## Stato

Implementato sul branch `feature/profile-statistics` il 2026-12-03. Il piano
resta come riferimento storico delle decisioni e dell'implementazione attuale;
non e' una proposta ancora da sviluppare.

## Obiettivo

Ampliare il modal di dettaglio giocatore con:

- andamento storico dell'ELO;
- filtro predisposto per storico globale e stagione;
- podio `Best Mates` dei tre compagni con cui il giocatore ha prodotto piu'
  ELO;
- numero di partite insieme mostrato come contesto.

Il profilo senza partite valide mantiene il layout precedente e non mostra le
nuove sezioni.

## Decisioni di prodotto

- Esiste un solo podio `Best Mates`, non tre classifiche separate.
- Anche una sola partita insieme e' sufficiente per entrare nel podio.
- `ELO guadagnati insieme` e' il delta ELO assegnato alla squadra, non la
  differenza tra gli ELO finali individuali.
- Una vittoria attesa da una coppia forte produce poco ELO: il podio misura il
  contributo ELO prodotto insieme, non la qualita' assoluta della coppia.
- Ordinamento Best Mates: ELO guadagnato decrescente, poi numero di partite
  insieme decrescente, poi nome. A parita' completa viene mantenuto lo stesso
  numero di posizione.
- Sono considerate soltanto partite con `status === 'completed'`.
- I matchup torneo non vengono ricontati: vale il record presente in
  `state.matches`.

## Implementazione attuale

### Aggregatore

`buildProfileAnalytics()` in `app.js` costruisce un unico aggregato derivato:

- statistiche base giocatore;
- rating ELO e timeline globale;
- statistiche compagni per giocatore;
- scope ELO separati per ogni `match.seasonId` disponibile.

Le partite sono ordinate cronologicamente e rigiocate da `ELO_DEFAULT` pari a
1000. Il delta della squadra viene applicato a ogni giocatore della squadra e
accumulato per ogni compagno della stessa squadra.

La cache viene invalidata usando `state.updatedAt` e le cardinalita' principali
dello stato. Gli aggregati non vengono persistiti nel JSON sincronizzato, per
evitare payload piu' grandi e conflitti last-write-wins.

### UI

- Il modal profilo mostra il grafico SVG solo se esiste uno storico globale.
- Il pulsante `Globale` e' sempre disponibile.
- I pulsanti stagionali vengono creati automaticamente quando esistono match
  con `seasonId`.
- Se il giocatore non ha dati nella stagione selezionata viene mostrato un
  messaggio esplicito.
- `Best Mates` usa lo scope globale e mostra fino a tre compagni.
- Gli stili sono responsive e il versioning CSS e' stato aggiornato a `4.17`.

## Verifica

- `node --check app.js`
- `git diff --check`

Non sono stati aggiunti test automatizzati dedicati al grafico in questa fase.

## Evoluzione futura

1. Integrare le stagioni complete secondo `PIANO_STAGIONI_ELO.md`, con
   `seasonElo` e `persistentElo` distinti.
2. Valutare tabelle D1 normalizzate/materialized come
   `player_elo_history` e `player_partner_stats` quando il JSON completo
   diventera' il collo di bottiglia.
3. Per modifiche retroattive a una partita, rigiocare il calcolo dalla partita
   modificata in avanti e aggiornare gli aggregati in modo atomico lato backend.
4. Separare dati dinamici e statici, caricare le immagini on demand e produrre
   thumbnail WebP/AVIF per ridurre peso iniziale e payload.
