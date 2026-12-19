"""Verify a private review point across website and account MCP on disposable staging projects."""
from contextlib import ExitStack
from pathlib import Path
import runpy
from uuid import uuid4


events = runpy.run_path(str(Path(__file__).with_name("test-project-events-staging.py")))
fixtures = events["fixtures"]
call, check = fixtures["call"], fixtures["check"]


def verify(owner, guest, cleanup):
    registration = call(owner, "/oauth/register", {
        "client_name": "Disposable project catch-up check", "redirect_uris": [events["CALLBACK"]],
        "token_endpoint_auth_method": "none", "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
    })
    cleanup.callback(events["drop_registration"], registration["client_id"])
    for account in (owner, guest):
        cleanup.callback(call, account, "/api/auth/disconnect", {})
        account.authorize(registration)
    project = call(owner, "/api/projects", {"title": "Fictional handover", "idempotencyKey": uuid4().hex})["project"]
    pid = project["id"]
    path = "/api/projects/" + pid
    link = call(owner, path + "/invite-links", {"role": "viewer", "days": 1, "idempotencyKey": uuid4().hex})
    call(guest, "/api/project-invitations/accept", {"token": link["token"]})
    args = {"projectId": pid}
    entry = call(owner, path + "/entries", {"kind": "decision", "text": "Collect the proofs at the library.", "idempotencyKey": uuid4().hex})
    source = fixtures["SITE"] + "/projects/?id=" + pid + "#entry-" + entry["entryId"]
    first = call(guest, path + "/catchup")
    check(first["reviewedThrough"] is None and first["throughRevision"] == entry["revision"], "Wrong initial review range.")
    call(guest, path + "/reviewed", {"reviewToken": first["reviewToken"]})
    baseline = first["throughRevision"]
    check(guest.tool("get_project_catchup", args)["changes"] == [], "Chat did not resume from the website.")
    check(owner.tool("get_project_catchup", args)["reviewedThrough"] is None, "A teammate's mark changed the owner's place.")

    def edit(previous, wording):
        return call(owner, path + "/entries/" + entry["entryId"], {
            "text": wording, "expectedVersion": previous["version"], "idempotencyKey": uuid4().hex,
        }, method="PATCH")

    def count_changes():
        items = guest.tool("get_work_brief", {})["projects"]["items"]
        return next(item["entryChangesSinceReview"] for item in items if item["projectId"] == pid)

    second = edit(entry, "Collect the proofs at the press.")
    page = guest.tool("get_project_catchup", args)
    check(page["reviewedThrough"] == baseline and page["throughRevision"] == second["revision"]
          and len(page["changes"]) == 1 and page["changes"][0]["currentEntryUrl"] == source, "Wrong edited decision.")
    check(guest.tool("get_project_catchup", args)["changes"] == page["changes"] and count_changes() == 1,
          "Reading a summary moved the saved place.")
    third = edit(second, "Collect the proofs at the bindery.")
    check(count_changes() == 2, "Two edits of one decision must count as two changes.")
    recovered = guest.tool("get_project_catchup", {**args, "throughRevision": second["revision"]})
    check(recovered["throughRevision"] == second["revision"] and recovered["nextCursor"] is None,
          "An exact reread failed to recover the revision the person saw.")
    marked = guest.tool("mark_project_reviewed", {**args, "throughRevision": second["revision"], "reviewToken": recovered["reviewToken"]})
    check(marked["reviewedThrough"] == second["revision"] and count_changes() == 1, "The newer edit was marked prematurely.")
    web = call(guest, path + "/catchup")
    check([c["revision"] for c in web["changes"]] == [third["revision"]] and web["reviewedThrough"] == second["revision"],
          "The website skipped the edit that arrived during review.")
    owner_brief = owner.tool("get_work_brief", {})["projects"]["items"][0]
    check(owner_brief["reviewedThrough"] is None and owner_brief["entryChangesSinceReview"] is None,
          "Someone else's place leaked into the owner brief.")
    member = call(owner, path)["members"][0]
    call(owner, path + "/members/" + member["id"], method="DELETE")
    call(guest, path + "/catchup", expected=(404,))
    check(events["result"](guest, "tools/call", {"name": "get_project_catchup", "arguments": args}).get("isError"),
          "A former viewer could still read catch-up.")
    link = call(owner, path + "/invite-links", {"role": "viewer", "days": 1, "idempotencyKey": uuid4().hex})
    call(guest, "/api/project-invitations/accept", {"token": link["token"]})
    check(call(guest, path + "/catchup")["reviewedThrough"] is None, "Rejoining restored a previous membership's place.")
    call(guest, path + "/reviewed", {"reviewToken": web["reviewToken"]}, expected=(409,))
    print("Website and account MCP shared the viewer's private place. A newer edit stayed pending. Rejoining started fresh. Worker "
          + guest.mcp_version, flush=True)


if __name__ == "__main__":
    check(fixtures["SITE"] == "https://sharedmind-staging.alliecatowo.workers.dev", "Unexpected staging origin.")
    with fixtures["fresh_accounts"]() as (owner, guest), ExitStack() as cleanup:
        verify(owner, guest, cleanup)
