"""Verify a reviewed in-place project edit using two disposable staging accounts.

Exercises the website, authenticated card protocol and an independent read-only
MCP session. Credential material stays in memory and fixtures are removed on exit.
"""
from contextlib import ExitStack
from pathlib import Path
import runpy
from uuid import uuid4

events = runpy.run_path(str(Path(__file__).with_name("test-project-events-staging.py")))
fixtures = events["fixtures"]
call, check, project_rpc = (fixtures[k] for k in ("call", "check", "project_rpc"))
SITE = fixtures["SITE"]


def verify(owner, editor, cleanup):
    registration = call(owner, "/oauth/register", {
        "client_name": "Disposable project edit check", "redirect_uris": [events["CALLBACK"]],
        "token_endpoint_auth_method": "none", "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
    })
    cleanup.callback(events["drop_registration"], registration["client_id"])
    for account in (owner, editor):
        cleanup.callback(call, account, "/api/auth/disconnect", {})
        account.authorize(registration)
    owner_handle, editor_handle = (call(a, "/api/profile")["profile"]["handle"] for a in (owner, editor))
    pid = call(owner, "/api/projects", {"title": "Delivery entrance", "idempotencyKey": uuid4().hex})["project"]["id"]
    path = "/api/projects/" + pid

    def invite():
        link = call(owner, path + "/invite-links", {"role": "editor", "days": 1, "idempotencyKey": uuid4().hex})
        call(editor, "/api/project-invitations/accept", {"token": link["token"]})

    invite()
    old, newer, proposed = "Use the north entrance.", "Use the west entrance.", "Use the east entrance."
    first = call(owner, path + "/entries", {"kind": "decision", "text": old, "idempotencyKey": uuid4().hex})
    eid = first["entryId"]
    source = SITE + "/projects/?id=" + pid + "#entry-" + eid

    def tool(account, name, args):
        return events["result"](account, "tools/call", {"name": name, "arguments": args})

    def review(version, text):
        return tool(editor, "review_project_edit", {
            "projectId": pid, "entryId": eid, "expectedVersion": version, "text": text, "idempotencyKey": uuid4().hex,
        })

    def proof_for(version, before, after):
        response = review(version, after)
        check(response.get("structuredContent") == {"status": "ready", "projectUrl": source}, "Review lost the source link.")
        meta = response["_meta"]["sharedmind/project-update"]
        check((meta["operation"], meta["entryId"], meta["expectedVersion"], meta["previousText"], meta["text"], meta["authorHandle"])
              == ("edit", eid, version, before, after, owner_handle), "Review compared the wrong source or version.")
        check(meta["proof"] not in str(response["content"]), "Proof appeared in conversational output.")
        return meta["proof"]

    def publish(account, proof, text):
        return tool(account, "publish_reviewed_project_update", {"proof": proof, "text": text})

    stale = proof_for(first["version"], old, proposed)
    check(publish(owner, stale, proposed).get("isError") and publish(editor, stale, old).get("isError"),
          "An unrelated session or changed wording could confirm the review.")
    changed = call(owner, path + "/entries/" + eid, {
        "text": newer, "expectedVersion": first["version"], "idempotencyKey": uuid4().hex,
    }, method="PATCH")
    check(publish(editor, stale, proposed).get("isError"), "Stale review overwrote a teammate's change.")
    ready = proof_for(changed["version"], newer, proposed)
    published = publish(editor, ready, proposed)
    retry = publish(editor, ready, proposed)
    receipt = {"entryId": eid, "version": changed["version"] + 1, "revision": changed["revision"] + 1}
    check(published.get("structuredContent") == retry.get("structuredContent") == receipt,
          "The confirmed edit or its retry returned the wrong entry, version or revision.")
    history = owner.tool("get_project_changes", {"projectId": pid, "afterRevision": changed["revision"]})
    check(len(history["changes"]) == 1 and history["changes"][0]["actorHandle"] == editor_handle
          and history["changes"][0]["currentEntryUrl"] == source, "Edit did not produce one attributed change.")
    key = call(editor, path + "/readers", {"client": "other", "days": 1})["secret"]
    client = fixtures["Client"]()
    handoff = {"name": "get_project_context", "arguments": {}}
    context = project_rpc(client, key, "tools/call", handoff)["result"]["structuredContent"]
    check(len(context["entries"]) == 1, "Correction created a duplicate source.")
    entry = context["entries"][0]
    check((entry["text"], entry["url"], entry["version"], entry["author"]["handle"], entry["updatedBy"]["handle"],
           entry["updatedVia"]) == (proposed, source, receipt["version"], owner_handle, editor_handle, "assistant"),
          "Fresh reader missed the replacement, stable citation or contributors.")
    print("Stale review blocked. One confirmed replacement and retry yielded one revision, one citation and both contributors.", flush=True)

    next_text = "Meet by the reception desk."
    pending = proof_for(entry["version"], proposed, next_text)
    member = next(m for m in call(owner, path)["members"] if m["person"]["handle"] == editor_handle)
    member_path = path + "/members/" + member["id"]
    call(owner, member_path, {"role": "viewer"}, method="PATCH")
    check(review(entry["version"], next_text).get("isError"), "Viewer could prepare a new edit.")
    call(owner, member_path, {"role": "editor"}, method="PATCH")
    check(publish(editor, pending, next_text).get("isError"), "Restoring editor rights revived a previous review.")
    pending = proof_for(entry["version"], proposed, next_text)
    call(owner, member_path, method="DELETE")
    check(publish(editor, pending, next_text).get("isError") and review(entry["version"], next_text).get("isError"),
          "Removed editor retained access to a review.")
    project_rpc(client, key, "tools/call", handoff, denied=True)
    invite()
    check(publish(editor, pending, next_text).get("isError"), "Rejoining reactivated a previous membership's proof.")
    proof_for(entry["version"], proposed, next_text)
    check(owner.tool("get_project_context", {"projectId": pid})["entries"][0]["text"] == proposed,
          "An unconfirmed review changed the entry.")
    print("Removal closed pending reviews and reader access. Rejoining required fresh consent. Worker " + owner.mcp_version, flush=True)


if __name__ == "__main__":
    check(SITE == "https://sharedmind-staging.alliecatowo.workers.dev", "Unexpected staging origin.")
    with fixtures["fresh_accounts"]() as (owner, editor), ExitStack() as cleanup:
        verify(owner, editor, cleanup)
