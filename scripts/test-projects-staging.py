"""Check shared project consent, collaboration and a standalone read-only MCP client.

Run with python3 scripts/test-projects-staging.py. Uses the isolated staging
host and dedicated probe credentials configured for scripts/test-staging.py.
Prints check results; all reader keys and login cookies stay in process memory.
"""

from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import runpy
import sys
from uuid import uuid4

protocol = runpy.run_path(str(Path(__file__).with_name("test-staging.py")))
Client, ROOT, SITE = (protocol[name] for name in ("Client", "ROOT", "SITE"))


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def call(client, path, data=None, *, method=None, expected=(200, 201), headers=None):
    try:
        return client.request(path, data, method=method, expected=expected, headers=headers)[1]
    except RuntimeError as error:
        # The shared Client adds an upstream body excerpt. Keep credentials
        # and returned data out of assertion failures, including malformed replies.
        status = re.search(r" returned (\d{3}):", str(error))
        raise RuntimeError(f"{method or ('POST' if data is not None else 'GET')} {path}: "
                           + (f"HTTP {status[1]}" if status else "request failed")) from None


def project_rpc(client, secret, method, params=None, *, denied=False):
    body = {"jsonrpc": "2.0", "id": 1, "method": method}
    if params is not None:
        body["params"] = params
    return call(client, "/project-mcp", body, expected=(401,) if denied else (200,), headers={
        "Authorization": "Bearer " + secret,
        "Accept": "application/json, text/event-stream",
    })


