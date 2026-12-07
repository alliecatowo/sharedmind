"""Exercise the full card invitation protocol and separate guest join on isolated staging."""
from contextlib import ExitStack
from pathlib import Path
import json
import re
import runpy
from urllib.parse import urlsplit

events = runpy.run_path(str(Path(__file__).with_name("test-project-events-staging.py")))
fixtures = events["fixtures"]
call, check = fixtures["call"], fixtures["check"]


def tool(account, name, args):
    return events["result"](account, "tools/call", {"name": name, "arguments": args})


def issue(owner, outsider, project_id, choices):
    target = {"entryId": choices["entryId"]} if "entryId" in choices else {}
    selection = {"intent": "invite", "projectId": project_id, **target}
    panel = tool(owner, "open_project_workspace", selection)
    view = panel["structuredContent"]
    check(view["view"] == "invite" and view["inviteProject"]["role"] == "owner" and view["inviteProject"]["id"] == project_id
          and "entries" not in view["inviteProject"] and "project" not in view and "fictional lighthouse door" not in str([view, panel["content"]]),
          "Invitation chooser displayed unrelated project contents.")
    if target:
        destination = panel["_meta"]["sharedmind/invite-destination"]
        check(destination["id"] == target["entryId"] and "fictional lighthouse door" in destination["excerpt"],
              "Owner card did not identify the selected decision.")
    check(tool(outsider, "open_project_workspace", selection).get("isError"), "Outsider could open private project.")
    args = {"projectId": project_id, **choices}
    path = "/api/projects/" + project_id + "/invite-links"
    before = {link["id"] for link in call(owner, path)["links"]}
    prepared = tool(owner, "prepare_project_invite_link", args)
    proof = prepared["_meta"]["sharedmind/project-invite-review"]["proof"]
    check(prepared["structuredContent"] == {"status": "ready", "role": args["role"], "days": args["days"], "projectId": project_id, **target},
          "The confirmation did not match the selected role or expiry.")
    check(proof not in json.dumps(prepared["content"]), "Preparation exposed proof in chat.")
    action = {**args, "proof": proof}
    check(tool(owner, "create_project_invite_link", {**action, "role": "editor"}).get("isError")
          and tool(outsider, "create_project_invite_link", action).get("isError"), "Mismatched confirmation was accepted.")
    check({link["id"] for link in call(owner, path)["links"]} == before, "Unconfirmed invitation was created.")
    if target:
        without_destination = {key: value for key, value in action.items() if key != "entryId"}
        check(tool(owner, "create_project_invite_link", without_destination).get("isError"),
              "The card issued a different invitation than the owner reviewed.")
    created = tool(owner, "create_project_invite_link", action)
    meta = created["_meta"]["sharedmind/project-invite"]
    source = urlsplit(meta["url"])
    check((source.scheme, source.netloc, source.path, source.query) == ("https", urlsplit(fixtures["SITE"]).netloc, "/projects/", "")
          and re.fullmatch(r"invite=smpi_[A-Za-z0-9_-]{43}", source.fragment), "Invalid invitation destination.")
    token = source.fragment.removeprefix("invite=")
    check(created["structuredContent"] == {"status": "issued", "role": args["role"], "projectId": project_id, "expiresAt": meta["expiresAt"], **target}
          and token not in json.dumps(created["content"]) and token not in json.dumps(created["structuredContent"]),
          "Public receipt leaked the private join link or identified a different audience.")
    retry = tool(owner, "create_project_invite_link", action)
    check(retry.get("isError") and token not in json.dumps(retry), "Replay reissued an invitation or exposed the secret.")
    after = [link for link in call(owner, path)["links"] if link["id"] not in before]
    check(len(after) == 1 and after[0]["role"] == args["role"] and after[0]["expiresAt"] == meta["expiresAt"],
          "Expected exactly one active invitation.")
    return {**after[0], "token": token}


if __name__ == "__main__":
    with fixtures["fresh_accounts"]() as (owner, guest), ExitStack() as cleanup:
        registration = call(owner, "/oauth/register", {
            "client_name": "Disposable workspace invite check", "redirect_uris": [events["CALLBACK"]],
            "token_endpoint_auth_method": "none", "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
        })
        cleanup.callback(events["drop_registration"], registration["client_id"])
        for account in (owner, guest):
            cleanup.callback(call, account, "/api/auth/disconnect", {})
            account.authorize(registration)
        fixtures["verify"](owner, guest, issue)
        print("Verified private role-bound link issuance, replay, explicit guest acceptance, and revocation on " + owner.mcp_version, flush=True)
