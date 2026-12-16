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
    if [ -n "${HUB_COMPUTER_ID:-}" ]; then printf 'HUB_COMPUTER_ID=%s\n' "$HUB_COMPUTER_ID"; fi
    if [ -n "${HUB_SERVER_INTERVAL:-}" ]; then printf 'HUB_SERVER_INTERVAL=%s\n' "$HUB_SERVER_INTERVAL"; fi
    if [ -n "${HUB_LOCAL_INTERVAL:-}" ]; then printf 'HUB_LOCAL_INTERVAL=%s\n' "$HUB_LOCAL_INTERVAL"; fi
    if [ -n "${HUB_LOG_INTERVAL:-}" ]; then printf 'HUB_LOG_INTERVAL=%s\n' "$HUB_LOG_INTERVAL"; fi
    if [ -n "${HUB_RELAY_PORT:-}" ]; then printf 'HUB_RELAY_PORT=%s\n' "$HUB_RELAY_PORT"; fi
} > "$DIR/config.env"
chmod 600 "$DIR/config.env"

cat > "$DIR/run-watch.sh" <<EOF
#!/bin/sh
# Avvia il relay/watch dell'agent se non è già attivo.
if ! pgrep -f "$DIR/agent.py watch" >/dev/null 2>&1; then
    nohup "$DIR/agent.py" watch >> "$DIR/agent-watch.log" 2>&1 &
fi
EOF
chmod +x "$DIR/run-watch.sh"

if [ "${HUB_CRON:-1}" != "0" ] && command -v crontab >/dev/null 2>&1; then
    (crontab -l 2>/dev/null | grep -vF "$DIR/run-watch.sh" || true
     printf '@reboot %s/run-watch.sh >> %s/agent-cron.log 2>&1\n' "$DIR" "$DIR"
     printf '*/5 * * * * %s/run-watch.sh >> %s/agent-cron.log 2>&1\n' "$DIR" "$DIR") | crontab -
    echo "Cron installato: relay/watch controllato ogni 5 minuti e al riavvio."
fi

if command -v pkill >/dev/null 2>&1 && pgrep -f "$DIR/agent.py watch" >/dev/null 2>&1; then
    pkill -f "$DIR/agent.py watch" >/dev/null 2>&1 || true
    sleep 1
fi
"$DIR/run-watch.sh"

echo "Agent installato in $DIR"
echo "Relay locale: http://127.0.0.1:${HUB_RELAY_PORT:-8797}/reports"
echo "Il watch invia il primo report in background e riprova automaticamente in caso di errore."
