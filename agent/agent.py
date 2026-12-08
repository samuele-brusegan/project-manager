#!/usr/bin/env python3
"""Project Hub agent — reports observed machine state, then disconnects.

Stdlib-only, Python 3.8+. Intermittent by design: run once per session or on a
schedule (the installer adds a cron entry); there is no daemon.

Configuration, in order of precedence:
  1. Environment variables: HUB_URL, HUB_TOKEN, HUB_ROOTS, AGENT_NAME
  2. KEY=VALUE file: $PROJECT_HUB_AGENT_CONFIG or
     ~/.local/share/project-hub-agent/config.env

HUB_URL is the app entry point, e.g. https://hub.example.com/index.php
HUB_ROOTS is a comma-separated list of repository paths to inspect.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

VERSION = "0.1.0"
TIMEOUT = 8
CONFIG_PATH = Path(
    os.environ.get(
        "PROJECT_HUB_AGENT_CONFIG",
        str(Path.home() / ".local" / "share" / "project-hub-agent" / "config.env"),
    )
)


def load_config() -> dict[str, str]:
    cfg: dict[str, str] = {}
    try:
        for line in CONFIG_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                cfg[key.strip()] = value.strip().strip('"').strip("'")
    except OSError:
        pass
    for key in ("HUB_URL", "HUB_TOKEN", "HUB_ROOTS", "AGENT_NAME"):
        if os.environ.get(key):
            cfg[key] = os.environ[key]
    return cfg


def git(path: Path, *args: str) -> str:
    env = dict(os.environ, GIT_OPTIONAL_LOCKS="0")
    result = subprocess.run(
        ["git", "-C", str(path), *args],
        check=False,
        capture_output=True,
        text=True,
        timeout=TIMEOUT,
        env=env,
    )
    if result.returncode != 0:
        raise RuntimeError("git command failed")
    return result.stdout.strip()


def git_status(root: str) -> dict | None:
    path = Path(root).expanduser()
    if not path.is_dir() or not (path / ".git").exists():
        return None
    branch = git(path, "branch", "--show-current") or "HEAD"
    dirty = bool(git(path, "status", "--porcelain"))
    subject, commit_date = "", ""
    try:
        subject, _, commit_date = git(
            path, "log", "-1", "--format=%s|%cI"
        ).partition("|")
    except Exception:
        pass  # repository without commits yet
    return {
        "kind": "git-status",
        "path": str(path),
        "data": {
            "branch": branch,
            "dirty": dirty,
            "last_commit": subject,
            "commit_date": commit_date,
        },
    }


def git_log(root: str) -> dict | None:
    path = Path(root).expanduser()
    if not path.is_dir() or not (path / ".git").exists():
        return None
    try:
        out = git(
            path,
            "log",
            "--all",
            "--date=short",
            "--pretty=format:%h|%ad|%an|%D|%s",
            "--max-count=120",
        )
    except Exception:
        return None  # repository without commits yet or git failure
    commits = [line for line in out.splitlines() if line.strip()]
    if not commits:
        return None
    return {
        "kind": "git-log",
        "path": str(path),
        "data": {"commits": commits},
    }


def collect(cfg: dict[str, str]) -> list[dict]:
    reports: list[dict] = [
        {
            "kind": "heartbeat",
            "data": {"version": VERSION, "host": os.uname().nodename},
        }
    ]
    for root in cfg.get("HUB_ROOTS", "").split(","):
        root = root.strip()
        if not root:
            continue
        try:
            status = git_status(root)
            if status:
                reports.append(status)
            log = git_log(root)
            if log:
                reports.append(log)
        except Exception as error:  # a broken repo must not sink the report
            print(f"agent: skip {root}: {error}", file=sys.stderr)
    return reports


def send(cfg: dict[str, str]) -> dict:
    url = cfg.get("HUB_URL", "").rstrip("/")
    token = cfg.get("HUB_TOKEN", "")
    if not url or not token:
        raise RuntimeError(
            "Configurazione mancante: imposta HUB_URL e HUB_TOKEN "
            f"in {CONFIG_PATH} o nell'ambiente"
        )
    payload = json.dumps(
        {
            "agent": {
                "name": cfg.get("AGENT_NAME") or os.uname().nodename,
                "version": VERSION,
            },
            "reports": collect(cfg),
        }
    ).encode("utf-8")
    separator = "&" if "?" in url else "?"
    request = urllib.request.Request(
        url + separator + "api=agent-report",
        data=payload,
        headers={
            "Accept": "application/json",
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token,
            "User-Agent": "project-hub-agent/" + VERSION,
        },
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.loads(response.read() or b"{}")


def main() -> None:
    command = sys.argv[1] if len(sys.argv) > 1 else "report"
    cfg = load_config()
    if command == "watch":
        interval = int(sys.argv[2]) if len(sys.argv) > 2 else 300
        while True:
            try:
                send(cfg)
            except Exception as error:
                print(f"agent: report failed: {error}", file=sys.stderr)
            time.sleep(interval)
        return
    if command == "report":
        print(json.dumps(send(cfg), ensure_ascii=False))
        return
    sys.exit(f"Uso: {sys.argv[0]} [report|watch [secondi]]")


if __name__ == "__main__":
    main()
