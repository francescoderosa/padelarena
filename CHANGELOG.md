# Changelog

## [Unreleased]

### Added

- Storico ELO nel profilo giocatore con filtro globale/stagionale predisposto.
- Podio `Best Mates` basato sull'ELO guadagnato insieme e sul numero di partite, coerente con il periodo selezionato.

### Changed

- Replay ELO unificato in un helper condiviso per ranking, dettaglio match, tornei e statistiche profilo.
- Le statistiche vittorie/sconfitte/pareggi escludono le partite con squadre incomplete o punteggi non numerici, come già fatto dall'ELO.

## [1.0.0] - 2026-11-11

### Added

- Classifica ELO globale per giocatori e coppie.
- Gestione di partite singole e serate torneo con matchup round-robin.
- Punteggi a set e a games, incluse partite in corso.
- Sincronizzazione multi-dispositivo tramite Cloudflare D1.
- Supporto offline-first e installazione come PWA.
- Notifiche push web per le comunicazioni del club.

## [1.1.0] - 2026-11-12

### Added

- Stato `editable` per controllare la modificabilita' di partite, serate e battaglie.
- Rotte amministrative `/api/admin/.../editable` protette con `X-Admin-Secret` e rifiuto server-side delle modifiche a entita' chiuse.
