"""Exercise a blind project handoff with the signed-in Codex CLI and disposable staging data."""
import argparse
import json
import os
from pathlib import Path
import runpy
import secrets
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic
from uuid import uuid4

fixtures = runpy.run_path(str(Path(__file__).with_name("test-project-invite-staging.py")))
fresh_accounts, call, check = (fixtures[name] for name in ("fresh_accounts", "call", "check"))
SITE = fixtures["SITE"]


def read_in_codex(endpoint, token, prompt, private_text):
    check(endpoint == SITE + "/project-mcp", "Reader endpoint was not on staging")
    flags = [flag for feature in ("shell_tool", "unified_exec", "hooks", "plugins", "multi_agent")
             for flag in ("--disable", feature)]
    args = ["codex", "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
            "--sandbox", "read-only", "--json", *flags, "-c", "shell_environment_policy.inherit='none'",
            "-c", f"mcp_servers.sharedmind.url='{endpoint}'",
            "-c", "mcp_servers.sharedmind.bearer_token_env_var='SHAREDMIND_PROJECT_TOKEN'",
            "-c", "mcp_servers.sharedmind.enabled_tools=['search_project_entries','get_project_changes']",
            "-c", "mcp_servers.sharedmind.default_tools_approval_mode='approve'", prompt]
    with TemporaryDirectory(prefix="sharedmind-blind-reader-") as scratch:
        start = monotonic()
        result = subprocess.run(args, cwd=scratch, env={**os.environ, "SHAREDMIND_PROJECT_TOKEN": token},
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=180)
    # The raw trace can contain project content. Retain only verified method names and elapsed time.
    check(result.returncode == 0, "Codex could not finish. Check the CLI sign-in and model availability.")
    check(private_text not in result.stdout and token not in result.stdout, "Private content appeared in the client trace")
    items = [event.get("item", {}) for line in result.stdout.splitlines()
             if (event := json.loads(line)).get("type") == "item.completed"]
    tool_calls = [item for item in items if item.get("type") == "mcp_tool_call"]
    successful = [item for item in tool_calls if item.get("status") == "completed"
                  and not (item.get("result") or {}).get("isError")]
    failures = [item for item in tool_calls if item not in successful]
    if failures:
        print(f"Codex retried {len(failures)} rejected tool call(s) before completing the lookup.", flush=True)
    check(successful and all(item.get("server") == "sharedmind" for item in tool_calls),
          "Codex did not complete a real SharedMind tool call")
    reply = next((item["text"] for item in reversed(items) if item.get("type") == "agent_message"), "")
    return reply, {item["tool"] for item in successful}, monotonic() - start


def read_on_mac(owner, path, revised_wording, author_handle, editor_handle, url, private_text):
    """Exercise the distributable Vault command with its own revocable key."""
    key = call(owner, path + "/readers", {"client": "other", "days": 1})
    command = ["uv", "run", "--frozen", "--project", str(Path(__file__).resolve().parents[1] / "apps/vault"),
               "sharedmind-vault", "project", "ask", "--environment", "staging"]

    def ask(question):
        return subprocess.run(command, input=question + "\n", capture_output=True, text=True, timeout=180,
                              env={**os.environ, "SHAREDMIND_PROJECT_TOKEN": key["secret"]})

    try:
        start = monotonic()
        answered = ask("Where should the paper proofs be delivered?")
        answer_seconds = monotonic() - start
        check(answered.returncode == 0, "Mac lookup failed. Check the Apple model's availability and the reader endpoint.")
        check(private_text not in answered.stdout and key["secret"] not in answered.stdout, "Mac result contained private content")
        answer = json.loads(answered.stdout)
        citation = answer.get("citation", {})
        check(answer.get("status") == "selected" and citation.get("wording") == revised_wording
              and citation.get("version") == 2 and citation.get("url") == url
              and (citation.get("author") or {}).get("handle") == author_handle
              and (citation.get("updatedBy") or {}).get("handle") == editor_handle,
              "Mac reader did not cite the current entry and both contributors")
        start = monotonic()
        unsupported = ask("What private contact reference is recorded for this order?")
        abstain_seconds = monotonic() - start
        check(unsupported.returncode == 0 and json.loads(unsupported.stdout).get("status") == "insufficient_evidence"
              and private_text not in unsupported.stdout, "Mac reader did not abstain on the unpublished detail")
        print(f"Apple's on-device model cited the revised source and both contributors in {answer_seconds:.1f}s, "
              f"then abstained on the private detail in {abstain_seconds:.1f}s.", flush=True)
    finally:
        call(owner, path + "/readers/" + key["id"], method="DELETE")
    denied = ask("Where should the paper proofs be delivered?")
    check(denied.returncode != 0 and not denied.stdout.strip() and "denied" in denied.stderr,
          "The revoked Mac reader returned evidence or failed for an unrelated reason")
    print("The Vault command reported access denied after revocation.", flush=True)