def verify(owner, peer):
    run_id = uuid4().hex
    peer_profile = call(peer, "/api/profile")["profile"]
    connections = call(owner, "/api/connections")["connections"]
    conn = next((c for c in connections if c["state"] == "active" and c["agentId"] == peer_profile["agentId"]), None)
    with ExitStack() as cleanup:
        if not conn:
            code = call(owner, "/api/invitations", {"idempotencyKey": run_id + "-connection"})["invitation"]["code"]
            preview = call(peer, "/api/invitations/preview", {"code": code})
            conn = call(peer, "/api/invitations/accept", {
                "code": code, "expectedInviter": preview["inviter"], "expectedUserId": peer_profile["userId"],
            })["connection"]
            cleanup.callback(call, owner, "/api/connections/" + conn["id"] + "/revoke", {})

        private_marker = "Synthetic vault-only staging note " + run_id
        excerpt = "Reserve one fictional calibration room."
        note = call(owner, "/api/memories", {
            "title": "Synthetic private fixture",
            "text": private_marker + "\n" + excerpt,
            "source": {"kind": "import", "label": "staging probe", "reference": "synthetic"},
            "idempotencyKey": run_id + "-memory",
        })["memory"]
        cleanup.callback(call, owner, "/api/memories/" + note["id"], method="DELETE")
        check(not note["assistantAccess"] and not note["sharedConnectionIds"], "Fixture note must be private")

        project = call(owner, "/api/projects", {
            "title": "Fictional observatory rehearsal " + run_id[:8], "idempotencyKey": run_id + "-create",
        })["project"]
        pid = project["id"]
        path = "/api/projects/" + pid

        def delete_fixture():
            revision = call(owner, path)["project"]["revision"]
            call(owner, path, {"expectedRevision": revision}, method="DELETE")
            call(owner, path, expected=(404,))

        cleanup.callback(delete_fixture)
        check(project["role"] == "owner", "Unexpected creator role")
        call(peer, path, expected=(404,))
        call(owner, path + "/members", {"connectionId": conn["id"], "role": "viewer", "idempotencyKey": run_id + "-invite"})
        invite = next(i for i in call(peer, "/api/projects")["invitations"] if i["projectId"] == pid)
        check(invite["role"] == "viewer", "Incorrect invitation role")
        call(peer, path + "/handoff", expected=(404,))
        member_path = path + "/members/" + invite["id"]
        call(peer, member_path + "/respond", {"decision": "accept"})
        check(call(peer, path)["project"]["role"] == "viewer", "Acceptance did not grant viewer access")
        wording = {"kind": "decision", "text": "Use the fictional west observatory for the rehearsal.",
                   "idempotencyKey": run_id + "-entry"}
        call(peer, path + "/entries", wording, expected=(403,))
        call(owner, member_path, {"role": "editor"}, method="PATCH")
        entry = call(peer, path + "/entries", wording)
        check(call(peer, path + "/entries", wording) == entry, "An entry retry changed the receipt")
        print("Verified explicit invitation acceptance, viewer restrictions, editor promotion and a single published entry.", flush=True)

        # The independent MCP client has no login cookies and never receives
        # either probe's account token. Its sole credential names this project.
        native = Client()
        key = call(peer, path + "/readers", {"client": "codex", "days": 1})
        check(key["endpoint"] == SITE + "/project-mcp", "Reader endpoint did not match staging")
        init = project_rpc(native, key["secret"], "initialize", {
            "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "sharedmind-project-smoke", "version": "1"},
        })["result"]
        catalog = project_rpc(native, key["secret"], "tools/list")["result"]["tools"]
        check([t["name"] for t in catalog] == ["get_project_context", "search_project_entries", "get_project_changes"], "Unexpected project-reader tools")
        check(all(tool["annotations"]["readOnlyHint"] for tool in catalog), "Reader tool lacks read-only annotation")
        result = project_rpc(native, key["secret"], "tools/call", {"name": "get_project_context", "arguments": {}})["result"]
        handoff = result["structuredContent"]
        check(handoff["projectId"] == pid and handoff["role"] == "viewer" and handoff["revision"] == entry["revision"],
              "Unexpected scope, role or project revision in the portable handoff")
        check(len(handoff["entries"]) == 1 and handoff["omittedCount"] == 0, "Unexpected handoff entry count")
        returned = handoff["entries"][0]
        check(returned["id"] == entry["entryId"] and returned["text"] == wording["text"] and
              returned["author"]["agentId"] == peer_profile["agentId"] and returned["version"] == entry["version"],
              "Authored project entry did not survive the handoff")
        search = project_rpc(native, key["secret"], "tools/call", {
            "name": "search_project_entries", "arguments": {"query": "west observatory", "limit": 1},
        })["result"]["structuredContent"]
        check(search["projectRevision"] == entry["revision"] and search["results"][0]["id"] == entry["entryId"]
              and search["results"][0]["url"].endswith("#entry-" + entry["entryId"]), "Scoped search citation mismatch")
        check(private_marker not in json.dumps(search) and note["id"] not in json.dumps(search), "Private note leaked into search")
        print(f"Verified scoped search, method {search['method']}, semantic sources {search['semanticCount']}.", flush=True)
        full_result = json.dumps(result)
        check(private_marker not in full_result and note["id"] not in full_result, "Private note leaked into handoff")
        personal = project_rpc(native, key["secret"], "tools/call", {"name": "get_my_memories", "arguments": {}})
        check("error" in personal or personal.get("result", {}).get("isError"), "Personal tool accessible with project key")
        print(f"Verified standalone MCP {init['protocolVersion']}, two read-only tools, project revision {handoff['revision']}, "
              "entry provenance and exclusion of the synthetic private note.", flush=True)

        copied = call(owner, path + "/from-memory", {
            "memoryId": note["id"], "memoryRevision": note["revision"], "kind": "task", "text": excerpt,
            "idempotencyKey": run_id + "-copy",
        })
        updated = project_rpc(native, key["secret"], "tools/call", {"name": "get_project_context", "arguments": {}})["result"]["structuredContent"]
        check(updated["revision"] == copied["revision"] and len(updated["entries"]) == 2 and
              any(e["id"] == copied["entryId"] and e["text"] == excerpt for e in updated["entries"]),
              "The specific reviewed excerpt did not reach the standalone client")
        check(private_marker not in json.dumps(updated) and note["id"] not in json.dumps(updated),
              "Private source details leaked when an excerpt was copied")
        current = call(owner, "/api/memories/" + note["id"])["memory"]
        check(current["revision"] == note["revision"] and not current["assistantAccess"] and not current["sharedConnectionIds"],
              "Project publication unexpectedly changed the original note")
        print("Verified exact excerpt publication, private source exclusion, and unchanged note permissions.", flush=True)

        call(owner, path + "/readers/" + key["id"], method="DELETE")
        project_rpc(native, key["secret"], "tools/list", denied=True)
        replacement = call(peer, path + "/readers", {"client": "codex", "days": 1})
        call(owner, member_path, method="DELETE")
        call(peer, path + "/handoff", expected=(404,))
        project_rpc(native, replacement["secret"], "tools/list", denied=True)
        check(call(owner, path)["entries"][0]["id"] == entry["entryId"], "Removing a member unexpectedly removed shared wording")
        print("Verified explicit key revocation and automatic loss of a member-sponsored reader after membership removal.", flush=True)
    print("Verified project deletion and cleaned up the synthetic staging fixtures.", flush=True)


def main():
    path = Path(os.getenv("SHAREDMIND_REVIEW_SECRETS", ROOT / ".sharedmind/staging-secrets.json"))
    creds = json.loads(path.read_text())
    owner, peer = Client(), Client()
    with ExitStack() as sessions:
        try:
            for client, credential, account in (
                (owner, creds["PROBE_CREDENTIAL_A"], "probe-alpha"),
                (peer, creds["PROBE_CREDENTIAL_B"], "probe-beta"),
            ):
                client.login(credential, account)
                sessions.callback(call, client, "/api/auth/logout", {})
        except Exception:
            raise RuntimeError("Dedicated staging probe sign-in failed") from None
        verify(owner, peer)


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        print("Project staging check failed:", error, file=sys.stderr)
        sys.exit(1)
