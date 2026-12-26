#!/usr/bin/env python3
"""Project Hub relay — reports machine state and serves a local relay.

Stdlib-only, Python 3.8+. The one-shot ``report`` command remains intermittent.
The ``watch`` command keeps a loopback-only relay fresh every few seconds and
pushes the same snapshot to the hub every few minutes.

Formerly ``agent.py``: the on-disk file name and the ``project-hub-agent``
config directory remain supported for existing installations.

Configuration, in order of precedence:
  1. Environment variables: HUB_URL, HUB_TOKEN, HUB_ROOTS, AGENT_NAME,
     HUB_COMPUTER_ID, HUB_SERVER_INTERVAL, HUB_LOCAL_INTERVAL,
     HUB_LOG_INTERVAL, HUB_RELAY_BIND, HUB_RELAY_PORT
  2. KEY=VALUE file: $PROJECT_HUB_RELAY_CONFIG (or legacy
     $PROJECT_HUB_AGENT_CONFIG) or ~/.local/share/project-hub-relay/config.env
     (legacy fallback: ~/.local/share/project-hub-agent/config.env)

HUB_URL is the app entry point, e.g. https://hub.example.com/index.php
HUB_ROOTS is a comma-separated list of repository paths or parent directories to inspect.
Hub-managed project locations returned as expose_paths are persisted in
exposed-paths.json next to the configuration and scanned as exact repositories.
"""

from __future__ import annotations

import datetime as dt
import hmac
import json
import os
import re
import secrets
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

VERSION = "0.12.0"
TIMEOUT = 8
DEFAULT_SERVER_INTERVAL = 300
DEFAULT_LOCAL_INTERVAL = 3
DEFAULT_LOG_INTERVAL = 900
DEFAULT_POLL_INTERVAL = 15
LOCAL_LOG_INTERVAL = 300
RELAY_SCAN_WAIT = 0.8
DEFAULT_RELAY_PORT = 8797
EXPOSED_PATHS_FILE = "exposed-paths.json"
MAX_EXPOSED_PATHS = 200
MAX_EXPOSED_PATH_LENGTH = 4096
def _config_candidates() -> list[Path]:
    candidates = []
    for var in ("PROJECT_HUB_RELAY_CONFIG", "PROJECT_HUB_AGENT_CONFIG"):
        if os.environ.get(var):
            candidates.append(Path(os.environ[var]))
    candidates += [
        Path.home() / ".local" / "share" / "project-hub-relay" / "config.env",
        Path.home() / ".local" / "share" / "project-hub-agent" / "config.env",
    ]
    return candidates


def config_path() -> Path:
    for candidate in _config_candidates():
        if candidate.exists():
            return candidate
    return _config_candidates()[-2]
CONFIG_KEYS = (
    "HUB_URL",
    "HUB_TOKEN",
    "HUB_ROOTS",
    "AGENT_NAME",
    "HUB_COMPUTER_ID",
    "HUB_SERVER_INTERVAL",
    "HUB_LOCAL_INTERVAL",
    "HUB_LOG_INTERVAL",
    "HUB_RELAY_ORIGINS",
    "HUB_RELAY_BIND",
    "HUB_RELAY_PORT",
    "HUB_POLL_INTERVAL",
)


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def load_config() -> dict[str, str]:
    cfg: dict[str, str] = {}
    try:
        for line in config_path().read_text(encoding="utf-8").splitlines():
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
        ["git", "-c", "core.fsmonitor=false", "-c", "diff.external=", "-C", str(path), *args],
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
    modified = 0
    for entry in entries:
        name = entry[3:].split(" -> ")[-1]
        try:
            if not name.startswith(('"', '/')) and '..' not in Path(name).parts:
                modified = max(modified, (path / name).lstat().st_mtime)
        except OSError:
            pass
    additions, deletions = git_diff_stats(path)
    last_hash, subject, commit_date = "", "", ""
    try:
        last_hash, _, rest = git(path, "log", "-1", "--format=%h|%s|%cI").partition("|")
        subject, _, commit_date = rest.rpartition("|")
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
            "modified_at": dt.datetime.fromtimestamp(modified, dt.timezone.utc).isoformat() if modified else None,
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
        refs = git(path, "for-each-ref", "--format=%(objectname) %(refname:short)", "refs/heads", "refs/remotes")
        branches = {line.split(" ", 1)[1]: line.split(" ", 1)[0] for line in refs.splitlines() if " " in line}
        fmt = "--format=%H%x1f%P%x1f%cI%x1f%an%x1f%D%x1f%s"
        lines = git(path, "log", "--all", "--topo-order", "--max-count=401", fmt).splitlines()
        truncated = len(lines) > 400
        lines = lines[:400]
        # Include every branch tip even when it predates the history window.
        missing = set(branches.values()) - {line.split("\x1f",1)[0] for line in lines}
        if missing:
            lines.extend(git(path, "log", "--no-walk", fmt, *sorted(missing)).splitlines())
    except Exception:
        return None
    graph, commits = [], []
    for line in lines:
        fields = line.split("\x1f", 5)
        if len(fields) != 6:
            continue
        oid, parents, date, author, refs, subject = fields
        graph.append([oid, parents.split(), date, author, subject])
        commits.append("|".join((oid[:8], date[:10], author, refs, subject)))
    if not graph:
        return None
    return report_envelope("git-log", path, {"commits": commits[:120], "graph": graph,
                           "branches": branches, "truncated": truncated})


