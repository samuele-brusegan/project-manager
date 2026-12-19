#!/usr/bin/env python3
"""Project Hub agent — reports machine state and serves a local relay.

Stdlib-only, Python 3.8+. The one-shot ``report`` command remains intermittent.
The ``watch`` command keeps a loopback-only relay fresh every few seconds and
pushes the same snapshot to the hub every few minutes.

Configuration, in order of precedence:
  1. Environment variables: HUB_URL, HUB_TOKEN, HUB_ROOTS, AGENT_NAME,
     HUB_COMPUTER_ID, HUB_SERVER_INTERVAL, HUB_LOCAL_INTERVAL,
     HUB_LOG_INTERVAL, HUB_RELAY_BIND, HUB_RELAY_PORT
  2. KEY=VALUE file: $PROJECT_HUB_AGENT_CONFIG or
     ~/.local/share/project-hub-agent/config.env

HUB_URL is the app entry point, e.g. https://hub.example.com/index.php
HUB_ROOTS is a comma-separated list of repository paths or parent directories to inspect.
"""

from __future__ import annotations

import datetime as dt
import hmac
import json
import os
import re
import secrets
import signal
import stat as stat_module
import subprocess
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

VERSION = "0.4.1"
TIMEOUT = 8
DEFAULT_SERVER_INTERVAL = 300
DEFAULT_LOCAL_INTERVAL = 3
DEFAULT_LOG_INTERVAL = 900
LOCAL_LOG_INTERVAL = 300
RELAY_SCAN_WAIT = 0.8
DEFAULT_RELAY_PORT = 8797
CONFIG_PATH = Path(
    os.environ.get(
        "PROJECT_HUB_AGENT_CONFIG",
        str(Path.home() / ".local" / "share" / "project-hub-agent" / "config.env"),
    )
)
CONFIG_KEYS = (
    "HUB_URL",
    "HUB_TOKEN",
    "HUB_ROOTS",
    "AGENT_NAME",
    "HUB_COMPUTER_ID",
    "HUB_SERVER_INTERVAL",
    "HUB_LOCAL_INTERVAL",
    "HUB_LOG_INTERVAL",
    "HUB_RELAY_BIND",
    "HUB_RELAY_PORT",
)


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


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
    for key in CONFIG_KEYS:
        if os.environ.get(key):
            cfg[key] = os.environ[key]
    return cfg


def int_cfg(cfg: dict[str, str], key: str, default: int, minimum: int = 1) -> int:
    try:
        return max(minimum, int(cfg.get(key) or default))
    except (TypeError, ValueError):
        return default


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


def report_envelope(kind: str, path: Path, data: dict) -> dict:
    return {
        "kind": kind,
        "path": str(path),
        "observed_at": utc_now(),
        "data": data,
    }


def git_status(root: str) -> dict | None:
    path = Path(root).expanduser()
    if not path.is_dir() or not (path / ".git").exists():
        return report_envelope(
            "git-status",
            path,
            {"missing": True, "error": "directory o repository .git non trovato"},
        )
    try:
        out = git(path, "status", "--porcelain=v1", "-b")
    except Exception as error:
        return report_envelope("git-status", path, {"error": str(error)})
    lines = [line for line in out.splitlines() if line.strip()]
    header = lines[0][3:] if lines and lines[0].startswith("## ") else ""
    entries = [line for line in lines if not line.startswith("## ")]
    branch = header.split("...")[0].split(" [")[0].strip() or "HEAD"
    if branch.startswith("No commits yet on "):
        branch = branch[len("No commits yet on "):]
    upstream = ""
    ahead = behind = 0
    if "..." in header:
        upstream = header.split("...", 1)[1].split(" [")[0].strip()
    m = re.search(r"ahead (\d+)", header)
    if m:
        ahead = int(m.group(1))
    m = re.search(r"behind (\d+)", header)
    if m:
        behind = int(m.group(1))
    staged = sum(1 for line in entries if line[0] not in " ?!")
    unstaged = sum(
        1 for line in entries if len(line) > 1 and line[1] not in " ?!"
    )
    untracked = sum(1 for line in entries if line.startswith("??"))
    unpushed = ahead
    try:
        unpushed = int(git(path, "rev-list", "HEAD", "--not", "--remotes", "--count") or "0")
    except Exception:
        pass
    additions, deletions = git_diff_stats(path)
    last_hash, subject, commit_date = "", "", ""
    try:
        last_hash, _, rest = git(path, "log", "-1", "--format=%h|%s|%cI").partition("|")
        subject, _, commit_date = rest.partition("|")
    except Exception:
        pass  # repository without commits yet
    return report_envelope(
        "git-status",
        path,
        {
            "branch": branch,
            "upstream": upstream,
            "ahead": ahead,
            "behind": behind,
            "unpushed": unpushed,
            "staged": staged,
            "unstaged": unstaged,
            "untracked": untracked,
            "additions": additions,
            "deletions": deletions,
            "changed_files": len(entries),
            "dirty": bool(entries),
            "last_commit": subject,
            "last_hash": last_hash,
            "commit_date": commit_date,
        },
    )


