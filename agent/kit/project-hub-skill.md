---
name: project-hub
description: Legge e aggiorna progetti, task, stato git delle macchine e documenti di Project Hub (hub.brusegan.it). Usa quando il lavoro tocca un repository tracciato dalla hub o quando servono task/documenti condivisi.
---

# Project Hub

Project Hub è la fonte di verità condivisa per progetti, task e stato reale delle macchine (branch, commit, modifiche non pushate). Preferisci sempre questi dati a supposizioni.

## Accesso

Due modalità equivalenti, stesso backend:

- **MCP**: se il server `project-hub` è registrato, usa i tool `hub_*` (vedi sotto).
- **CLI**: `hub <comando>` (JSON su stdout). Esempi: `hub status`, `hub projects`, `hub tasks`, `hub state`, `hub expose --project "nome" --folder /percorso/assoluto`, `hub task add --project "nome" --title "..."`, `hub doc --id N`.

Se nessuna delle due è disponibile, la hub non è configurata su questa macchina: segnalalo invece di provare a indovinare.

## Quando usarla

- **Inizio lavoro su un repo**: se la cartella corrente (o una sua sotto-cartella) è un `location` di un progetto, esegui `hub tasks --project <nome>` e leggi i task aperti prima di iniziare.
- **Stato reale**: `hub state` mostra per ogni computer/path l'ultimo report git (branch, ahead/behind, dirty). `hub_relay_state` via MCP è lo stesso dato.
- **Nuovi percorsi**: quando crei o associ un repository usa un percorso assoluto. Se il progetto esiste già, `hub expose --project X --folder /percorso/assoluto` (o `hub_expose_path` via MCP) associa il percorso e fa sì che il relay lo esponga al poll successivo; senza `computer_id` viene usata la macchina del token.
- **Fine lavoro**: se scopri nuovi task o completi quelli esistenti, aggiorna con `hub task update --project X --id N --done` oppure `hub task add`. Se il lavoro va documentato, usa i documenti del progetto (`hub docs`, `hub doc`, `hub doc-save`) invece di inventare file locali.
- **Documenti**: sono markdown versionati (`rev` incrementale). Per `doc-save` leggi prima `hub doc --id N` e passa `--base-rev <rev>` per evitare conflitti.

## Regole

- Non segnare un task `done` se il lavoro non è verificato.
- Le scritture richiedono ruolo editor/owner sul progetto; se falliscono con "Non autorizzato", riportalo all'utente.
- I dati hanno timestamp (`observed_at`): uno stato vecchio va riportato come tale ("visto alle …"), mai come stato attuale.
