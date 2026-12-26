# Architettura client-server — Project Hub

Visione: un **server (hub)** che aggrega lo stato di tutti i progetti su tutti i
dispositivi, dall'ideazione alla produzione. Piccoli **relay** installati sulle
macchine riportano lo stato osservato: git sul PC di sviluppo, deploy/health sul
server di produzione.

## Principio cardine: relay intermittenti

Gli relay **non sono daemon sempre attivi**. Si collegano quando la macchina è
viva (login, sessione di lavoro, schedule), scambiano dati, e si disconnettono.
Conseguenze di design:

1. **Push, mai pull.** Il server non interroga gli relay: sono loro a chiamare
   casa. Niente porte aperte, niente NAT traversal, niente demoni systemd
   obbligatori — anche uno script lanciato a mano è un relay valido.
2. **Il server conserva snapshot.** Ogni report è persistito; la UI mostra
   sempre l'ultimo stato noto **con la sua freschezza** ("visto 2 min fa",
   "giacenza 9 g", "segnale perso"). La staleness è un dato, non un errore.
3. **Report idempotenti e completi.** Un relay manda lo stato corrente intero
   delle cose che sa osservare; il server sovrascrive lo snapshot, niente delta
   da riconciliare dopo disconnessioni lunghe.

## Modello dati (evoluzione)

```
users ─┬─ projects ─┬─ tasks
       │            ├─ project_links
       │            ├─ project_members (ruoli)
       │            ├─ environments ── deploy_targets
       │            └─ locations (project ↔ relay ↔ folder)
       │
       └─ relays (era: computers)
            ├─ relay_tokens
            ├─ capabilities (git | docker | systemd | http-health | …)
            └─ relay_reports (snapshot JSON + received_at)
```

- `computers` diventa `relays`: `id, user_id, name, public_key/token_hash,
  capabilities, last_seen_at, relay_version`.
- `environments`: `id, project_id, name (dev|staging|prod), relay_id NULL,
  url NULL` — collega un progetto a una macchina e a un ambiente.
- `relay_reports`: `id, relay_id, environment_id NULL, kind, payload JSON,
  observed_at, received_at`. `kind` ∈ `git-status`, `git-log`, `docker`,
  `systemd`, `http-health`, `heartbeat`.
- Il server espone ai client solo la **vista corrente** (ultimo report per
  relay+kind+environment), ma tiene lo storico per la timeline.

## Protocollo relay → server

HTTPS + token bearer per-relay (revocabile). Un'unica chiamata batch:

```
POST /api/relay/report
Authorization: Bearer <relay-token>
{
  "relay": {"name": "debianPC", "version": "0.1.0"},
  "reports": [
    {"kind": "git-status", "path": "/home/…/project-manager",
     "data": {"branch":"main","ahead":2,"behind":0,"dirty":false,
              "last_commit":"…","commit_date":"…"}},
    {"kind": "docker", "data": {"containers":[…]}},
    {"kind": "http-health", "data": {"url":"…","status":200,"ms":42}}
  ]
}
→ 200 {"ok":1, "server_time":"…", "expose_paths":["/home/…/project-manager"], "commands":[…opzionale]}
```

- **Heartbeat implicito**: ogni report aggiorna `relays.last_seen_at`. Un
  report vuoto (`reports: []`) è il heartbeat puro.
- **Manifest di capacità** al primo register: l'relay dichiara cosa sa
  osservare (`capabilities`) e il server gli assegna gli `environment_id`.
- **`expose_paths`**: vista completa e idempotente dei percorsi associati a
  quel relay in `locations`. Il relay la riconcilia con il proprio stato
  locale: i nuovi percorsi vengono osservati al prossimo scan, quelli rimossi
  spariscono dai report. Non è una coda di comandi: se una risposta si perde,
  il passaggio successivo riporta lo stesso stato desiderato.
- **`commands`** (opzionale, fase 2): il server può chiedere azioni
  ("rifai il report git di X", "pulla Y") nella stessa risposta —
  niente connessioni persistenti.

## Stati di freschezza in UI

Calcolati da `last_seen_at` (relay) e `observed_at` (dato):

| Età report | Bollo |
|---|---|
| < 5 min | `in transito` (blu) |
| < 24 h | `visto Nh fa` (neutro) |
| 1–14 g | `giacenza N g` (ambra) |
| > 14 g / mai visto | `segnale perso` (rosso) |

Regola d'oro: **nessun dato senza il suo timestamp**. Il manifesto non dice
"main è ahead 2" ma "main era ahead 2 alle 16:02 di ieri".

## Mappa relay → feature

| Relay | Capability | Cosa riporta |
|---|---|---|
| PC sviluppo | `git` | branch, ahead/behind, dirty, last commit, log/tree |
| Server prod | `docker`, `systemd` | container up/down, image tag, restart, uptime |
| Server prod | `http-health` | status code, latency, TLS expiry |
| Qualsiasi | `heartbeat` | "sono vivo alle T" |

Il `git-service/server.py` attuale diventa l'relay dev (capability `git`),
capovolto da pull a push: stessa whitelist di root, stesso vocabolario
(`git-info`, `git-tree`) come `kind` di report.

## Sicurezza

- Token per-relay, hash a riposo, revocabili singolarmente.
- L'relay dichiara i propri root locali; l'hub può aggiungere soltanto i
  percorsi già associati a quel relay in `locations`. Il relay li tratta come
  repository puntuali in sola lettura, non come radici da esplorare
  ricorsivamente, e continua a non accettare comandi arbitrari.
- Report in sola lettura di stato: niente codice eseguito su richiesta del
  server in fase 1.
- TLS in produzione; `commands` eventualmente firmati.

## Fasi di migrazione

1. **Schema**: tabelle `relays`, `relay_reports`, `environments`; migrazione
   `computers → relays`, `locations.computer_id → environment/relay`.
2. **Endpoint report + vista corrente**: `POST /api/relay/report`,
   `GET api=fleet`, `GET api=project-state?id=`.
3. **Relay dev**: `git-service` evolve in relay push (python, stdlib only):
   report all'avvio sessione + ogni N minuti mentre vivo.
4. **UI**: il manifesto legge già rotte/bolli — collegare `Rotta` a
   `environments`, `Ultimo bollo` a `relay_reports.observed_at`,
   `Bollo dogana` alla freschezza; vista Porti = registro relay con
   `last_seen_at`.
5. **Relay prod**: capability `docker`/`http-health`; deploy state come
   destinazione della rotta.
6. **(opz.) comandi**: refresh on-demand, azioni dichiarate.
