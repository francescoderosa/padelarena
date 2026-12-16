# AGENT.md — padelmate-controvetro

Questo file è letto automaticamente da OpenCode e altri agent AI all'avvio.

## Configurazione OpenCode

La configurazione di OpenCode **non** è in locale su `~/.config/opencode`: è un symlink a:

```
/Volumes/nomad/opencode/config
```

Modifica sempre i file nel path reale su `/Volumes/nomad`:

- `/Volumes/nomad/opencode/config/opencode.json` — config principale (plugin, permessi, MCP)
- `/Volumes/nomad/opencode/config/agents/*.md` — definizione agenti (orchestrator, executor, backend, frontend, reviewer, tester, architect, seo-specialist, socio)
- `/Volumes/nomad/opencode/config/dcp.jsonc` — config del plugin di context pruning (DCP)
- `/Volumes/nomad/opencode/config/skills/` — skill personalizzate

## Contesto progetto

Per il contesto di progetto vedi:

- `docs/` — piani e analisi feature (es. `PIANO_AVATAR_SKIN.md`, `PIANO_STAGIONI_ELO.md`)
- `.serena/memories/` — memorie architetturali Serena (`architecture/`, `assets/`)
- `README.md` — panoramica e comandi
