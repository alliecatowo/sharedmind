"""Verify a real, paraphrased retrieval through website-granted project and account credentials.

Uses staging-only temporary accounts from the invitation probe. Requires the repo
dependencies and a Wrangler identity with access to the staging D1 fixture database.
"""

from contextlib import ExitStack
from pathlib import Path
import json
import re
import runpy
import sys
import time
from uuid import uuid4

invite = runpy.run_path(str(Path(__file__).with_name("test-project-invite-staging.py")))
fresh_accounts, Client, call, project_rpc = (invite[k] for k in (
    "fresh_accounts", "Client", "call", "project_rpc"))
SITE = invite["SITE"]
CALLBACK = invite["helpers"]["protocol"]["CALLBACK"]
QUERY = "Where should I park my car?"
DECISION = "Leave your vehicle in the underground garage."
DECOY = "A cello quartet will perform the opening movement at the spring recital."


class ProbeFailure(RuntimeError):
    pass


def check(condition, message):
    if not condition:
        raise ProbeFailure(message)


def account_call(client, name, args, *, denied=False):
    result = client.rpc("tools/call", {"name": name, "arguments": args})
    check(bool(result.get("isError")) == denied, f"Unexpected account access for {name}")
    return result.get("structuredContent", {})


def live_semantic_search(search, candidates):
    # Retries allow an embedding container to wake up. Keyword fallback alone
    # cannot pass a semantic release gate.
    for delay in (0, 3, 8, 15):
        if delay:
            time.sleep(delay)
        result = search()
        if result["method"] == "hybrid" and result["semanticCount"] == candidates:
            return result
    raise ProbeFailure(f"Expected {candidates} live semantic candidates, got {result['semanticCount']} ({result['method']})")


def ranked_search(search, expected, revision):
    result = live_semantic_search(search, 2)
    check(result["searchedCount"] == 2 and result["projectRevision"] == revision, "Unexpected search scope or revision")
    hits = result["results"]
    check(hits and all(hits[0].get(key) == value for key, value in expected.items()),
          "The paraphrase did not rank the cited decision first")
    return result


