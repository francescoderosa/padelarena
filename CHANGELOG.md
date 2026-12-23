# Changelog

## [Unreleased]

### Added

- Generazione opzionale di avatar stagionali tramite Cloudflare Workers AI, con una variante `complete` per il profilo e una variante `full` trasparente derivata per le altre viste.
- Endpoint amministrativi per il reset e la rigenerazione delle generazioni avatar.
- Endpoint amministrativo `POST /api/admin/skin/realign` per riallineare gli asset `full` esistenti senza rigenerazione AI.

### Changed

- La pipeline avatar conserva entrambe le varianti dalla stessa generazione AI, senza una seconda chiamata o un secondo addebito.
- Gli asset `full` vengono normalizzati su un canvas uniforme e le immagini servite da R2/Pages usano una cache HTTP immutabile.

### Fixed

- I rifiuti espliciti del filtro di sicurezza Cloudflare vengono classificati come errori definitivi e non lasciano una generazione in stato pending.

## [1.2.0] - 2026-12-10

### Added

- Storico ELO nel profilo giocatore con filtro globale/stagionale predisposto.
- Podio `Best Mates` basato sull'ELO guadagnato insieme e sul numero di partite, coerente con il periodo selezionato.

### Changed

- Replay ELO unificato in un helper condiviso per ranking, dettaglio match, tornei e statistiche profilo.
- Le statistiche vittorie/sconfitte/pareggi escludono le partite con squadre incomplete o punteggi non numerici, come già fatto dall'ELO.

## [1.1.0] - 2026-11-12

### Added

- Stato `editable` per controllare la modificabilita' di partite, serate e battaglie.
- Rotte amministrative `/api/admin/.../editable` protette con `X-Admin-Secret` e rifiuto server-side delle modifiche a entita' chiuse.

## [1.0.0] - 2026-11-11

### Added

- Classifica ELO globale per giocatori e coppie.
- Gestione di partite singole e serate torneo con matchup round-robin.
- Punteggi a set e a games, incluse partite in corso.
- Sincronizzazione multi-dispositivo tramite Cloudflare D1.
- Supporto offline-first e installazione come PWA.
- Notifiche push web per le comunicazioni del club.
