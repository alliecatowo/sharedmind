"""Verify project-only invites between two new, disconnected staging accounts.

Run with python3 scripts/test-project-invite-staging.py and a Wrangler identity
with access to sharedmind-staging. Only bootstrap and teardown use staging D1.
The checks use real website sessions and the standalone MCP endpoint. Secrets
stay in memory. The two temporary sessions expire after fifteen minutes.
"""

from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
from http.cookiejar import Cookie
from urllib.parse import urlsplit
import json
from pathlib import Path
import re
import runpy
import secrets
import shutil
import subprocess
import sys
from uuid import uuid4

helpers = runpy.run_path(str(Path(__file__).with_name("test-projects-staging.py")))
Client, call, check, project_rpc = (helpers[name] for name in ("Client", "call", "check", "project_rpc"))
ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "apps/api/wrangler.json"
SITE = "https://sharedmind-staging.alliecatowo.workers.dev"
DB_ID = "a5cc7344-e94c-4e4a-822e-2c0b6f9a78b0"


def fixture_sql(sql):
    """Use --command so D1 returns the selected rows, not an import receipt."""
    executable = ROOT / "apps/api/node_modules/.bin/wrangler"
    binary = str(executable) if executable.is_file() else shutil.which("wrangler")
    check(binary, "Install the repo dependencies or put Wrangler on PATH.")
    result = subprocess.run(
        [binary, "d1", "execute", "DB", "--env", "staging", "--remote", "--json",
         "--config", str(CONFIG), "--command", sql],
        capture_output=True, text=True, cwd=ROOT, timeout=90,
    )
    check(result.returncode == 0, "Staging D1 fixture operation failed.")
    rows = json.loads(result.stdout)
    check(isinstance(rows, list) and all(row.get("success") for row in rows), "Staging D1 rejected a fixture operation.")
    return rows


@dataclass
class Principal:
    user_id: str
    username: str
    cookie: str

    def client(self):
        client = Client()
        client.cookies.set_cookie(Cookie(
            version=0, name="__Host-sharedmind", value=self.cookie, port=None, port_specified=False,
            domain=urlsplit(SITE).hostname, domain_specified=False, domain_initial_dot=False,
            path="/", path_specified=True, secure=True, expires=None, discard=True,
            comment=None, comment_url=None, rest={"HttpOnly": None}, rfc2109=False,
        ))
        return client

    def insert(self):
        # Only generated fixture identifiers and the digest reach D1.
        digest = sha256(self.cookie.encode()).hexdigest()
        return (
            f"INSERT INTO auth_user(id,username) VALUES ('{self.user_id}','{self.username}');"
            f"INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES "
            f"('{uuid4()}','{self.user_id}','{digest}',unixepoch()+900);"
        )

    def selector(self):
        return f"(id='{self.user_id}' AND username='{self.username}')"


@contextmanager
def fresh_accounts():
    staging = json.loads(CONFIG.read_text())["env"]["staging"]
    check(helpers["SITE"] == SITE == staging["vars"]["ORIGIN"], "Unexpected HTTP host.")
    check(staging["vars"]["ENVIRONMENT"] == "staging" and any(
        b["binding"] == "DB" and b["database_name"] == "sharedmind-staging" and b["database_id"] == DB_ID
        for b in staging["d1_databases"]
    ), "Unexpected staging database binding.")

    pair = [Principal(str(uuid4()), f"invite_{role}_{uuid4().hex[:10]}", secrets.token_urlsafe(32))
            for role in ("owner", "guest")]
    where = " OR ".join(p.selector() for p in pair)
    # Mark before provisioning: a partial batch or lost response still needs cleanup.
    try:
        fixture_sql(" ".join(p.insert() for p in pair))
        clients = []
        for p in pair:
            client = p.client()
            me = call(client, "/api/auth/session")["user"]
            check(me == {"id": p.user_id, "username": p.username}, "Unexpected website session.")
            call(client, "/api/profile", {"handle": p.username, "displayName": "Synthetic invitation tester"}, method="PUT")
            clients.append(client)
        yield clients
    finally:
        result = fixture_sql(f"DELETE FROM auth_user WHERE {where}; SELECT COUNT(*) AS remaining FROM auth_user WHERE {where};")
        check(result[-1]["results"] == [{"remaining": 0}], "Temporary accounts were not cleaned up.")
        print("Removed the two temporary accounts and their fixture data from staging.", flush=True)


def disconnected(*clients):
    for c in clients:
        check(call(c, "/api/connections")["connections"] == [], "A project invitation created a personal connection.")