def untracked_line_counts(path: Path) -> tuple[int, int]:
    """Count readable untracked files as additions for the homepage diff stats."""
    try:
        out = git(path, "ls-files", "--others", "--exclude-standard", "-z")
    except Exception:
        return 0, 0
    additions = files = 0
    for raw in out.split("\0"):
        if not raw:
            continue
        candidate = path / raw
        try:
            file_stat = candidate.lstat()
            if not stat_module.S_ISREG(file_stat.st_mode) or file_stat.st_size > 1_000_000:
                continue
            with candidate.open("rb") as handle:
                data = handle.read()
            if b"\0" in data[:8192]:
                continue
            if data:
                additions += data.count(b"\n") + (0 if data.endswith(b"\n") else 1)
            files += 1
            if files >= 200:
                break
        except OSError:
            continue
    return additions, files


def git_diff_stats(path: Path) -> tuple[int, int]:
    """Return total added/deleted lines for tracked changes relative to HEAD."""
    try:
        out = git(path, "diff", "--numstat", "HEAD")
    except Exception:
        try:
            out = git(path, "diff", "--numstat", "--cached")
        except Exception:
            out = ""
    additions = deletions = 0
    for line in out.splitlines():
        parts = line.split("\t", 2)
        if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
            additions += int(parts[0])
            deletions += int(parts[1])
    untracked_additions, _files = untracked_line_counts(path)
    return additions + untracked_additions, deletions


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
    return report_envelope("git-log", path, {"commits": commits})


def configured_roots(cfg: dict[str, str]) -> list[str]:
    return [root.strip() for root in cfg.get("HUB_ROOTS", "").split(",") if root.strip()]


DISCOVERY_TTL = 60
DISCOVERY_MAX_DEPTH = 3
DISCOVERY_MAX_REPOS = 200
DISCOVERY_PRUNE = {
    ".cache", ".dart_tool", ".git", ".gradle", ".pub-cache", "build", "dist",
    "node_modules", "out", "target", "vendor",
}
_discovery_cache: dict[str, object] = {"key": "", "time": 0.0, "roots": []}


def discover_repositories(root: str) -> list[Path]:
    base = Path(root).expanduser()
    if (base / ".git").exists():
        return [base]
    if not base.is_dir():
        return [base]
    found: list[Path] = []
    base_depth = len(base.resolve().parts)
    for current, dirs, _files in os.walk(base, followlinks=False):
        current_path = Path(current)
        if (current_path / ".git").exists():
            found.append(current_path)
            dirs[:] = []
        else:
            depth = len(current_path.resolve().parts) - base_depth
            if depth >= DISCOVERY_MAX_DEPTH:
                dirs[:] = []
            else:
                dirs[:] = [name for name in dirs if name not in DISCOVERY_PRUNE and not name.startswith(".")]
        if len(found) >= DISCOVERY_MAX_REPOS:
            break
    return found