def verify(owner, guest, cleanup):
    run = uuid4().hex
    app = call(guest, "/oauth/register", {"client_name": "SharedMind staging search verifier", "redirect_uris": [CALLBACK],
                                         "token_endpoint_auth_method": "none", "grant_types": ["authorization_code", "refresh_token"],
                                         "response_types": ["code"]})
    guest.authorize(app)
    cleanup.callback(call, guest, "/api/auth/disconnect", {})
    author = call(owner, "/api/profile")["profile"]
    reader = call(guest, "/api/profile")["profile"]
    check(account_call(guest, "get_work_brief", {}) == {
        "incoming": {"total": 0, "items": []}, "projects": {"total": 0, "items": []}}, "Expected a new empty account")

    project = call(owner, "/api/projects", {"title": "Field log", "idempotencyKey": run + "-project"})["project"]
    pid = project["id"]
    path = "/api/projects/" + pid
    search = {"projectId": pid, "query": QUERY, "limit": 2}
    account_call(guest, "search_project_entries", search, denied=True)
    account_call(guest, "get_project_reader_status", {"projectId": pid}, denied=True)
    secret = "unshared-" + run
    other = call(owner, "/api/projects", {"title": secret, "idempotencyKey": run + "-other"})["project"]
    note = call(guest, "/api/memories", {"title": secret, "text": QUERY,
        "source": {"kind": "manual"}, "idempotencyKey": run + "-note"})["memory"]
    check(not note["assistantAccess"], "Private memory fixture is visible to the assistant")
    target = call(owner, path + "/entries", {"kind": "decision", "text": DECISION, "idempotencyKey": run + "-decision"})
    call(owner, path + "/entries", {"kind": "note", "text": DECOY, "idempotencyKey": run + "-decoy"})

    identity = {key: author[key] for key in ("agentId", "handle", "displayName")}
    reviewed = {"expectedUserId": reader["userId"], "expectedInviter": identity}
    withdrawn = call(owner, "/api/invitations", {"idempotencyKey": run + "-withdraw"})["invitation"]
    call(owner, "/api/invitations/" + withdrawn["id"], method="DELETE")
    call(guest, "/api/invitations/preview", {"code": withdrawn["code"]}, expected=(404,))
    call(guest, "/api/invitations/accept", {"code": withdrawn["code"], **reviewed}, expected=(404,))
    invitation = call(owner, "/api/invitations", {"idempotencyKey": run + "-connection"})["invitation"]
    preview = call(guest, "/api/invitations/preview", {"code": invitation["code"]})
    check(preview == {"inviter": identity, "expiresAt": invitation["expiresAt"]}, "Unexpected invitation preview")
    check(not call(guest, "/api/connections")["connections"], "Preview connected the two accounts")
    call(guest, "/api/invitations/accept", {"code": invitation["code"]}, expected=(409,))
    accept = {"code": invitation["code"], **reviewed}
    call(guest, "/api/invitations/accept", {**accept, "expectedUserId": author["userId"]}, expected=(409,))
    connection = call(guest, "/api/invitations/accept", accept)["connection"]
    check(call(guest, "/api/invitations/accept", accept)["connection"]["id"] == connection["id"], "Retry created another connection")
    print("Verified withdraw, identity-only preview, account binding and one explicit personal connection.", flush=True)
    call(owner, path + "/members", {"connectionId": connection["id"], "role": "viewer", "idempotencyKey": run + "-invite"})
    member = next(i for i in call(guest, "/api/projects")["invitations"] if i["projectId"] == pid)
    account_call(guest, "search_project_entries", search, denied=True)
    call(guest, path + "/members/" + member["id"] + "/respond", {"decision": "accept"})
    receipt = call(owner, "/api/conversations", {"agentId": reader["agentId"], "topic": "other",
        "question": "Can you check the field log?", "idempotencyKey": run + "-request"}, expected=(202,))["receipt"]
    brief = account_call(guest, "get_work_brief", {})
    check(brief["projects"]["total"] == brief["incoming"]["total"] == 1, "Incorrect work brief counts")
    preview, request = brief["projects"]["items"][0], brief["incoming"]["items"][0]
    check(preview["projectId"] == pid and preview["role"] == "viewer" and preview["latestContribution"]["authorHandle"] == author["handle"],
          "Work brief lost project scope or contributor")
    check(request["messageId"] == receipt["messageId"] and request["nextTool"] == "get_message", "Incorrect next inbox action")
    check(all(text not in json.dumps(brief) for text in (secret, DECISION, DECOY, note["id"], other["id"])),
          "Brief contained private data or entry wording")
    check(account_call(guest, "search_my_memories", {"query": QUERY})["searchedCount"] == 0,
          "Assistant search included a private note")

    # A deliberate assistant grant enables a personal semantic result. Its
    # receipt and revocation are independent of this account's project access.
    note_path = "/api/memories/" + note["id"]
    enabled = call(guest, note_path + "/shares", {"revision": note["revision"], "connectionIds": [],
                  "assistantAccess": True}, method="PUT")["memory"]
    note_hits = live_semantic_search(lambda: account_call(guest, "search_my_memories", {"query": QUERY}), 1)
    check(note_hits["method"] == "hybrid" and [h["id"] for h in note_hits["results"]] == [note["id"]]
          and note_hits["results"][0]["url"].endswith("#memory-" + note["id"]), "Enabled personal citation did not resolve")
    receipts = call(guest, note_path + "/access-history")["receipts"]
    check(any(r["scope"] == "owner_assistant" for r in receipts), "Missing personal search receipt")
    call(guest, note_path + "/shares", {"revision": enabled["revision"], "connectionIds": [],
         "assistantAccess": False}, method="PUT")
    check(account_call(guest, "search_my_memories", {"query": QUERY})["searchedCount"] == 0, "Revoked note remained searchable")
    print("Personal search respected opt-in, cited the source, recorded its read and removed it after revocation.", flush=True)

    expected = {"id": target["entryId"], "version": target["version"], "kind": "decision", "text": DECISION,
                "authorHandle": author["handle"], "url": SITE + "/projects/?id=" + pid + "#entry-" + target["entryId"]}
    ranked_search(lambda: account_call(guest, "search_project_entries", search), expected, preview["revision"])
    owner_key = call(owner, path + "/readers", {"client": "other", "days": 1})
    guest_key = call(guest, path + "/readers", {"client": "codex", "days": 1})
    key = guest_key["secret"]
    status = account_call(guest, "get_project_reader_status", {"projectId": pid})
    check(status["visibility"] == "sponsored" and
          [(r["id"], r["status"]) for r in status["readers"]] == [(guest_key["id"], "unread")],
          "A member must see only their own project reader key")
    native = Client()
    params = {"name": "search_project_entries", "arguments": {"query": QUERY, "limit": 2}}
    ranked_search(lambda: project_rpc(native, key, "tools/call", params)["result"]["structuredContent"], expected, preview["revision"])
    handoffs = [
        account_call(guest, "get_project_context", {"projectId": pid}),
        account_call(guest, "open_project_workspace", {"projectId": pid})["project"],
        project_rpc(native, key, "tools/call", {"name": "get_project_context", "arguments": {}})["result"]["structuredContent"],
    ]
    for handoff in handoffs:
        cited = next(entry for entry in handoff["entries"] if entry["id"] == target["entryId"])
        check(handoff["projectId"] == pid and cited["url"] == expected["url"], "Handoff source missed the exact decision")
    print("Website-bound account tools and the dedicated reader returned the same canonical decision link.", flush=True)
    activity = project_rpc(native, key, "tools/call", {"name": "get_project_changes", "arguments": {"afterRevision": 1}})["result"]["structuredContent"]
    check(any(c["entryId"] == target["entryId"] and c["actorHandle"] == author["handle"] for c in activity["changes"]),
          "Dedicated reader could not catch up from the prior project revision")
    scope = project_rpc(native, key, "tools/list")["result"]["tools"]
    check({t["name"] for t in scope} == {"search_project_entries", "get_project_context", "get_project_changes"}, "Project reader exposed account tools")
    status = account_call(guest, "get_project_reader_status", {"projectId": pid})
    check(status["projectRevision"] == preview["revision"] and status["readers"][0]["status"] == "current"
          and status["readers"][0]["lastReadRevision"] == preview["revision"], "Account tool missed the live project fetch")
    owner_status = call(owner, path + "/readers")
    check(owner_status["visibility"] == "all" and
          {r["id"]: r["status"] for r in owner_status["readers"]} == {guest_key["id"]: "current", owner_key["id"]: "unread"},
          "Owner could not distinguish the two active project keys")
    print("The account MCP reported the member's fresh reader receipt and kept the owner's separate key private.", flush=True)
    print("Account and dedicated reader each ranked the decision first using two semantic candidates. Citation, version, and author matched.", flush=True)

    call(owner, "/api/connections/" + connection["id"] + "/revoke", {})
    account_call(guest, "search_project_entries", search, denied=True)
    account_call(guest, "get_project_reader_status", {"projectId": pid}, denied=True)
    check(account_call(guest, "get_work_brief", {}) == {
        "incoming": {"total": 0, "items": []}, "projects": {"total": 0, "items": []}}, "Revoked items remained visible")
    project_rpc(native, key, "tools/call", params, denied=True)
    print("Revocation removed both brief items, denied account search and rejected the project reader. Worker " + guest.mcp_version, flush=True)


if __name__ == "__main__":
    try:
        with fresh_accounts() as pair, ExitStack() as cleanup:
            verify(*pair, cleanup)
    except Exception as error:
        # The transport can include server bodies. Never emit account tokens or
        # returned content in failure diagnostics.
        status = re.search(r"(?:HTTP | returned )(\d{3})\b", str(error))
        message = str(error) if isinstance(error, ProbeFailure) else type(error).__name__
        if not isinstance(error, ProbeFailure):
            import traceback
            frames = traceback.extract_tb(error.__traceback__)
            locations = [Path(frame.filename).name + ":" + str(frame.lineno) for frame in frames if frame.filename.endswith("staging.py")]
            message += " at " + " > ".join(locations)
        if status:
            message += " (HTTP " + status[1] + ")"
        print("Project search staging check failed:", message, file=sys.stderr)
        sys.exit(1)
