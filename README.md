# Project Hub

Workspace per progetti, task, repository e cartelle locali.

## Avvio
Richiede PHP 8+ con `pdo_sqlite`:
```bash
php -S localhost:8080
```
Al primo avvio viene creato il database SQLite e un account iniziale **samuele@localhost** con password casuale, stampata una sola volta nel log degli errori PHP (`docker compose logs app` o stderr di `php -S`): cambiarla subito dopo il primo accesso. È possibile registrare nuovi account dalla schermata di accesso; ogni utente vede e modifica solo i propri progetti.

## Avvio con Docker

È disponibile un’immagine Apache/PHP pronta con SQLite, cURL e Git:

```bash
test -f .env || cp .env.example .env
docker compose up --build -d
```

Aprire [http://localhost:8080](http://localhost:8080). Il database e i backup restano in `data/`.

Per seguire i log o fermare l’app:

```bash
docker compose logs -f app
docker compose down
```

Le variabili opzionali di GitHub e Authentik/OIDC possono essere impostate nel file `.env`.

## Git locale dal container

I repository locali possono essere sparsi sull’host: non vengono copiati né montati nel container. Il piccolo servizio `git-service/server.py` gira sull’host, valida i percorsi autorizzati ed esegue soltanto letture Git (`git-info` e `git-tree`). L’app Docker lo raggiunge tramite `host.docker.internal` usando un token condiviso.

Avviarlo in un terminale dell’host:

```bash
export GIT_SERVICE_TOKEN="$(openssl rand -hex 32)"
export GIT_SERVICE_ROOTS="/home/samuele/Documents/dev,/home/samuele/development"
export GIT_SERVICE_BIND=0.0.0.0   # necessario: il container lo raggiunge via host.docker.internal
python3 git-service/server.py
```

Copiare lo stesso valore di `GIT_SERVICE_TOKEN` nel file `.env`, quindi ricreare l’app:

```bash
docker compose up -d --force-recreate app
```

Nell’app salvare i percorsi reali dell’host, ad esempio `/home/samuele/development/mio-progetto`. Il servizio non usa il socket Docker e non permette comandi Git arbitrari.

## Relay sulle macchine

Ogni computer registrato può ospitare un piccolo relay che invia snapshot di stato (git, heartbeat) con un semplice `POST /api/relay-report` autenticato da token revocabile (il nome legacy `agent-*` continua a funzionare). Nella vista Mappa o Relays, la scheda di un computer ha il pulsante **Copia installazione**: un click genera il token e copia negli appunti un comando `curl … | sh` da incollare nel terminale della macchina remota. L'installer (`agent/install.sh`, servito da `?api=relay-install`) scarica `agent/relay.py` (servito da `?api=relay-source`), scrive la configurazione in `~/.local/share/project-hub-relay/config.env` e avvia la modalità `watch`, mantenendola attiva tramite cron (`@reboot` più un controllo ogni 5 minuti). Le installazioni precedenti in `~/.local/share/project-hub-agent/` continuano a funzionare grazie al fallback di configurazione. Le cartelle dei progetti associate al computer vengono precompilate in `HUB_ROOTS`; una voce può essere sia un repository sia una cartella contenitore, nel qual caso il relay cerca repository Git fino a tre livelli di profondità.

Dal relay 0.12.0 non serve reinstallare quando nasce una nuova associazione progetto-percorso: `relay-poll` e `relay-report` restituiscono `expose_paths`, cioè l'elenco completo dei percorsi associati a quel computer nella hub. Il relay salva lo stato in `exposed-paths.json` accanto a `config.env`, lo unisce a `HUB_ROOTS` e scansiona quei percorsi come repository puntuali (senza esplorazione ricorsiva). La sincronizzazione è completa e idempotente: modificare o rimuovere una location aggiorna l'advertising al passaggio successivo, mentre i root scritti manualmente in `HUB_ROOTS` restano una configurazione locale. I relay precedenti devono essere aggiornati una volta con il pulsante **Aggiorna**.

In modalità `watch` un solo relay invia i report a `HUB_URL` ogni 300 secondi e serve i dati live su `127.0.0.1:8797`. Per autorizzare anche le due pagine locali aggiungi al file `~/.local/share/project-hub-relay/config.env` la riga seguente e riavvia il processo watch.

```dotenv
HUB_RELAY_ORIGINS=http://localhost:8092,http://127.0.0.1:8092
```

Le origini aggiuntive devono essere indirizzi di loopback esatti, con schema e porta. Devono usare lo stesso server di autorità. Il browser può chiedere il permesso di accedere alla rete locale. Il relay 0.7.0 richiede anche il frontend aggiornato per il relay live. I client precedenti continuano a usare i dati periodici del server.

Il server riceve nel battito del relay una chiave temporanea derivata dal token della macchina. L'API autenticata `relay-state` la restituisce al proprietario. Il browser la conserva in memoria e firma origine, metodo, percorso, ora e identificatore monouso. Il relay accetta la finestra corrente di dieci minuti e quella precedente, con tolleranza di 30 secondi sulla singola richiesta. La revoca impedisce nuovi invii al server, ma una chiave acquisita può restare valida fino a 20 minuti. Per interrompere subito il relay arresta il processo watch. L'aggiornamento richiede anche il token casuale di avvio. Evita di condividere le risposte di `relay-state` o di pubblicarle nei log.

Esegui `python3 tests/relay.py` per verificare i controlli con dati sintetici.

Quando il relay locale non è raggiungibile, il pulsante di aggiornamento copia invece un comando più leggero che riusa `config.env` e il token già presenti sulla macchina: non viene creato un nuovo token a ogni update. Il pulsante **Copia installazione** resta disponibile per la prima installazione o per generare esplicitamente un token nuovo.

## Kit per agenti AI

La vista **Agenti AI** dell'aside offre **Collega agenti AI** per ogni computer: copia un comando `curl … | sh` (`?api=relay-kit`) che installa su quella macchina:

- `hub` — CLI JSON (`hub projects`, `hub tasks`, `hub state`, `hub expose`, `hub task add`, `hub doc …`) in `~/.local/bin`;
- `hub-mcp` — server MCP stdio con tool `hub_*` (progetti, task, stato relay, documenti), registrato automaticamente in Devin, Claude Code, Cursor e Windsurf;
- una skill `project-hub` in `~/.config/devin/skills/`, `~/.claude/skills/` e `~/.agents/skills/` che insegna agli agenti a usare la hub.

Le credenziali vengono riusate dalla config del relay se presente, altrimenti serve `HUB_TOKEN` (generato dal pulsante). I file vivono in `~/.local/share/project-hub-kit/` (`kit.env`, chmod 600).

### API bearer `relay-*`

Oltre a `relay-report`, il token bearer autorizza un sottoinsieme di lettura/scrittura per client programmatici (MCP, CLI, script): `relay-whoami`, `relay-projects`, `relay-project-create`, `relay-expose`, `relay-state`, `relay-computers`, `relay-task`, `relay-task-delete`, `relay-documents`, `relay-document`, `relay-document-create`, `relay-document-save`, `relay-document-rename`, `relay-document-tag`, `relay-document-restore`, `relay-document-delete`. `relay-project-create` (POST) crea un progetto — il token diventa proprietario — con `name`, `description`, `status`, `provider`, `repo_url` e, opzionalmente, una location (`folder`, `port`, `computer_id`; senza `computer_id` usa la macchina del token). `relay-expose` (POST) associa o aggiorna una location con `project_id`, `folder` assoluto, `computer_id` e `port` opzionali; l'hub la inserisce poi in `expose_paths` e il relay della macchina la recepisce al poll successivo. Le altre scritture richiedono ruolo editor/owner sul progetto, esattamente come l'interfaccia. Le azioni `agent-*` storiche restano accettate come alias.

## Funzioni
- autenticazione multi-utente con password cifrate e sessioni;
- progetti, task e posizioni locali isolati per utente;
- menu dei tre puntini per modificare/eliminare progetti e per logout;
- tema scuro predefinito, con preferenza salvata e alternativa chiara;
- ricerca, filtri e layout responsive;
- task con priorità e scadenza, con evidenza dei task scaduti;
- centro attività globale con filtri per scadenza e priorità;
- modifica ed eliminazione dei task dal dettaglio progetto e dal centro attività;
- link multipli per progetto, apribili con un click e corredati dalla favicon del dominio;
- vista dei computer dell'utente e percorsi locali associati ai progetti;
- homepage con tutti i repository locali che hanno commit non pushati oppure modifiche non committate;
- aggiornamento dell'ultimo commit e visualizzazione del Git tree dai repository clonati localmente;
- compilazione automatica dei dati del progetto dai repository GitHub inserendo l'URL;
- login Authentik/OIDC opzionale.

## Authentik / OIDC

Impostare `AUTHENTIK_ISSUER`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET` e, se necessario, `AUTHENTIK_REDIRECT_URI`. Il redirect predefinito è `/index.php?oidc_callback=1`. L’accesso è legato all’identità stabile del provider (`oidc_issuer` + `sub` salvati su `users`): l’email deve essere marcata come verificata (`email_verified`) e un account locale preesistente con la stessa email **non** viene collegato automaticamente — per il primo accesso OIDC serve un’email non già registrata, oppure collegare manualmente `oidc_issuer`/`oidc_sub` in `users`.

## Git e percorsi locali

Associare almeno un percorso che contenga una directory `.git`. Con Docker il percorso viene verificato dal servizio Git sull’host; con l’avvio PHP locale viene usata la whitelist `PROJECT_GIT_ROOTS`. Per un URL GitHub viene interrogata l’API pubblica di GitHub e vengono importati nome, descrizione, branch predefinito e ultimo commit. I repository privati richiedono `GITHUB_TOKEN`, un owner in `GITHUB_TOKEN_OWNERS` e l'ID dell'utente in `GITHUB_TOKEN_USERS`. Gli utenti non autorizzati effettuano richieste anonime; in caso di indisponibilità il salvataggio conserva i dati digitati manualmente.

Il recupero parte quando si esce dal campo URL e viene ripetuto lato server durante il salvataggio. Sono accettati URL `https://github.com/<owner>/<repo>` anche con suffisso `.git`.

Ogni percorso associato può avere una **porta di sviluppo** (1–65535): viene salvata sulla singola associazione macchina–progetto e mostrata come badge `:porta` sulla scheda del repository. Si imposta nel dialog "Modifica percorso" o nel campo "Porta" accanto al percorso in "Associa un percorso". La porta è solo manuale: i relay non la rilevano né la compilano.

## Note di sicurezza

Con Docker, Apache nega l’accesso web a `data/` (SQLite e backup), a tutte le directory e ai file nascosti (`.git`, `.env`, `.claude`, …) e alle estensioni non servite dal frontend (`docker/security.conf`). La stessa regola è consigliata dietro un reverse proxy.

Con `php -S` non esiste un equivalente nativo: il server integrato espone qualunque file sotto la root, quindi `data/` e i sorgenti restano raggiungibili. Per uso reale usare Docker o un virtual host Apache/nginx con regole analoghe.

Il servizio Git riceve percorsi locali dall’utente ma applica una whitelist di directory, usa `subprocess` senza shell e accetta solo operazioni predefinite. Ascolta su `127.0.0.1` per impostazione predefinita (`GIT_SERVICE_BIND` per cambiare): è protetto solo dal bearer token, quindi non esporlo su reti non fidate senza firewall. Usare sempre HTTPS per le sessioni.

Tutte le richieste API, login compreso, richiedono un token CSRF associato alla sessione. I cookie di sessione sono `HttpOnly`, usano `SameSite=Lax` e diventano `Secure` quando l’app è servita in HTTPS (o dietro un proxy che imposta `X-Forwarded-Proto: https`). Il login è limitato a 8 tentativi falliti per IP+email e 100 per IP ogni 15 minuti; una protezione distribuita richiede ulteriori limiti al reverse proxy, e le password richiedono almeno 8 caratteri.

Con Docker la porta è pubblicata solo su `127.0.0.1` per impostazione predefinita (`PROJECT_HUB_BIND`): l’app va raggiunta tramite un reverse proxy HTTPS. Impostare `PROJECT_HUB_BIND=0.0.0.0` solo per l’accesso diretto dalla LAN.

`git-info` e `git-tree` sono riservati agli account elencati in `GIT_SERVICE_USERS` e richiedono che il percorso sia registrato come `locations.folder` di un progetto accessibile. Questi account sono fidati: possono associare e interrogare qualsiasi repository nelle root configurate. `repo_url` accetta solo URL HTTP/HTTPS validi (niente `javascript:` o `data:`) e il frontend applica un’ulteriore validazione degli `href`.

`GITHUB_TOKEN` viene usato solo per gli account elencati in `GITHUB_TOKEN_USERS` e per gli owner elencati in `GITHUB_TOKEN_OWNERS` (liste separate da virgole). `GIT_SERVICE_USERS` e `GITHUB_TOKEN_USERS` contengono ID numerici di account fidati già creati, consultabili dall'amministratore nella tabella `users` del database; lasciarle vuote disabilita l'accesso alle rispettive integrazioni privilegiate. La registrazione è disabilitata per default; `ALLOW_REGISTRATION=1` la abilita.

L’app invia header di sicurezza: `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` e `Permissions-Policy`.

Per i link di progetto la favicon viene cercata prima su `<origine>/favicon.ico`; se il dominio non la espone, l’interfaccia usa il servizio favicon di DuckDuckGo come fallback. Non vengono scaricati né salvati file favicon nel database.

## Condivisione, backup e test

Il proprietario può condividere un progetto con un altro utente registrato come `viewer` o `editor`. I viewer possono consultare il progetto; gli editor possono modificarne dati, task e percorsi.

`PROJECT_GIT_ROOTS` contiene una lista separata da virgole di directory radice autorizzate per Git nell’avvio PHP locale. Con Docker la whitelist del servizio host è `GIT_SERVICE_ROOTS`; se nessuna delle due è impostata, l’integrazione Git viene disabilitata.

All'avvio viene creato un backup SQLite giornaliero in `data/backups/`, mantenendo gli ultimi 15 file, e viene registrata la versione dello schema in `schema_versions`.

Il controllo statico è disponibile in `tests/smoke.php`; la checklist browser è in `tests/README.md`.

## Server di autorità esterno

Per usare l'interfaccia locale con i dati di un'altra istanza Project Hub, imposta
`PROJECT_HUB_AUTHORITY=https://hub.brusegan.it` nel file `.env` e avvia
`docker compose up -d --build app`. Usa un'origine HTTPS fidata senza percorso.
Sul server principale lascia la variabile vuota.

Accedi con email e password del server esterno. Il browser mantiene una sessione
separata per l'interfaccia locale. Il flusso OIDC richiede l'accesso diretto
al sito principale. Le operazioni API, comprese modifiche ed eliminazioni,
agiscono direttamente sui dati remoti. Le preferenze di visualizzazione restano
nel browser. Non avvengono copie o fusioni del database SQLite locale.
Se il server è irraggiungibile, l'app segnala l'errore e non passa al database locale.

Per tornare ai dati locali, svuota la variabile e ricrea il servizio con
`docker compose up -d app`. Gli relay già installati mantengono il proprio URL
e devono usare token emessi dall'istanza a cui si collegano.

### Relay 0.6 e cronologia Git

**Aggiorna** usa il relay autenticato quando disponibile. Per un relay remoto dalla versione 0.6, il server registra una richiesta riservata al proprietario per 24 ore. La consegna avviene una sola volta al prossimo report. L'relay scarica il codice esclusivamente dal proprio Hub HTTPS e rifiuta versioni precedenti. Il pulsante di installazione serve alla prima configurazione. Il cookie della preferenza live dura un anno e non contiene credenziali.

Il Git Tree combina i report di tutte le macchine del progetto. Ogni report comprende fino a 400 commit e le punte di tutti i branch locali e remoti conosciuti dalla copia Git. Non viene eseguito un fetch. Le etichette delle macchine indicano dove un commit è stato osservato. I report vecchi o parziali non permettono di provare l'assenza del commit altrove.
