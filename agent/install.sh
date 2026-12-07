#!/bin/sh
# Project Hub agent installer.
#
#   curl -fsSL "$HUB_URL?api=agent-install" | HUB_URL=... HUB_TOKEN=... [HUB_ROOTS=...] sh
#
# La UI copia questo comando già compilato: basta incollarlo nel terminale
# del computer dove installare l'agent.
set -eu

: "${HUB_URL:?Imposta HUB_URL (es. https://hub.example.com/index.php)}"
: "${HUB_TOKEN:?Imposta HUB_TOKEN}"

DIR="${PROJECT_HUB_AGENT_DIR:-$HOME/.local/share/project-hub-agent}"
mkdir -p "$DIR"

curl -fsSL "$HUB_URL?api=agent-source" -o "$DIR/agent.py"
chmod +x "$DIR/agent.py"

{
    printf 'HUB_URL=%s\n' "$HUB_URL"
    printf 'HUB_TOKEN=%s\n' "$HUB_TOKEN"
    if [ -n "${HUB_ROOTS:-}" ]; then printf 'HUB_ROOTS=%s\n' "$HUB_ROOTS"; fi
    if [ -n "${AGENT_NAME:-}" ]; then printf 'AGENT_NAME=%s\n' "$AGENT_NAME"; fi
} > "$DIR/config.env"
chmod 600 "$DIR/config.env"

if [ "${HUB_CRON:-1}" != "0" ] && command -v crontab >/dev/null 2>&1; then
    (crontab -l 2>/dev/null | grep -v 'project-hub-agent' || true
     printf '*/15 * * * * %s/agent.py report >> %s/agent.log 2>&1\n' "$DIR" "$DIR") | crontab -
    echo "Cron installato: report ogni 15 minuti."
fi

echo "Agent installato in $DIR"
"$DIR/agent.py" report || echo "Primo report non riuscito — riprova tra qualche minuto."
