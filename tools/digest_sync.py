"""Fixed owner operations for the Windows digest service. GitHub CLI owns authentication."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import threading

GH = Path(r"C:\Program Files\GitHub CLI\gh.exe") if os.name == "nt" else "gh"
OWNER = 203160330
REPO = "Wakin-Leo/3701-lecy-forever"
FILES = {"favs": "user/favorites.json", "highlights": "user/highlights.json",
         "read": "user/read.json", "notes": "notes/摘要笔记.md", "journals": "journals.json"}
MESSAGES = {"favs": "fav: update", "read": "read: update",
            "highlights": "note: sync highlights and Markdown", "journals": "journals: update watchlist"}
WRITE_LOCK = threading.Lock()
QUERY = """
query {
  viewer { databaseId }
  repository(owner:"Wakin-Leo", name:"3701-lecy-forever") {
    viewerPermission
    ref(qualifiedName:"refs/heads/main") {
      target { oid ... on Commit {
        %s
      }}
    }
  }
}"""
MUTATION = """
mutation Save($input:CreateCommitOnBranchInput!) {
  createCommitOnBranch(input:$input) {
    commit { oid %s }
  }
}"""


class Conflict(Exception):
    pass


def graphql(query, variables=None):
    env = {k: v for k, v in os.environ.items()
           if k.upper() not in {"GH_TOKEN", "GITHUB_TOKEN", "GH_DEBUG", "OPENAI_API_KEY"}}
    env.update(GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1")
    # No shell, token export, or command-line content. Never echo GitHub errors or private files.
    result = subprocess.run([str(GH), "api", "--hostname", "github.com", "graphql", "--input", "-"],
                            input=json.dumps({"query": query, "variables": variables or {}}).encode(),
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30, env=env,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode:
        raise OSError("GitHub request failed")
    doc = json.loads(result.stdout)
    if doc.get("errors") or not doc.get("data"):
        raise OSError("GitHub response unavailable")
    return doc["data"]


def fields(keys, text=False):
    return "\n".join('%s:file(path:"%s"){object{... on Blob{oid %s}}}' %
                     (k, FILES[k], 'text isTruncated' if text and k != 'notes' else '') for k in keys)


def read(keys, text=False):
    data = graphql(QUERY % fields(keys, text))
    repo = data["repository"]
    if data["viewer"]["databaseId"] != OWNER or repo["viewerPermission"] not in ("ADMIN", "MAINTAIN", "WRITE"):
        raise PermissionError
    return repo["ref"]["target"]


def revisions(head, keys):
    return {k: head[k]["object"]["oid"] for k in keys}


def snapshot():
    head = read(FILES, True)
    result = {"versions": revisions(head, FILES)}
    for key in FILES:
        if key == "notes":
            continue
        blob = head[key]["object"]
        if blob["isTruncated"] or not blob["text"]:
            raise OSError("Missing personal data")
        result[key] = json.loads(blob["text"])
        validate(key, result[key])
    return result


def validate(key, data):
    if key == "notes":
        if not isinstance(data, str) or not data.startswith("# 摘要笔记\n"):
            raise ValueError
        return
    if not isinstance(data, dict):
        raise ValueError
    if key == "journals":
        items = data.get("journals")
        if not isinstance(items, list) or not items or len(items) > 500:
            raise ValueError
        seen = set()
        for j in items:
            if not isinstance(j, dict) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,90}", j.get("slug", "")):
                raise ValueError
            if j["slug"] in seen or not isinstance(j.get("name"), str) or not j["name"].strip():
                raise ValueError
            seen.add(j["slug"])
            if not isinstance(j.get("issns"), list) or not j["issns"] or not all(
                    re.fullmatch(r"\d{4}-\d{3}[\dXx]", s) for s in j["issns"]):
                raise ValueError
        return
    items = data.get("items")
    if not isinstance(items, list):
        raise ValueError
    if key == "read":
        if not all(isinstance(i, str) and i for i in items):
            raise ValueError
        return
    if key == "favs" and (not isinstance(data.get("categories"), list) or
                         not all(isinstance(i, str) for i in data["categories"])):
        raise ValueError
    if not all(isinstance(i, dict) and isinstance(i.get("doi"), str) and i["doi"] and
               isinstance(i.get("cat" if key == "favs" else "text"), str) for i in items):
        raise ValueError


def save(req):
    key = req.get("kind")
    if key not in MESSAGES:
        raise ValueError
    keys = [key, "notes"] if key == "highlights" else [key]
    if set(req) != set(keys) | {"kind", "versions"} or set(req["versions"]) != set(keys):
        raise ValueError
    additions = []
    for k in keys:
        validate(k, req[k])
        value = req[k] if k == "notes" else json.dumps(req[k], indent=2, ensure_ascii=False)
        additions.append({"path": FILES[k], "contents": base64.b64encode(value.encode()).decode()})
    with WRITE_LOCK:
        head = read(keys)
        if revisions(head, keys) != req["versions"]:
            raise Conflict
        # One optimistic commit, including both representations of a highlight.
        payload = {"branch": {"repositoryNameWithOwner": REPO, "branchName": "main"},
                   "expectedHeadOid": head["oid"], "message": {"headline": MESSAGES[key]},
                   "fileChanges": {"additions": additions}}
        result = graphql(MUTATION % fields(keys), {"input": payload})
        return {"versions": revisions(result["createCommitOnBranch"]["commit"], keys)}