def verify(owner, guest, workspace_issuer=None):
    run = uuid4().hex
    public_text = "Use the fictional lighthouse door " + run[:6] + "."
    private_text = "Private synthetic archive " + run
    project = call(owner, "/api/projects", {"title": "Fictional lighthouse " + run[:8], "idempotencyKey": run + "-project"})["project"]
    pid = project["id"]
    path = "/api/projects/" + pid
    link_path = path + "/invite-links"
    review_path = "/api/project-invitations/preview"
    accept_path = "/api/project-invitations/accept"
    first_entry = call(owner, path + "/entries", {"kind": "decision", "text": public_text, "idempotencyKey": run + "-decision"})["entryId"]
    other = call(owner, "/api/projects", {"title": private_text, "idempotencyKey": run + "-other"})["project"]
    note = call(owner, "/api/memories", {"title": "Private fixture", "text": private_text,
        "source": {"kind": "import", "label": "synthetic", "reference": "fixture"}, "idempotencyKey": run + "-memory"})["memory"]
    check(not note["assistantAccess"] and not note["sharedConnectionIds"], "Source note must be private.")
    disconnected(owner, guest)
    check(call(guest, "/api/projects") == {"projects": [], "invitations": []}, "Fresh guest already has project access.")
    call(guest, path, expected=(404,))

    def issue(key, **destination):
        body = {"role": "viewer", "days": 1, "idempotencyKey": run + key, **destination}
        link = workspace_issuer(owner, guest, pid, body) if workspace_issuer else call(owner, link_path, body)
        check(link["role"] == "viewer" and re.fullmatch(r"smpi_[A-Za-z0-9_-]{43}", link["token"]),
              "Staging did not issue a viewer invitation.")
        return link

    revoked = issue("-revoke")
    call(owner, link_path + "/" + revoked["id"], method="DELETE")
    for action in (review_path, accept_path):
        call(guest, action, {"token": revoked["token"]}, expected=(404,))
    link = issue("-accept", entryId=first_entry)
    token = {"token": link["token"]}
    call(owner, link_path, {"role": "viewer", "days": 1, "idempotencyKey": run + "-accept"}, expected=(409,))
    listed = call(owner, link_path)["links"]
    check(len(listed) == 1 and listed[0]["id"] == link["id"] and link["token"] not in json.dumps(listed),
          "Outstanding link metadata exposed a secret or an unexpected invitation.")
    call(Client(), review_path, token, expected=(401,))
    call(Client(), accept_path, token, expected=(401,))
    call(owner, accept_path, token, expected=(404,))
    for _ in range(2):
        preview = call(guest, review_path, token)
        check(set(preview) == {"projectId", "title", "owner", "role", "expiresAt"}
              and preview["projectId"] == pid and preview["title"] == project["title"] and preview["role"] == "viewer"
              and preview["owner"] == project["owner"] and preview["expiresAt"] == link["expiresAt"],
              "Invitation preview did not match the limited project metadata.")
        check(public_text not in json.dumps(preview) and private_text not in json.dumps(preview), "Preview exposed wording.")
    check(call(guest, "/api/projects") == {"projects": [], "invitations": []}, "Preview granted membership.")
    call(guest, path + "/handoff", expected=(404,))
    guest_id = call(guest, "/api/auth/session")["user"]["id"]
    mismatch = call(guest, accept_path, {**token, "expectedUserId": str(uuid4())}, expected=(409,))
    check(mismatch["error"]["code"] == "invitation_account_changed", "Changed accounts could accept the previous review.")
    check(call(guest, accept_path, {**token, "expectedUserId": guest_id}) == {"projectId": pid, "entryId": first_entry},
          "Acceptance did not return the intended project and source.")
    for action in (review_path, accept_path):
        call(guest, action, token, expected=(404,))
    check(call(owner, link_path)["links"] == [], "Consumed invitation still appears active.")
    visible = call(guest, "/api/projects")["projects"]
    check([(p["id"], p["role"]) for p in visible] == [(pid, "viewer")], "Guest gained unexpected project access.")
    disconnected(owner, guest)
    print("Verified a disconnected guest could preview, explicitly accept once, and read only the invited project.", flush=True)

    call(guest, "/api/projects/" + other["id"] + "/handoff", expected=(404,))
    call(guest, "/api/memories/" + note["id"], expected=(404,))
    update = {"kind": "task", "text": "Bring the fictional brass lamp.", "idempotencyKey": run + "-guest-task"}
    call(guest, path + "/entries", update, expected=(403,))
    call(guest, link_path, expected=(403, 404))
    call(guest, link_path, {"role": "editor", "days": 1, "idempotencyKey": run + "-forbidden"}, expected=(403, 404))
    members = call(owner, path)["members"]
    check(len(members) == 1 and members[0]["state"] == "active" and members[0]["role"] == "viewer",
          "Project-only member is missing from the owner roster.")
    member = path + "/members/" + members[0]["id"]
    call(owner, member, {"role": "editor"}, method="PATCH")
    call(guest, link_path, expected=(403, 404))
    entry = call(guest, path + "/entries", update)
    check(call(guest, path + "/entries", update) == entry, "Retry duplicated the guest contribution.")
    reader = call(guest, path + "/readers", {"client": "other", "days": 1})
    ctx = {"name": "get_project_context", "arguments": {}}
    raw = project_rpc(Client(), reader["secret"], "tools/call", ctx)["result"]
    handoff = raw["structuredContent"]
    check(handoff["projectId"] == pid and handoff["role"] == "viewer" and handoff["revision"] == entry["revision"]
          and {e["text"] for e in handoff["entries"]} == {public_text, update["text"]},
          "Independent reader did not retrieve the authorized shared entries.")
    serialized = json.dumps(raw)
    check(all(v not in serialized for v in [private_text, note["id"], other["id"], link["token"]]),
          "Project handoff exposed private context or an invitation secret.")
    call(owner, member, method="DELETE")
    call(guest, path + "/handoff", expected=(404,))
    project_rpc(Client(), reader["secret"], "tools/call", ctx, denied=True)
    call(guest, accept_path, token, expected=(404,))
    check(call(guest, "/api/projects")["projects"] == [], "Removed guest retained a project listing.")
    disconnected(owner, guest)
    print("Verified viewer restrictions, editor promotion, private context isolation, guest removal and reader revocation.", flush=True)


if __name__ == "__main__":
    try:
        with fresh_accounts() as pair:
            verify(*pair)
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        # Unexpected responses and subprocess diagnostics can contain sensitive metadata.
        print("Invite staging check failed:", str(error) if isinstance(error, RuntimeError) else type(error).__name__, file=sys.stderr)
        sys.exit(1)