def verify(owner, editor, with_apple=False):
    run = uuid4().hex
    for client, name in ((owner, "Maya"), (editor, "Ellis")):
        call(client, "/api/profile", {"handle": name.lower() + "_" + run[:5], "displayName": name}, method="PUT")
    selected = f"Deliver the paper proofs to the Alder Street entrance, bay {secrets.randbelow(90) + 10}."
    private_text = "Private contact reference " + secrets.token_hex(8)
    revision_text = f"Deliver the paper proofs to the Cedar Lane entrance, bay {secrets.randbelow(90) + 10}."
    note = call(owner, "/api/memories", {"title": "Press handoff", "text": selected + "\n" + private_text,
                "source": {"kind": "manual"}, "idempotencyKey": run + "-note"})["memory"]
    project = call(owner, "/api/projects", {"title": "Tideway print delivery", "idempotencyKey": run + "-project"})["project"]
    path = "/api/projects/" + project["id"]
    entry = call(owner, path + "/from-memory", {"memoryId": note["id"], "memoryRevision": note["revision"],
                 "kind": "decision", "text": selected, "idempotencyKey": run + "-excerpt"})
    url = SITE + "/projects/?id=" + project["id"] + "#entry-" + entry["entryId"]
    handle = call(owner, "/api/profile")["profile"]["handle"]
    link = call(owner, path + "/invite-links", {"role": "editor", "days": 1, "idempotencyKey": run + "-invite"})
    call(editor, "/api/project-invitations/accept", {"token": link["token"]})
    editor_handle = call(editor, "/api/profile")["profile"]["handle"]
    key = call(owner, path + "/readers", {"client": "codex", "days": 1})

    def check_readers(state, project_revision, last_read=None):
        # Use both real website sessions. The editor can read the project, while only
        # the owner can see this owner-sponsored Codex key in the reader list.
        for client, visibility in ((owner, "all"), (editor, "sponsored")):
            snapshot = call(client, path + "/readers")
            check(snapshot.get("projectId") == project["id"] and snapshot.get("projectRevision") == project_revision
                  and snapshot.get("visibility") == visibility and snapshot.get("checkedAt"),
                  f"Unexpected {visibility} website snapshot for {state} at revision {project_revision}")
            readers = snapshot["readers"]
            if visibility == "sponsored" or state == "revoked":
                check(readers == [], f"Unexpected active reader in the {visibility} snapshot for {state}")
                continue
            check(len(readers) == 1, f"Owner should see exactly one {state} Codex reader")
            reader = readers[0]
            check(reader.get("id") == key["id"] and reader.get("client") == "codex"
                  and reader.get("sponsorHandle") == handle and reader.get("status") == state
                  and reader["lastReadRevision"] == last_read and bool(reader["lastReadAt"]) == (last_read is not None)
                  and reader.get("expiresAt") == key["expiresAt"], f"Incorrect owner receipt for {state}")
        receipt = "absent from active readers" if state == "revoked" else f"last read {last_read or 'none'}"
        print(f"Website reader {state} at project revision {project_revision} ({receipt}). "
              "The editor sees no sponsored keys.", flush=True)

    try:
        baseline = call(owner, path)["project"]["revision"]
        check_readers("unread", baseline)
        question = ("Use the sharedmind MCP reader to search for where the printed proofs should go. "
                    "Quote the entire current decision, name the contributor handle and give the exact entry URL.")
        answer, tools, duration = read_in_codex(key["endpoint"], key["secret"], question, private_text)
        check("search_project_entries" in tools, "First Codex session skipped the requested project search")
        for label, value in (("current wording", selected), ("author handle", handle), ("entry link", url)):
            check(value in answer, f"First Codex citation omitted the exact {label}")
        print(f"Fresh Codex session cited the selected excerpt, its author and exact source in {duration:.1f}s.", flush=True)
        check_readers("current", baseline, baseline)
        edit = call(editor, path + "/entries/" + entry["entryId"], {"text": revision_text, "expectedVersion": entry["version"],
                    "idempotencyKey": run + "-edit"}, method="PATCH")
        check(edit["revision"] > baseline, "The editor's change did not advance the project revision")
        check_readers("behind", edit["revision"], baseline)
        prompt = (f"Use get_project_changes since project revision {entry['revision']}. Then search the project for "
                  "proof delivery. A courier needs only the current instructions. Quote the entire current decision and "
                  "its exact entry URL. Identify the original author and the person who edited that decision, with their exact handles.")
        answer, tools, duration = read_in_codex(key["endpoint"], key["secret"], prompt, private_text)
        check("get_project_changes" in tools, "Second Codex session skipped the requested change lookup")
        check("search_project_entries" in tools, "Second Codex session skipped the requested entry search")
        for label, value in (("revised wording", revision_text), ("original author handle", handle),
                             ("editor handle", editor_handle), ("entry link", url)):
            check(value in answer, f"Second Codex citation omitted the exact {label}")
        check(selected not in answer, "Second Codex citation included the superseded wording")
        print(f"A separate Codex session found the changed decision in {duration:.1f}s.", flush=True)
        check_readers("current", edit["revision"], edit["revision"])
    finally:
        call(owner, path + "/readers/" + key["id"], method="DELETE")
    check_readers("revoked", edit["revision"])
    fixtures["project_rpc"](fixtures["Client"](), key["secret"], "tools/call",
                            {"name": "get_project_context", "arguments": {}}, denied=True)
    print("Revocation denied the next authenticated MCP context read with HTTP 401.", flush=True)
    if with_apple:
        read_on_mac(owner, path, revision_text, handle, editor_handle, url, private_text)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--with-apple", action="store_true", help="Also test the local Apple model and Vault CLI on this Mac.")
    options = parser.parse_args()
    with fresh_accounts() as (test_owner, test_editor):
        verify(test_owner, test_editor, options.with_apple)