def configured_roots(cfg: dict[str, str]) -> list[str]:
    return [root.strip() for root in cfg.get("HUB_ROOTS", "").split(",") if root.strip()]


def exposed_paths_file() -> Path:
    return config_path().parent / EXPOSED_PATHS_FILE


def _clean_exposed_paths(paths: object) -> list[str]:
    if not isinstance(paths, list):
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for value in paths:
        if not isinstance(value, str):
            continue
        raw = value.strip()
        if (
            not raw
            or len(raw) > MAX_EXPOSED_PATH_LENGTH
            or "\0" in raw
            or any(ord(char) < 32 or ord(char) == 127 for char in raw)
        ):
            continue
        try:
            expanded = os.path.expanduser(raw)
            if not os.path.isabs(expanded):
                continue
            normalized = str(Path(expanded))
        except (OSError, RuntimeError, ValueError):
            continue
        if normalized in seen:
            continue
        seen.add(normalized)
        cleaned.append(normalized)
        if len(cleaned) >= MAX_EXPOSED_PATHS:
            break
    return cleaned


_exposed_paths_lock = threading.Lock()


def load_exposed_paths() -> list[str]:
    try:
        data = json.loads(exposed_paths_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if isinstance(data, dict):
        data = data.get("paths")
    return _clean_exposed_paths(data)


def write_exposed_paths(paths: list[str]) -> None:
    target = exposed_paths_file()
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + ".tmp")
    temporary.write_text(json.dumps({"paths": paths}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.chmod(temporary, 0o600)
    os.replace(temporary, target)


def sync_exposed_paths(paths: object) -> bool:
    desired = _clean_exposed_paths(paths)
    with _exposed_paths_lock:
        current = load_exposed_paths()
        if current == desired:
            return False
        write_exposed_paths(desired)
    added = sorted(set(desired) - set(current))
    removed = sorted(set(current) - set(desired))
    print(
        "relay: percorsi hub sincronizzati"
        + (f" (+{len(added)}: {', '.join(added)})" if added else "")
        + (f" (-{len(removed)}: {', '.join(removed)})" if removed else ""),
        file=sys.stderr,
    )
    _discovery_cache.update({"key": "", "time": 0.0, "roots": []})
    return True


def sync_exposure_from_response(response: object) -> bool:
    if not isinstance(response, dict) or "expose_paths" not in response:
        return False
    try:
        return sync_exposed_paths(response.get("expose_paths") or [])
    except Exception as error:
        print(f"relay: sync percorsi hub failed: {error}", file=sys.stderr)
        return False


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
    exposed = load_exposed_paths()
    key = repr((cfg.get("HUB_ROOTS", ""), exposed))
    now = time.time()
    if _discovery_cache["key"] == key and now - float(_discovery_cache["time"]) < DISCOVERY_TTL:
        return list(_discovery_cache["roots"])  # type: ignore[arg-type]
    roots: list[Path] = []
    seen: set[str] = set()
    sources = [(root, False) for root in configured_roots(cfg)]
    sources += [(root, True) for root in exposed]
    for root, exact in sources:
        try:
            candidates = [Path(root).expanduser()] if exact else discover_repositories(root)
        except Exception as error:
            print(f"relay: discovery failed for {root}: {error}", file=sys.stderr)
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
        print(f"relay: skip {root}: {error}", file=sys.stderr)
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


def relay_info(cfg: dict[str, str]) -> dict:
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
            f"in {config_path()} o nell'ambiente"
        )
    # Only the owner's authenticated relay-state receives this temporary key.
    # Do not mutate RelayState or include the key in local responses.
    if url.startswith(("https://", "http://localhost:", "http://127.0.0.1:")):
        key = relay_key(cfg, int(time.time()) // 600)
        reports = [dict(r, data=dict(r["data"], relay_key=key)) if r["kind"] == "heartbeat" else r for r in reports]
    payload = json.dumps({"relay": relay_info(cfg), "reports": reports}).encode("utf-8")
    separator = "&" if "?" in url else "?"
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token,
        "User-Agent": "project-hub-relay/" + VERSION,
    }
    # Nuovo nome canonico relay-report; fallback al nome legacy agent-report
    # per la transizione verso server non ancora aggiornati.
    for action in ("relay-report", "agent-report"):
        request = urllib.request.Request(
            url + separator + "api=" + action,
            data=payload,
            headers=headers,
        )
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                return json.loads(response.read() or b"{}")
        except Exception:
            if action == "agent-report":
                raise


def send(cfg: dict[str, str]) -> dict:
    return send_payload(cfg, collect(cfg, include_logs=True))


def poll_server(cfg: dict[str, str]) -> dict:
    url = cfg.get("HUB_URL", "").rstrip("/")
    token = cfg.get("HUB_TOKEN", "")
    if not url or not token:
        return {}
    request = urllib.request.Request(
        url + ("&" if "?" in url else "?") + "api=relay-poll",
        headers={
            "Accept": "application/json",
            "Authorization": "Bearer " + token,
            "User-Agent": "project-hub-relay/" + VERSION,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            payload = json.loads(response.read() or b"{}")
            return payload if isinstance(payload, dict) else {}
    except Exception:
        return {}


class RelayState:
    """Latest report for each kind+path, shared by scanner and HTTP relay."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.reports: dict[tuple[str, str], dict] = {}
        self.generated_at = ""

    def update(self, reports: list[dict]) -> None:
        with self.lock:
            # Fast scans omit logs. Retain the last graph for roots still monitored.
            paths = {r.get("path") for r in reports if r.get("kind") == "git-status"
                     and not r.get("data", {}).get("missing")}
            previous = {k:v for k,v in self.reports.items() if k[0] == "git-log" and k[1] in paths}
            previous.update({(str(r.get("kind") or ""), str(r.get("path") or "")): r for r in reports})
            self.reports = previous
            self.generated_at = utc_now()

    def snapshot(self) -> list[dict]:
        with self.lock:
            return list(self.reports.values())


def relay_key(cfg, epoch):
    token = cfg.get("HUB_TOKEN", "")
    return hmac.digest(token.encode(), f"project-hub/relay/v1/{epoch}".encode(), "sha256").hex() if token else ""


def origin_matches_hub(cfg: dict[str, str], origin: str) -> bool:
    hub = urlparse(cfg.get("HUB_URL", ""))
    if not origin or hub.scheme not in ("https", "http") or not hub.hostname:
        return False
    if origin == f"{hub.scheme}://{hub.netloc}":
        return True
    allowed = cfg.get("HUB_RELAY_ORIGINS", "").split(",")
    return bool(re.fullmatch(r"https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?", origin)
                and origin in [item.strip() for item in allowed])



def schedule_watch_restart(script: Path) -> bool:
    """Restart the watch process after the HTTP response has been flushed."""
    args = [sys.executable, str(script), "watch", *sys.argv[2:]]
    # Keep the same PID so service managers keep tracking the process.
    def restart():
        os.execv(args[0], args)
    timer = threading.Timer(1.0, restart)
    timer.daemon = True
    timer.start()
    return True


def report_update_outcome(cfg: dict[str, str], status: str, **extra) -> None:
    """Conferma di ricezione ed esito dell'aggiornamento verso la hub.

    Best-effort: un relay offline non deve fallire l'aggiornamento per questo.
    """
    try:
        envelope = {
            "kind": "update",
            "observed_at": utc_now(),
            "data": {"status": status, "version": VERSION, **extra},
        }
        send_payload(cfg, [envelope])
    except Exception as error:
        print(f"relay: esito aggiornamento non inviato ({status}): {error}", file=sys.stderr)


def apply_update_command(cfg: dict[str, str]) -> dict:
    """Conferma, scarica, applica e riporta l'esito di un comando di aggiornamento.

    Il riavvio è responsabilità del chiamante: il watch lo schedula, il report
    one-shot termina e la prossima esecuzione userà il file nuovo.
    """
    if not cfg.get("HUB_URL", "").startswith("https://"):
        report_update_outcome(cfg, "failed", error="Per aggiornare il relay serve un server HTTPS")
        raise RuntimeError("Per aggiornare il relay serve un server HTTPS")
    report_update_outcome(cfg, "received")
    try:
        result = update_relay_installation(cfg)
    except Exception as error:
        report_update_outcome(cfg, "failed", error=str(error))
        raise
    report_update_outcome(
        cfg,
        "applied" if result.get("changed") else "unchanged",
        version_before=result.get("version_before", ""),
        version_after=result.get("version_after", ""),
    )
    return result


def update_relay_installation(cfg: dict[str, str]) -> dict:
    """Download the current relay from the hub, validate it and replace the file.

    Non schedula il riavvio: i report di esito devono partire prima che il
    processo venga sostituito, quindi il riavvio lo decide il chiamante.
    """
    hub_url = cfg.get("HUB_URL", "").rstrip("/")
    if not hub_url.startswith("https://"):
        raise RuntimeError("Per aggiornare il relay serve un server HTTPS")
    script = Path(__file__).resolve()
    source = b""
    separator = "&" if "?" in hub_url else "?"
    for action in ("relay-source", "agent-source"):
        request = urllib.request.Request(
            hub_url + separator + "api=" + action,
            headers={"User-Agent": "project-hub-relay/" + VERSION},
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                if urlparse(response.geturl()).netloc != urlparse(hub_url).netloc or not response.geturl().startswith("https://"):
                    raise RuntimeError("Origine aggiornamento non autorizzata")
                candidate = response.read()
            # Un'azione sconosciuta restituisce la pagina HTML: scarta e prova il nome legacy.
            if len(candidate) >= 1000 and b'VERSION = "' in candidate:
                source = candidate
                break
        except Exception:
            if action == "agent-source":
                raise
    if not source:
        raise RuntimeError("sorgente relay non disponibile")
    if len(source) < 1000 or b'VERSION = "' not in source:
        raise RuntimeError("sorgente relay scaricato non valido")
    version = re.search(rb'^VERSION = "([0-9.]+)"', source, re.M)
    if not version or tuple(map(int, version[1].split(b"."))) < tuple(map(int, VERSION.split("."))):
        raise RuntimeError("Versione remota precedente o non valida")
    compile(source, str(script), "exec")
    current = script.read_bytes()
    changed = source != current
    if not changed:
        return {"changed": False, "version_before": VERSION, "version_after": version[1].decode(), "script": str(script)}
    backup = script.with_name(script.name + ".bak")
    backup.write_bytes(current)
    temporary = script.with_name(script.name + ".tmp")
    temporary.write_bytes(source)
    os.chmod(temporary, script.stat().st_mode & 0o777)
    os.replace(temporary, script)
    return {
        "changed": changed,
        "version_before": VERSION,
        "version_after": version[1].decode(),
        "script": str(script),
    }


def make_relay_handler(cfg: dict[str, str], state: RelayState, intervals: dict[str, int], on_reports=None, on_update=None, update_token: str = ""):
    used = {}
    proof_lock = threading.Lock()

    class RelayHandler(BaseHTTPRequestHandler):
        server_version = "ProjectHubRelay/" + VERSION

        def log_message(self, fmt: str, *args) -> None:
            print("relay: " + fmt % args, file=sys.stderr)

        def authorized(self):
            origin = self.headers.get("Origin", "")
            if not origin_matches_hub(cfg, origin):
                return False
            proof = self.headers.get("X-Project-Hub-Proof", "")
            if not re.fullmatch(r"[0-9]{10}:[a-f0-9]{32}:[a-f0-9]{64}", proof):
                return False
            stamp, nonce, mac = proof.split(":")
            now = int(time.time())
            if abs(now - int(stamp)) > 30 or not cfg.get("HUB_TOKEN"):
                return False
            message = f"{origin}\n{self.command}\n{self.path}\n{stamp}\n{nonce}".encode()
            if not any(hmac.compare_digest(mac, hmac.digest(relay_key(cfg, epoch).encode(), message, "sha256").hex())
                       for epoch in (now // 600, now // 600 - 1)):
                return False
            with proof_lock:
                for key in [k for k, expiry in used.items() if expiry < now]:
                    del used[key]
                if nonce in used:
                    return False
                used[nonce] = int(stamp) + 30
            return True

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
            if not origin_matches_hub(cfg, self.headers.get("Origin", "")):
                self.send_json({"error": "origine non autorizzata"}, 403)
                return
            self.send_response(204)
            self.cors_headers()
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Project-Hub-Relay-Token, X-Project-Hub-Proof")
            self.send_header("Access-Control-Max-Age", "600")
            if self.headers.get("Access-Control-Request-Private-Network", "").lower() == "true":
                self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802 - stdlib handler API
            if not self.authorized():
                self.send_json({"error": "accesso relay negato"}, 403)
                return
            path = self.path
            if path == "/health":
                info = relay_info(cfg)
                self.send_json({"ok": True, "relay": info, "agent": info, "time": utc_now()})
                return
            if path == "/reports":
                if on_reports:
                    try:
                        scan_done = on_reports()
                        if scan_done is not None:
                            scan_done.wait(RELAY_SCAN_WAIT)
                    except Exception as error:
                        print(f"relay: refresh trigger failed: {error}", file=sys.stderr)
                info = relay_info(cfg)
                self.send_json(
                    {
                        "ok": True,
                        "relay": info,
                        "agent": info,  # retrocompatibilità con frontend precedenti
                        "generated_at": state.generated_at,
                        "intervals": intervals,
                        "update_token": update_token,
                        "reports": state.snapshot(),
                    }
                )
                return
            self.send_json({"error": "not found"}, 404)

        def do_POST(self) -> None:  # noqa: N802 - stdlib handler API
            if not self.authorized():
                self.send_json({"error": "accesso relay negato"}, 403)
                return
            path = self.path
            if path != "/update":
                self.send_json({"error": "not found"}, 404)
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
    if bind not in ("127.0.0.1", "localhost"):
        raise OSError("relay consentito solo su loopback")
    port = int_cfg(cfg, "HUB_RELAY_PORT", DEFAULT_RELAY_PORT)
    server = ThreadingHTTPServer((bind, port), make_relay_handler(cfg, state, intervals, on_reports, on_update, update_token))
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.5}, daemon=True)
    thread.start()
    print(f"relay: relay locale su http://{bind}:{port}/reports", file=sys.stderr)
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
            print(f"relay: scan failed: {error}", file=sys.stderr)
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
            result = apply_update_command(cfg)
            # Il riavvio parte solo dopo l'invio dell'esito: apply_update_command
            # riporta applied/unchanged/failed prima di arrivare qui.
            if result.get("changed"):
                result["restart_scheduled"] = schedule_watch_restart(Path(result["script"]))
            return result
        finally:
            with update_lock:
                update_state["running"] = False
                update_state["finished_at"] = time.time()

    try:
        start_relay(cfg, state, intervals, request_scan, request_update, update_token)
    except OSError as error:
        print(f"relay: relay locale non avviato ({error}); continuo con i report al server", file=sys.stderr)

    next_push = 0.0
    next_log_push = 0.0
    next_poll = 0.0
    poll_interval = int_cfg(cfg, "HUB_POLL_INTERVAL", DEFAULT_POLL_INTERVAL)
    log_interval = int_cfg(cfg, "HUB_LOG_INTERVAL", DEFAULT_LOG_INTERVAL)
    while True:
        now = time.time()
        if now >= next_poll:
            next_poll = now + poll_interval
            try:
                poll = poll_server(cfg)
                if sync_exposure_from_response(poll):
                    scan_state["completed_at"] = 0.0
                    next_push = min(next_push, now + local_interval) if next_push else 0.0
                if poll.get("update"):
                    request_update()
            except Exception as error:
                print(f"relay: update poll failed: {error}", file=sys.stderr)
        if now >= next_push:
            follow_up_scan = False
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
                response = send_payload(cfg, reports)
                if sync_exposure_from_response(response):
                    scan_state["completed_at"] = 0.0
                    follow_up_scan = True
                if response.get("update_requested") is True:
                    try:
                        request_update()
                    except Exception as error:
                        print(f"relay: update failed: {error}", file=sys.stderr)
                if include_logs:
                    next_log_push = now + log_interval
            except Exception as error:
                print(f"relay: report failed: {error}", file=sys.stderr)
            next_push = now + (local_interval if follow_up_scan else server_interval)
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
        result = send(cfg)
        update_requested = result.get("update_requested") is True
        if sync_exposure_from_response(result):
            try:
                follow_up = send(cfg)
                follow_up["update_requested"] = update_requested or follow_up.get("update_requested") is True
                follow_up["exposure_changed"] = True
                result = follow_up
            except Exception as error:
                result["exposure_changed"] = True
                result["exposure_follow_up_error"] = str(error)
        print(json.dumps(result, ensure_ascii=False))
        # Anche i relay intermittenti onorano l'aggiornamento remoto: il file viene
        # sostituito e la prossima esecuzione userà la versione nuova (niente riavvio).
        if update_requested or result.get("update_requested") is True:
            try:
                apply_update_command(cfg)
            except Exception as error:
                print(f"relay: update failed: {error}", file=sys.stderr)
        return
    sys.exit(f"Uso: {sys.argv[0]} [report|watch [secondi-server] [secondi-locali]]")


if __name__ == "__main__":
    main()