def repository_roots(cfg: dict[str, str]) -> list[Path]:
    key = cfg.get("HUB_ROOTS", "")
    now = time.time()
    if _discovery_cache["key"] == key and now - float(_discovery_cache["time"]) < DISCOVERY_TTL:
        return list(_discovery_cache["roots"])  # type: ignore[arg-type]
    roots: list[Path] = []
    seen: set[str] = set()
    for root in configured_roots(cfg):
        try:
            candidates = discover_repositories(root)
        except Exception as error:
            print(f"agent: discovery failed for {root}: {error}", file=sys.stderr)
            candidates = [Path(root).expanduser()]
        for candidate in candidates:
            normalized = str(candidate)
            if normalized not in seen:
                seen.add(normalized)
                roots.append(candidate)
    _discovery_cache.update({"key": key, "time": now, "roots": roots})
    return list(roots)


def collect_root(root: Path, include_logs: bool) -> list[dict]:
    reports: list[dict] = []
    try:
        status = git_status(root)
        if status:
            reports.append(status)
        if include_logs and not status.get("data", {}).get("missing"):
            log = git_log(root)
            if log:
                reports.append(log)
    except Exception as error:
        print(f"agent: skip {root}: {error}", file=sys.stderr)
    return reports


def collect(cfg: dict[str, str], include_logs: bool = True) -> list[dict]:
    reports: list[dict] = [
        {
            "kind": "heartbeat",
            "observed_at": utc_now(),
            "data": {
                "version": VERSION,
                "host": os.uname().nodename,
                "relay_port": int_cfg(cfg, "HUB_RELAY_PORT", DEFAULT_RELAY_PORT),
            },
        }
    ]
    roots = repository_roots(cfg)
    if not roots:
        return reports
    workers = min(4, len(roots))
    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="project-hub-git") as pool:
        futures = [pool.submit(collect_root, root, include_logs) for root in roots]
        for future in as_completed(futures):
            reports.extend(future.result())
    return reports


def agent_info(cfg: dict[str, str]) -> dict:
    try:
        computer_id = int(cfg.get("HUB_COMPUTER_ID") or 0)
    except (TypeError, ValueError):
        computer_id = 0
    return {
        "name": cfg.get("AGENT_NAME") or os.uname().nodename,
        "version": VERSION,
        "computer_id": computer_id,
    }


def send_payload(cfg: dict[str, str], reports: list[dict]) -> dict:
    url = cfg.get("HUB_URL", "").rstrip("/")
    token = cfg.get("HUB_TOKEN", "")
    if not url or not token:
        raise RuntimeError(
            "Configurazione mancante: imposta HUB_URL e HUB_TOKEN "
            f"in {CONFIG_PATH} o nell'ambiente"
        )
    payload = json.dumps({"agent": agent_info(cfg), "reports": reports}).encode("utf-8")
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


def send(cfg: dict[str, str]) -> dict:
    return send_payload(cfg, collect(cfg, include_logs=True))


