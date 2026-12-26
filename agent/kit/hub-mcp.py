#!/usr/bin/env python3
"""Project Hub MCP server — stdio transport, JSON-RPC 2.0, stdlib only.

Exposes the hub bearer API (relay-*) as MCP tools so any MCP-capable agent
(Devin, Claude Code, Cursor, Windsurf, ...) can read projects/tasks/relay
state and manage tasks and documents.

Configuration comes from hubclient.load_config(): HUB_URL/HUB_TOKEN env vars,
~/.local/share/project-hub-kit/kit.env, or the relay config.env.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import hubclient

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "project-hub", "version": "1.1.0"}


def _text(payload) -> dict:
    return {"content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False, indent=2)}]}


def _error(message: str) -> dict:
    return {"content": [{"type": "text", "text": message}], "isError": True}


def _projects() -> list:
    result = hubclient.api("relay-projects")
    return result if isinstance(result, list) else []


def _project_ref(params: dict) -> dict:
    ref = params.get("project") or params.get("project_id")
    if ref in (None, ""):
        raise hubclient.HubError("parametro 'project' (id o nome) obbligatorio")
    return hubclient.find_project(_projects(), ref)


def _tasks(params: dict) -> list:
    project_filter = params.get("project") or params.get("project_id")
    include_done = bool(params.get("include_done"))
    only_id = None
    if project_filter not in (None, ""):
        only_id = int(_project_ref({"project": project_filter})["id"])
    rows = []
    for project in _projects():
        if only_id is not None and int(project.get("id", 0)) != only_id:
            continue
        for task in project.get("tasks") or []:
            if include_done or not task.get("done"):
                rows.append({**task, "project_id": project.get("id"), "project": project.get("name")})
    return rows


def _update_task(params: dict) -> dict:
    project = _project_ref(params)
    task_id = params.get("task_id") or params.get("id")
    existing = next((t for t in project.get("tasks") or [] if int(t.get("id", 0)) == int(task_id)), None)
    if existing is None:
        raise hubclient.HubError(f"task {task_id} non trovato nel progetto '{project.get('name')}'")
    payload = {
        "project_id": project["id"],
        "id": int(task_id),
        "title": params.get("title") or existing.get("title", ""),
        "done": int(bool(params.get("done", bool(existing.get("done"))))),
        "priority": params.get("priority") or existing.get("priority") or "medium",
        "due_date": params.get("due_date", existing.get("due_date", "")),
    }
    if "done" in params:
        payload["done"] = 1 if params["done"] else 0
    return hubclient.api("relay-task", payload, method="POST")


TOOLS = [
    {
        "name": "hub_status",
        "description": "Identità configurata e computer associato al token.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "hub_projects",
        "description": "Tutti i progetti visibili: nome, stato, description, repo_url, locations (computer+folder), links, tasks.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "hub_create_project",
        "description": "Crea un progetto (il token diventa proprietario). Opzionale: description, status, provider, repo_url e una location (folder assoluto, port, computer_id; senza computer_id usa la macchina del token).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "description": {"type": "string"},
                "status": {"type": "string"},
                "provider": {"type": "string"},
                "repo_url": {"type": "string"},
                "computer_id": {"type": "integer"},
                "folder": {"type": "string"},
                "port": {"type": "integer"},
            },
            "required": ["name"],
        },
    },
    {
        "name": "hub_expose_path",
        "description": "Associa un percorso assoluto a un progetto e lo fa esporre dal relay della macchina. Senza computer_id usa la macchina del token.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": ["string", "integer"], "description": "id o nome progetto"},
                "folder": {"type": "string", "description": "percorso assoluto del repository"},
                "computer_id": {"type": "integer"},
                "port": {"type": "integer"},
            },
            "required": ["project", "folder"],
        },
    },
    {
        "name": "hub_tasks",
        "description": "Task dei progetti. Filtra per project (id o nome) e include_done per vedere anche quelli completati.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": ["string", "integer"], "description": "id o nome progetto"},
                "include_done": {"type": "boolean"},
            },
        },
    },
    {
        "name": "hub_relay_state",
        "description": "Ultimo stato riportato dai relay (git-status, git-log, heartbeat) per computer e path.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "hub_computers",
        "description": "Macchine registrate con ultimo accesso e stato relay.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "hub_add_task",
        "description": "Crea un task su un progetto (richiede ruolo editor/owner).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": ["string", "integer"]},
                "title": {"type": "string"},
                "priority": {"type": "string", "enum": ["low", "medium", "high"]},
                "due_date": {"type": "string", "description": "YYYY-MM-DD"},
            },
            "required": ["project", "title"],
        },
    },
    {
        "name": "hub_update_task",
        "description": "Aggiorna un task: titolo, priorità, scadenza, done.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": ["string", "integer"]},
                "task_id": {"type": "integer"},
                "title": {"type": "string"},
                "priority": {"type": "string", "enum": ["low", "medium", "high"]},
                "due_date": {"type": "string"},
                "done": {"type": "boolean"},
            },
            "required": ["project", "task_id"],
        },
    },
    {
        "name": "hub_delete_task",
        "description": "Elimina un task da un progetto.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": ["string", "integer"]},
                "task_id": {"type": "integer"},
            },
            "required": ["project", "task_id"],
        },
    },
    {
        "name": "hub_documents",
        "description": "Documenti versionati di un progetto.",
        "inputSchema": {
            "type": "object",
            "properties": {"project": {"type": ["string", "integer"]}},
            "required": ["project"],
        },
    },
    {
        "name": "hub_document",
        "description": "Legge un documento: contenuto markdown corrente, revisione, versioni.",
        "inputSchema": {
            "type": "object",
            "properties": {"document_id": {"type": "integer"}},
            "required": ["document_id"],
        },
    },
    {
        "name": "hub_create_document",
        "description": "Crea un documento markdown su un progetto.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": ["string", "integer"]},
                "title": {"type": "string"},
            },
            "required": ["project", "title"],
        },
    },
    {
        "name": "hub_save_document",
        "description": "Salva il contenuto di un documento (markdown). Usa base_rev per evitare conflitti di versione.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "document_id": {"type": "integer"},
                "content": {"type": "string"},
                "base_rev": {"type": "integer"},
            },
            "required": ["document_id", "content"],
        },
    },
]


def call_tool(name: str, args: dict) -> dict:
    try:
        if name == "hub_status":
            return _text(hubclient.api("relay-whoami"))
        if name == "hub_projects":
            return _text(_projects())
        if name == "hub_create_project":
            args = args or {}
            payload = {"name": args["name"]}
            for key in ("description", "status", "provider", "repo_url", "folder"):
                if args.get(key):
                    payload[key] = args[key]
            if args.get("computer_id") is not None:
                payload["computer_id"] = int(args["computer_id"])
            if args.get("port") is not None:
                payload["port"] = int(args["port"])
            return _text(hubclient.api("relay-project-create", payload, method="POST"))
        if name == "hub_expose_path":
            args = args or {}
            project = _project_ref(args)
            payload = {"project_id": project["id"], "folder": args["folder"]}
            if args.get("computer_id") is not None:
                payload["computer_id"] = int(args["computer_id"])
            if args.get("port") is not None:
                payload["port"] = int(args["port"])
            return _text(hubclient.api("relay-expose", payload, method="POST"))
        if name == "hub_tasks":
            return _text(_tasks(args or {}))
        if name == "hub_relay_state":
            return _text(hubclient.api("relay-state"))
        if name == "hub_computers":
            return _text(hubclient.api("relay-computers"))
        if name == "hub_add_task":
            project = _project_ref(args or {})
            return _text(hubclient.api("relay-task", {
                "project_id": project["id"],
                "title": args["title"],
                "priority": args.get("priority") or "medium",
                "due_date": args.get("due_date") or "",
            }, method="POST"))
        if name == "hub_update_task":
            return _text(_update_task(args or {}))
        if name == "hub_delete_task":
            project = _project_ref(args or {})
            task_id = (args or {}).get("task_id") or (args or {}).get("id")
            return _text(hubclient.api("relay-task-delete", {
                "project_id": project["id"], "id": int(task_id),
            }, method="POST"))
        if name == "hub_documents":
            project = _project_ref(args or {})
            return _text(hubclient.api("relay-documents", {"project_id": project["id"]}))
        if name == "hub_document":
            return _text(hubclient.api("relay-document", {"document_id": int((args or {})["document_id"])}))
        if name == "hub_create_document":
            project = _project_ref(args or {})
            return _text(hubclient.api("relay-document-create", {
                "project_id": project["id"], "title": args["title"],
            }, method="POST"))
        if name == "hub_save_document":
            payload = {"document_id": int((args or {})["document_id"]), "content": (args or {})["content"]}
            if (args or {}).get("base_rev") is not None:
                payload["base_rev"] = int(args["base_rev"])
            return _text(hubclient.api("relay-document-save", payload, method="POST"))
        return _error(f"tool sconosciuto: {name}")
    except hubclient.HubError as error:
        return _error(str(error))
    except Exception as error:  # noqa: BLE001 - surface any failure to the agent
        return _error(f"errore: {error}")


def handle(message: dict) -> dict | None:
    method = message.get("method")
    request_id = message.get("id")
    if method is None or request_id is None:
        return None  # notification
    params = message.get("params") or {}
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "protocolVersion": params.get("protocolVersion") or PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": SERVER_INFO,
            },
        }
    if method == "ping":
        return {"jsonrpc": "2.0", "id": request_id, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": request_id, "result": {"tools": TOOLS}}
    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") or {}
        return {"jsonrpc": "2.0", "id": request_id, "result": call_tool(name, args)}
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": -32601, "message": f"metodo non supportato: {method}"},
    }


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        response = handle(message)
        if response is not None:
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
