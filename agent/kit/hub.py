#!/usr/bin/env python3
"""Project Hub CLI — query projects, tasks, relay state and documents.

Stdlib only. JSON on stdout for easy agent consumption.

  hub status
  hub projects [--json]
  hub tasks [--project ID|NAME] [--all]
  hub state
  hub computers
  hub task add --project ID|NAME --title "..." [--priority low|medium|high] [--due YYYY-MM-DD]
  hub task update --project ID|NAME --id ID [--title ...] [--done] [--priority ...] [--due ...]
  hub task delete --project ID|NAME --id ID
  hub project add --name "..." [--description "..."] [--status active|paused|done]
                  [--provider GitHub|Gitea|Altro] [--repo-url URL]
                  [--folder PATH [--computer-id N] [--port N]]
  hub expose --project ID|NAME --folder PATH [--computer-id N] [--port N]
  hub docs --project ID|NAME
  hub doc --id ID
  hub doc-new --project ID|NAME --title "..."
  hub doc-save --id ID --file PATH | --content "..." [--base-rev N]
  hub api ACTION [key=value ...]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import hubclient


def out(payload) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def projects() -> list:
    result = hubclient.api("relay-projects")
    return result if isinstance(result, list) else []


def project_tasks(project_ref, include_done=False) -> list:
    project = hubclient.find_project(projects(), project_ref)
    tasks = project.get("tasks") or []
    rows = []
    for task in tasks:
        if not include_done and task.get("done"):
            continue
        rows.append({**task, "project_id": project.get("id"), "project": project.get("name")})
    return rows


def cmd_status(_args) -> None:
    out(hubclient.api("relay-whoami"))


def cmd_projects(args) -> None:
    rows = projects()
    if args.open_only:
        rows = [p for p in rows if any(not t.get("done") for t in p.get("tasks") or [])]
    out(rows)


def cmd_tasks(args) -> None:
    if args.project:
        out(project_tasks(args.project, include_done=args.all))
        return
    rows = []
    for project in projects():
        for task in project.get("tasks") or []:
            if args.all or not task.get("done"):
                rows.append({**task, "project_id": project.get("id"), "project": project.get("name")})
    rows.sort(key=lambda t: (bool(t.get("done")), str(t.get("due_date") or "9999"), str(t.get("title"))))
    out(rows)


def cmd_state(_args) -> None:
    out(hubclient.api("relay-state"))


def cmd_computers(_args) -> None:
    out(hubclient.api("relay-computers"))


def _task_payload(args, existing=None) -> dict:
    payload = {"project_id": args.project_id}
    if getattr(args, "id", None):
        payload["id"] = args.id
    payload["title"] = args.title if getattr(args, "title", None) else (existing or {}).get("title", "")
    if not payload["title"]:
        raise hubclient.HubError("title mancante")
    payload["done"] = 1 if getattr(args, "done", False) else int(bool((existing or {}).get("done")))
    payload["priority"] = getattr(args, "priority", None) or (existing or {}).get("priority") or "medium"
    payload["due_date"] = getattr(args, "due", None) if getattr(args, "due", None) is not None else (existing or {}).get("due_date", "")
    return payload


def cmd_task_add(args) -> None:
    project = hubclient.find_project(projects(), args.project)
    args.project_id = project["id"]
    out(hubclient.api("relay-task", _task_payload(args), method="POST"))


def cmd_task_update(args) -> None:
    project = hubclient.find_project(projects(), args.project)
    existing = next((t for t in project.get("tasks") or [] if int(t.get("id", 0)) == int(args.id)), None)
    if existing is None:
        raise hubclient.HubError(f"Task {args.id} non trovato nel progetto '{project.get('name')}'")
    args.project_id = project["id"]
    args.title = args.title if args.title is not None else None
    out(hubclient.api("relay-task", _task_payload(args, existing), method="POST"))


def cmd_task_delete(args) -> None:
    project = hubclient.find_project(projects(), args.project)
    out(hubclient.api("relay-task-delete", {"project_id": project["id"], "id": args.id}, method="POST"))


def cmd_project_add(args) -> None:
    payload = {"name": args.name}
    for key, value in [
        ("description", args.description),
        ("status", args.status),
        ("provider", args.provider),
        ("repo_url", args.repo_url),
    ]:
        if value:
            payload[key] = value
    if args.folder:
        payload["folder"] = args.folder
        if args.computer_id is not None:
            payload["computer_id"] = args.computer_id
        if args.port is not None:
            payload["port"] = args.port
    out(hubclient.api("relay-project-create", payload, method="POST"))


def cmd_expose(args) -> None:
    project = hubclient.find_project(projects(), args.project)
    payload = {"project_id": project["id"], "folder": args.folder}
    if args.computer_id is not None:
        payload["computer_id"] = args.computer_id
    if args.port is not None:
        payload["port"] = args.port
    out(hubclient.api("relay-expose", payload, method="POST"))


def cmd_docs(args) -> None:
    project = hubclient.find_project(projects(), args.project)
    out(hubclient.api("relay-documents", {"project_id": project["id"]}))


def cmd_doc(args) -> None:
    out(hubclient.api("relay-document", {"document_id": args.id}))


def cmd_doc_new(args) -> None:
    project = hubclient.find_project(projects(), args.project)
    out(hubclient.api("relay-document-create", {"project_id": project["id"], "title": args.title}, method="POST"))


def cmd_doc_save(args) -> None:
    if args.file:
        content = Path(args.file).read_text(encoding="utf-8")
    else:
        content = args.content or ""
    payload = {"document_id": args.id, "content": content}
    if args.base_rev is not None:
        payload["base_rev"] = args.base_rev
    out(hubclient.api("relay-document-save", payload, method="POST"))


def cmd_api(args) -> None:
    params = {}
    for pair in args.params:
        key, _, value = pair.partition("=")
        params[key] = value
    method = "POST" if args.post or params else "GET"
    out(hubclient.api(args.action, params, method=method))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="hub", description="Project Hub CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status", help="identità e computer associato").set_defaults(func=cmd_status)

    p = sub.add_parser("projects", help="elenco progetti")
    p.add_argument("--open-only", action="store_true")
    p.set_defaults(func=cmd_projects)

    p = sub.add_parser("tasks", help="task aperti (o tutti con --all)")
    p.add_argument("--project")
    p.add_argument("--all", action="store_true")
    p.set_defaults(func=cmd_tasks)

    sub.add_parser("state", help="ultimo stato riportato dai relay").set_defaults(func=cmd_state)
    sub.add_parser("computers", help="macchine registrate").set_defaults(func=cmd_computers)

    p = sub.add_parser("task", help="gestione task")
    task_sub = p.add_subparsers(dest="task_command", required=True)

    p = task_sub.add_parser("add")
    p.add_argument("--project", required=True)
    p.add_argument("--title", required=True)
    p.add_argument("--priority", choices=["low", "medium", "high"])
    p.add_argument("--due")
    p.set_defaults(func=cmd_task_add)

    p = task_sub.add_parser("update")
    p.add_argument("--project", required=True)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--title")
    p.add_argument("--done", action="store_true")
    p.add_argument("--priority", choices=["low", "medium", "high"])
    p.add_argument("--due")
    p.set_defaults(func=cmd_task_update)

    p = task_sub.add_parser("delete")
    p.add_argument("--project", required=True)
    p.add_argument("--id", type=int, required=True)
    p.set_defaults(func=cmd_task_delete)

    p = sub.add_parser("project", help="gestione progetti")
    project_sub = p.add_subparsers(dest="project_command", required=True)

    p = project_sub.add_parser("add", help="crea un progetto")
    p.add_argument("--name", required=True)
    p.add_argument("--description")
    p.add_argument("--status")
    p.add_argument("--provider")
    p.add_argument("--repo-url")
    p.add_argument("--computer-id", type=int)
    p.add_argument("--folder")
    p.add_argument("--port", type=int)
    p.set_defaults(func=cmd_project_add)

    p = sub.add_parser("expose", help="associa un percorso e lo espone tramite il relay")
    p.add_argument("--project", required=True)
    p.add_argument("--folder", required=True)
    p.add_argument("--computer-id", type=int)
    p.add_argument("--port", type=int)
    p.set_defaults(func=cmd_expose)

    p = sub.add_parser("docs", help="documenti di un progetto")
    p.add_argument("--project", required=True)
    p.set_defaults(func=cmd_docs)

    p = sub.add_parser("doc", help="contenuto di un documento")
    p.add_argument("--id", type=int, required=True)
    p.set_defaults(func=cmd_doc)

    p = sub.add_parser("doc-new", help="crea un documento")
    p.add_argument("--project", required=True)
    p.add_argument("--title", required=True)
    p.set_defaults(func=cmd_doc_new)

    p = sub.add_parser("doc-save", help="salva contenuto documento")
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--file")
    p.add_argument("--content")
    p.add_argument("--base-rev", type=int)
    p.set_defaults(func=cmd_doc_save)

    p = sub.add_parser("api", help="chiama una qualsiasi azione relay-*")
    p.add_argument("action")
    p.add_argument("params", nargs="*")
    p.add_argument("--post", action="store_true")
    p.set_defaults(func=cmd_api)
    return parser


def main() -> None:
    args = build_parser().parse_args()
    try:
        args.func(args)
    except hubclient.HubError as error:
        print(f"hub: {error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