class RelayState:
    """Latest report for each kind+path, shared by scanner and HTTP relay."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.reports: dict[tuple[str, str], dict] = {}
        self.generated_at = ""

    def update(self, reports: list[dict]) -> None:
        with self.lock:
            self.reports = {
                (str(report.get("kind") or ""), str(report.get("path") or "")): report
                for report in reports
            }
            self.generated_at = utc_now()

    def snapshot(self) -> list[dict]:
        with self.lock:
            return list(self.reports.values())


def origin_matches_hub(cfg: dict[str, str], origin: str) -> bool:
    hub = urlparse(cfg.get("HUB_URL", ""))
    candidate = urlparse(origin)
    if hub.scheme not in ("http", "https") or not hub.hostname:
        return False
    if candidate.scheme != hub.scheme or (candidate.hostname or "").lower() != hub.hostname.lower():
        return False
    default_ports = {"http": 80, "https": 443}
    hub_port = hub.port or default_ports[hub.scheme]
    candidate_port = candidate.port or default_ports.get(candidate.scheme, 0)
    return candidate_port == hub_port


def schedule_watch_restart(script: Path) -> bool:
    """Restart the watch process after the HTTP response has been flushed."""
    if not hasattr(os, "fork"):
        return False
    parent_pid = os.getpid()
    args = [sys.executable, str(script), "watch", *sys.argv[2:]]
    try:
        pid = os.fork()
    except OSError:
        return False
    if pid != 0:
        return True
    try:
        os.setsid()
        os.closerange(3, 4096)
        time.sleep(1)
        try:
            os.kill(parent_pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        time.sleep(0.5)
        os.execv(args[0], args)
    except BaseException:
        os._exit(1)
    return True


def update_agent_installation(cfg: dict[str, str]) -> dict:
    """Download the current agent from the hub, validate it and restart watch."""
    hub_url = cfg.get("HUB_URL", "").rstrip("/")
    if not hub_url:
        raise RuntimeError("HUB_URL non configurato")
    script = Path(__file__).resolve()
    request = urllib.request.Request(
        hub_url + "?api=agent-source",
        headers={"User-Agent": "project-hub-agent/" + VERSION},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        source = response.read()
    if len(source) < 1000 or b'VERSION = "' not in source:
        raise RuntimeError("sorgente agent scaricato non valido")
    compile(source, str(script), "exec")
    current = script.read_bytes()
    changed = source != current
    if changed:
        backup = script.with_name(script.name + ".bak")
        backup.write_bytes(current)
        temporary = script.with_name(script.name + ".tmp")
        temporary.write_bytes(source)
        os.chmod(temporary, script.stat().st_mode & 0o777)
        os.replace(temporary, script)
    restarted = schedule_watch_restart(script)
    return {
        "changed": changed,
        "restart_scheduled": restarted,
        "version_before": VERSION,
    }


def make_relay_handler(cfg: dict[str, str], state: RelayState, intervals: dict[str, int], on_reports=None, on_update=None, update_token: str = ""):
    class RelayHandler(BaseHTTPRequestHandler):
        server_version = "ProjectHubRelay/" + VERSION

        def log_message(self, fmt: str, *args) -> None:
            print("relay: " + fmt % args, file=sys.stderr)

        def cors_headers(self) -> None:
            origin = self.headers.get("Origin", "")
            if origin and origin_matches_hub(cfg, origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")

        def send_json(self, payload: dict, status: int = 200) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.cors_headers()
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self) -> None:  # noqa: N802 - stdlib handler API
            self.send_response(204)
            self.cors_headers()
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Project-Hub-Relay-Token")
            self.send_header("Access-Control-Max-Age", "600")
            if self.headers.get("Access-Control-Request-Private-Network", "").lower() == "true":
                self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802 - stdlib handler API
            path = urlparse(self.path).path
            if path == "/health":
                self.send_json({"ok": True, "agent": agent_info(cfg), "time": utc_now()})
                return
            if path == "/reports":
                if on_reports:
                    try:
                        scan_done = on_reports()
                        if scan_done is not None:
                            scan_done.wait(RELAY_SCAN_WAIT)
                    except Exception as error:
                        print(f"relay: refresh trigger failed: {error}", file=sys.stderr)
                self.send_json(
                    {
                        "ok": True,
                        "agent": agent_info(cfg),
                        "generated_at": state.generated_at,
                        "intervals": intervals,
                        "update_token": update_token,
                        "reports": state.snapshot(),
                    }
                )
                return
            self.send_json({"error": "not found"}, 404)

        def do_POST(self) -> None:  # noqa: N802 - stdlib handler API
            path = urlparse(self.path).path
            if path != "/update":
                self.send_json({"error": "not found"}, 404)
                return
            origin = self.headers.get("Origin", "")
            if origin and not origin_matches_hub(cfg, origin):
                self.send_json({"error": "origine non autorizzata"}, 403)
                return
            supplied = self.headers.get("X-Project-Hub-Relay-Token", "")
            if not update_token or not hmac.compare_digest(supplied, update_token):
                self.send_json({"error": "token relay non valido"}, 403)
                return
            if not on_update:
                self.send_json({"error": "aggiornamento non disponibile"}, 503)
                return
            try:
                result = on_update()
            except Exception as error:
                self.send_json({"error": str(error)}, 500)
                return
            self.send_json({"ok": True, "update": result})

    return RelayHandler


def start_relay(cfg: dict[str, str], state: RelayState, intervals: dict[str, int], on_reports=None, on_update=None, update_token: str = "") -> ThreadingHTTPServer:
    bind = cfg.get("HUB_RELAY_BIND") or "127.0.0.1"
    port = int_cfg(cfg, "HUB_RELAY_PORT", DEFAULT_RELAY_PORT)
    server = ThreadingHTTPServer((bind, port), make_relay_handler(cfg, state, intervals, on_reports, on_update, update_token))
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.5}, daemon=True)
    thread.start()
    print(f"agent: relay locale su http://{bind}:{port}/reports", file=sys.stderr)
    return server


def watch(cfg: dict[str, str], server_interval: int, local_interval: int) -> None:
    state = RelayState()
    intervals = {"server": server_interval, "local": local_interval}
    scan_lock = threading.Lock()
    scan_state = {"active": False, "requested_at": 0.0, "completed_at": 0.0, "logs_at": 0.0, "event": None}

    def run_scan(include_logs: bool = False) -> None:
        try:
            now = time.time()
            with_logs = include_logs or now - float(scan_state["logs_at"]) >= LOCAL_LOG_INTERVAL
            reports = collect(cfg, include_logs=with_logs)
            state.update(reports)
            completed = time.time()
            scan_state["completed_at"] = completed
            if with_logs:
                scan_state["logs_at"] = completed
        except Exception as error:
            print(f"agent: scan failed: {error}", file=sys.stderr)
        finally:
            with scan_lock:
                scan_state["active"] = False
                scan_done = scan_state["event"]
                scan_state["event"] = None
            if scan_done is not None:
                scan_done.set()

    def request_scan():
        now = time.time()
        with scan_lock:
            if scan_state["active"]:
                return scan_state["event"]
            if now - float(scan_state["requested_at"]) < local_interval:
                return None
            scan_done = threading.Event()
            scan_state["event"] = scan_done
            scan_state["active"] = True
            scan_state["requested_at"] = now
        threading.Thread(target=run_scan, daemon=True).start()
        return scan_done

    update_token = secrets.token_urlsafe(24)
    update_lock = threading.Lock()
    update_state = {"running": False, "finished_at": 0.0}

    def request_update() -> dict:
        with update_lock:
            if update_state["running"] or time.time() - float(update_state["finished_at"]) < 15:
                raise RuntimeError("aggiornamento già in corso")
            update_state["running"] = True
        try:
            return update_agent_installation(cfg)
        finally:
            with update_lock:
                update_state["running"] = False
                update_state["finished_at"] = time.time()

    try:
        start_relay(cfg, state, intervals, request_scan, request_update, update_token)
    except OSError as error:
        print(f"agent: relay locale non avviato ({error}); continuo con i report al server", file=sys.stderr)

    next_push = 0.0
    next_log_push = 0.0
    log_interval = int_cfg(cfg, "HUB_LOG_INTERVAL", DEFAULT_LOG_INTERVAL)
    while True:
        now = time.time()
        if now >= next_push:
            try:
                include_logs = now >= next_log_push
                if now - float(scan_state["completed_at"]) < 60 and state.snapshot():
                    reports = state.snapshot()
                    if not include_logs:
                        reports = [report for report in reports if report.get("kind") != "git-log"]
                else:
                    reports = collect(cfg, include_logs=include_logs)
                    state.update(reports)
                    completed = time.time()
                    scan_state["completed_at"] = completed
                    if include_logs:
                        scan_state["logs_at"] = completed
                send_payload(cfg, reports)
                if include_logs:
                    next_log_push = now + log_interval
            except Exception as error:
                print(f"agent: report failed: {error}", file=sys.stderr)
            next_push = now + server_interval
        time.sleep(1)


def main() -> None:
    command = sys.argv[1] if len(sys.argv) > 1 else "report"
    if command in ("--version", "-V", "version"):
        print(VERSION)
        return
    cfg = load_config()
    if command == "watch":
        server_interval = int(sys.argv[2]) if len(sys.argv) > 2 else int_cfg(cfg, "HUB_SERVER_INTERVAL", DEFAULT_SERVER_INTERVAL)
        local_interval = int(sys.argv[3]) if len(sys.argv) > 3 else int_cfg(cfg, "HUB_LOCAL_INTERVAL", DEFAULT_LOCAL_INTERVAL)
        watch(cfg, server_interval, local_interval)
        return
    if command == "report":
        print(json.dumps(send(cfg), ensure_ascii=False))
        return
    sys.exit(f"Uso: {sys.argv[0]} [report|watch [secondi-server] [secondi-locali]]")


if __name__ == "__main__":
    main()
