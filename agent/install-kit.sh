#!/bin/sh
# Project Hub kit installer — CLI + MCP server + skill per agenti AI.
#
#   curl -fsSL "$HUB_URL?api=relay-kit" | HUB_URL=... HUB_TOKEN=... sh
#
# La UI copia questo comando già compilato: basta incollarlo nel terminale
# di ogni macchina dove vuoi far usare la hub agli agenti AI.
# Idempotente: si può rilanciare per aggiornare.
set -eu

: "${HUB_URL:?Imposta HUB_URL (es. https://hub.brusegan.it/index.php)}"

KIT_DIR="${PROJECT_HUB_KIT_DIR:-$HOME/.local/share/project-hub-kit}"
BIN_DIR="${PROJECT_HUB_KIT_BIN:-$HOME/.local/bin}"
mkdir -p "$KIT_DIR" "$BIN_DIR"

# Il token arriva da HUB_TOKEN, oppure dalla config del relay se già installato.
if [ -z "${HUB_TOKEN:-}" ]; then
    for cfg in "$HOME/.local/share/project-hub-relay/config.env" \
               "$HOME/.local/share/project-hub-agent/config.env"; do
        if [ -f "$cfg" ]; then
            HUB_TOKEN="$(sed -n 's/^HUB_TOKEN=//p' "$cfg" | head -1)"
            [ -n "$HUB_TOKEN" ] && break
        fi
    done
fi
if [ -z "${HUB_TOKEN:-}" ]; then
    echo "HUB_TOKEN mancante: rilancia con HUB_TOKEN=... (lo copi dalla vista Relays della hub)." >&2
    exit 1
fi
export HUB_TOKEN

for f in hubclient.py hub.py hub-mcp.py project-hub-skill.md; do
    curl -fsSL "$HUB_URL?api=relay-file&name=$f" -o "$KIT_DIR/$f"
done
chmod 600 "$KIT_DIR"/*.py 2>/dev/null || true

umask 077
printf 'HUB_URL=%s\nHUB_TOKEN=%s\n' "$HUB_URL" "$HUB_TOKEN" > "$KIT_DIR/kit.env"
chmod 600 "$KIT_DIR/kit.env"

cat > "$BIN_DIR/hub" <<EOF
#!/bin/sh
exec python3 "$KIT_DIR/hub.py" "\$@"
EOF
cat > "$BIN_DIR/hub-mcp" <<EOF
#!/bin/sh
exec python3 "$KIT_DIR/hub-mcp.py" "\$@"
EOF
chmod +x "$BIN_DIR/hub" "$BIN_DIR/hub-mcp"

python3 - "$KIT_DIR" "$BIN_DIR" <<'PYMCP'
import json, os, sys
from pathlib import Path

kit_dir, bin_dir = sys.argv[1], sys.argv[2]
home = Path.home()
server = {
    "command": "python3",
    "args": [os.path.join(kit_dir, "hub-mcp.py")],
    "transport": "stdio",
}

def merge_json(path, key="mcpServers"):
    path = Path(path)
    try:
        data = json.loads(path.read_text()) if path.exists() else {}
    except Exception:
        data = {}
    data.setdefault(key, {})["project-hub"] = server
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n")
    print("MCP registrato in", path)

# Client con file di configurazione JSON standard.
merge_json(home / ".config/devin/mcp_config.json")
merge_json(home / ".cursor/mcp.json")
merge_json(home / ".codeium/windsurf/mcp_config.json")

# Claude Code ha la sua CLI.
import shutil, subprocess
claude = shutil.which("claude")
if claude:
    r = subprocess.run(
        [claude, "mcp", "add", "project-hub", "-s", "user", "--",
         "python3", os.path.join(kit_dir, "hub-mcp.py")],
        capture_output=True, text=True)
    print(("MCP registrato in Claude Code" if r.returncode == 0 else "Claude Code: " + (r.stderr or r.stdout).strip()[:200]))
PYMCP

# Skill globale per gli agenti che leggono ~/.config/devin, ~/.claude o ~/.agents.
for skill_dir in \
    "$HOME/.config/devin/skills/project-hub" \
    "$HOME/.claude/skills/project-hub" \
    "$HOME/.agents/skills/project-hub"; do
    mkdir -p "$skill_dir"
    cp "$KIT_DIR/project-hub-skill.md" "$skill_dir/SKILL.md"
done
echo "Skill installata per Devin, Claude e agenti generici."

case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) echo "ATTENZIONE: $BIN_DIR non è in PATH; i comandi 'hub' e 'hub-mcp' non saranno trovati." >&2 ;;
esac

echo "---"
echo "Kit installato in $KIT_DIR"
echo "Verifica: $("$BIN_DIR/hub" status 2>&1 | head -3 | tr '\n' ' ')"
