"""Project Hub client — stdlib only, shared by the CLI and the MCP server.

Configuration, in order of precedence:
  1. Environment variables: HUB_URL, HUB_TOKEN
  2. $PROJECT_HUB_KIT_CONFIG or ~/.local/share/project-hub-kit/kit.env
  3. Relay configs: ~/.local/share/project-hub-relay/config.env,
     then legacy ~/.local/share/project-hub-agent/config.env

HUB_URL is the app entry point, e.g. https://hub.example.com/index.php
HUB_TOKEN is a relay token (ph_...) created from the hub UI.
"""

from __future__ import annotations

import json
import os
import urllib.request
from pathlib import Path

KIT_ENV = Path(
    os.environ.get(
        "PROJECT_HUB_KIT_CONFIG",
        str(Path.home() / ".local" / "share" / "project-hub-kit" / "kit.env"),
    )
)
RELAY_ENV_CANDIDATES = [
    Path.home() / ".local" / "share" / "project-hub-agent" / "config.env",
    Path.home() / ".local" / "share" / "project-hub-relay" / "config.env",
]
CONFIG_KEYS = ("HUB_URL", "HUB_TOKEN")


class HubError(RuntimeError):
    pass


def _read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip('"').strip("'")
    except OSError:
        pass
    return values


def load_config() -> dict[str, str]:
    cfg: dict[str, str] = {}
    for path in [*RELAY_ENV_CANDIDATES, KIT_ENV]:
        for key, value in _read_env_file(path).items():
            if key in CONFIG_KEYS:
                cfg[key] = value
    for key in CONFIG_KEYS:
        if os.environ.get(key):
            cfg[key] = os.environ[key]
    return cfg


def api(action: str, params: dict | None = None, method: str | None = None) -> object:
    cfg = load_config()
    url = cfg.get("HUB_URL", "").rstrip("/")
    token = cfg.get("HUB_TOKEN", "")
    if not url or not token:
        raise HubError(
            "Configurazione mancante: imposta HUB_URL e HUB_TOKEN "
            "(kit.env o ambiente)"
        )
    params = params or {}
    data = None
    headers = {
        "Accept": "application/json",
        "Authorization": "Bearer " + token,
        "User-Agent": "project-hub-kit/1.0",
    }
    if method is None:
        method = "GET" if not params else "POST"
    if method == "GET":
        from urllib.parse import urlencode

        url += "?api=" + action
        if params:
            url += "&" + urlencode(params)
    else:
        url += ("&" if "?" in url else "?") + "api=" + action
        data = json.dumps(params).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            payload = json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        try:
            detail = json.loads(error.read() or b"{}").get("error")
        except Exception:
            detail = None
        raise HubError(detail or f"HTTP {error.code}") from error
    except urllib.error.URLError as error:
        raise HubError(f"Hub non raggiungibile: {error.reason}") from error
    if isinstance(payload, dict) and payload.get("error"):
        raise HubError(str(payload["error"]))
    return payload


def find_project(projects: list, ref) -> dict:
    """Resolve a project by numeric id or case-insensitive name substring."""
    if isinstance(ref, int) or (isinstance(ref, str) and ref.strip().isdigit()):
        pid = int(ref)
        for project in projects:
            if int(project.get("id", 0)) == pid:
                return project
        raise HubError(f"Progetto con id {pid} non trovato")
    needle = str(ref).strip().lower()
    matches = [p for p in projects if needle in str(p.get("name", "")).lower()]
    if not matches:
        raise HubError(f"Progetto '{ref}' non trovato")
    if len(matches) > 1:
        names = ", ".join(str(p.get("name")) for p in matches[:8])
        raise HubError(f"'{ref}' è ambiguo, corrisponde a: {names}")
    return matches[0]
