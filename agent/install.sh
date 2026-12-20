#!/bin/sh
# Project Hub relay installer.
#
#   curl -fsSL "$HUB_URL?api=relay-install" | HUB_URL=... HUB_TOKEN=... [HUB_ROOTS=...] sh
#
# La UI copia questo comando già compilato: basta incollarlo nel terminale
# del computer dove installare il relay. Le installazioni esistenti in
# ~/.local/share/project-hub-agent continuano a funzionare (config legacy).
set -eu

: "${HUB_URL:?Imposta HUB_URL (es. https://hub.example.com/index.php)}"

DIR="${PROJECT_HUB_RELAY_DIR:-$HOME/.local/share/project-hub-relay}"
mkdir -p "$DIR"

curl -fsSL "$HUB_URL?api=relay-source" -o "$DIR/relay.py" 2>/dev/null \
    || curl -fsSL "$HUB_URL?api=agent-source" -o "$DIR/relay.py"
chmod +x "$DIR/relay.py"

# Prima installazione: leggi il token anche dalla config legacy se presente.
LEGACY_DIR="$HOME/.local/share/project-hub-agent"
if [ -z "${HUB_TOKEN:-}" ] && [ ! -f "$DIR/config.env" ] && [ -f "$LEGACY_DIR/config.env" ]; then
    HUB_TOKEN="$(sed -n 's/^HUB_TOKEN=//p' "$LEGACY_DIR/config.env" | head -1)"
    export HUB_TOKEN
fi
if [ -z "${HUB_TOKEN:-}" ] && [ ! -f "$DIR/config.env" ] && [ ! -f "$LEGACY_DIR/config.env" ]; then
    echo "HUB_TOKEN mancante: serve per la prima installazione; per un aggiornamento deve esistere $DIR/config.env" >&2
    exit 1
fi
python3 - "$DIR/config.env" <<'PYCONFIG'
import os
import sys

path = sys.argv[1]
keys = (
    "HUB_URL", "HUB_TOKEN", "HUB_ROOTS", "AGENT_NAME", "HUB_COMPUTER_ID",
    "HUB_SERVER_INTERVAL", "HUB_LOCAL_INTERVAL", "HUB_LOG_INTERVAL",
    "HUB_RELAY_BIND", "HUB_RELAY_PORT", "HUB_RELAY_ORIGINS",
)
cfg = {}
try:
    with open(path, encoding="utf-8") as existing:
        for line in existing:
            if "=" in line:
                key, value = line.strip().split("=", 1)
                cfg[key] = value
except FileNotFoundError:
    pass
for key in keys:
    if os.environ.get(key):
        cfg[key] = os.environ[key].replace("\r", " ").replace("\n", " ")
if not cfg.get("HUB_URL") or not cfg.get("HUB_TOKEN"):
    raise SystemExit("configurazione relay incompleta: servono HUB_URL e HUB_TOKEN")
with open(path, "w", encoding="utf-8") as output:
    for key in keys:
        if cfg.get(key):
            output.write(f"{key}={cfg[key]}\n")
os.chmod(path, 0o600)
PYCONFIG

cat > "$DIR/run-watch.sh" <<EOF
#!/bin/sh
# Avvia il relay/watch se non è già attivo.
if ! pgrep -f "$DIR/relay.py watch" >/dev/null 2>&1; then
    nohup "$DIR/relay.py" watch >> "$DIR/relay-watch.log" 2>&1 &
fi
EOF
chmod +x "$DIR/run-watch.sh"

if [ "${HUB_CRON:-1}" != "0" ] && command -v crontab >/dev/null 2>&1; then
    (crontab -l 2>/dev/null | grep -vF "project-hub-relay" | grep -vF "project-hub-agent" || true
     printf '@reboot %s/run-watch.sh >> %s/relay-cron.log 2>&1\n' "$DIR" "$DIR"
     printf '*/5 * * * * %s/run-watch.sh >> %s/relay-cron.log 2>&1\n' "$DIR" "$DIR") | crontab -
    echo "Cron installato: relay controllato ogni 5 minuti e al riavvio."
fi

if command -v pkill >/dev/null 2>&1 && pgrep -f "$DIR/relay.py watch" >/dev/null 2>&1; then
    pkill -f "$DIR/relay.py watch" >/dev/null 2>&1 || true
    sleep 1
fi
"$DIR/run-watch.sh"

if [ -z "${HUB_TOKEN:-}" ]; then
    echo "Installazione esistente aggiornata: token e impostazioni locali preservati."
fi
echo "Relay installato in $DIR"
echo "Relay locale: http://127.0.0.1:${HUB_RELAY_PORT:-8797}/reports"
echo "Il watch invia il primo report in background e riprova automaticamente in caso di errore."
