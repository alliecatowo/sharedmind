import argparse
import json
import sys
from getpass import getpass
from pathlib import Path

from sqlcipher3 import dbapi2 as sql

from .database import (
    SCHEMA_VERSION,
    VaultError,
    encode,
    export_snapshot,
    forget_snapshot,
    open_vault,
    source_info,
    write_transaction,
)
from .ingest import DEFAULT_INDEX_BYTES, import_file, index_snapshot
from .provider_sources import PROVIDERS
from .query import (
    conversation_nodes,
    list_conversations,
    list_snapshots,
    read_evidence,
    search,
)
from .reconcile import carry_forward, version_changes
from .recovery import backup_vault, verify_vault


def arguments():
    parser = argparse.ArgumentParser(
        description="SharedMind local encrypted conversation archive."
    )
    parser.add_argument(
        "--vault",
        type=Path,
        default=Path.home() / ".sharedmind-vault" / "personal.smvault",
    )
    parser.add_argument(
        "--passphrase-stdin",
        action="store_true",
        help="Read one passphrase line from standard input for automation.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    demo = sub.add_parser(
        "demo", help="Open a temporary example with two fictional conversations."
    )
    demo.add_argument("--no-open", action="store_true")
    sub.add_parser("init", help="Create a new encrypted vault.")
    verify = sub.add_parser("verify", help="Check Vault integrity without changing it.")
    verify.add_argument(
        "--deep",
        action="store_true",
        help="Also hash original bytes and verify evidence.",
    )
    backup = sub.add_parser(
        "backup", help="Create a verified encrypted copy at a new path."
    )
    backup.add_argument("output", type=Path)
    backup_passphrase = backup.add_mutually_exclusive_group()
    backup_passphrase.add_argument(
        "--new-passphrase",
        action="store_true",
        help="Enter a different backup passphrase twice in a terminal.",
    )
    backup_passphrase.add_argument(
        "--new-passphrase-stdin",
        action="store_true",
        help="Read two backup passphrase lines from stdin, after the unlock line if used.",
    )
    imp = sub.add_parser(
        "import",
        help="Capture an explicitly selected export, Markdown source, or Claude Code session.",
    )
    imp.add_argument("file", type=Path)
    imp.add_argument(
        "--account",
        default="personal",
        help="Private label to distinguish source accounts.",
    )
    imp.add_argument(
        "--provider",
        choices=PROVIDERS,
        default="chatgpt",
    )
    imp.add_argument(
        "--allow-multi-product",
        action="store_true",
        help="Capture every byte of a mixed Google Takeout ZIP locally, including other products.",
    )
    imp.add_argument("--index-mib", type=int, default=DEFAULT_INDEX_BYTES // (1024**2))
    picker = sub.add_parser(
        "import-ui", help="Choose export files in a private local import window."
    )
    picker.add_argument("--account", default="personal")
    picker.add_argument("--no-open", action="store_true", help="Print the local link.")
    sub.add_parser("snapshots", help="List saved files and coverage reports.")
    c = sub.add_parser("conversations", help="List current conversation versions.")
    c.add_argument("--account", default="personal")
    c.add_argument("--limit", type=int, default=30)
    c.add_argument("--offset", type=int, default=0)
    c = sub.add_parser(
        "conversation",
        help="Read a complete conversation version and all its branch refs.",
    )
    c.add_argument("version", type=int)
    c.add_argument("--account", default="personal")
    c = sub.add_parser(
        "changes", help="Compare a current version with the previous captured version."
    )
    c.add_argument("version", type=int)
    c.add_argument("--account", default="personal")
    c.add_argument("--limit", type=int, default=30)
    c.add_argument("--offset", type=int, default=0)
    c.add_argument("--review-offset", type=int, default=0)
    c.add_argument("--include-alternates", action="store_true")
    c.add_argument("--include-hidden", action="store_true")
    c = sub.add_parser(
        "carry-forward",
        help="Preview or explicitly carry a kept review to unchanged source evidence.",
    )
    c.add_argument("version", type=int, help="Current conversation version.")
    c.add_argument(
        "candidate", help="Kept candidate ID from the immediately previous version."
    )
    c.add_argument("--account", default="personal")
    c.add_argument(
        "--confirm", help="Confirm with the value from a fresh carry-forward preview."
    )
    q = sub.add_parser("search", help="Search visible messages on active branches.")
    q.add_argument("query")
    q.add_argument("--account", default="personal")
    q.add_argument("--limit", type=int, default=20)
    q.add_argument("--include-alternates", action="store_true")
    q.add_argument("--include-hidden", action="store_true")
    q.add_argument("--from-date", help="First UTC calendar date of a source turn.")
    q.add_argument("--through-date", help="Last UTC calendar date of a source turn.")
    q.add_argument(
        "--role",
        choices=(
            "user",
            "assistant",
            "tool",
            "system",
            "developer",
            "activity",
            "note",
        ),
    )
    q.add_argument("--provider", choices=PROVIDERS)
    q.add_argument(
        "--at-snapshot",
        type=int,
        help="Search the retained versions known at this import.",
    )
    q.add_argument("--match", choices=("all", "any", "phrase"), default="all")
    q = sub.add_parser(
        "show", help="Retrieve the original mapping node and snapshot location."
    )
    q.add_argument(
        "ref",
        help="A local source ref or an evidence ID from a reviewed memory export.",
    )
    q.add_argument(
        "--account", default="personal", help="Account label for an evidence ID."
    )
    q = sub.add_parser("export", help="Recover the exact original file to a new path.")
    q.add_argument("snapshot", type=int)
    q.add_argument("output", type=Path)
    q = sub.add_parser(
        "ocr",
        help="Ephemerally recognize one selected PNG/JPEG archive member on this Mac; never saves a memory.",
    )
    q.add_argument("snapshot", type=int)
    q.add_argument("member")
    q.add_argument("--account", required=True)
    q = sub.add_parser(
        "reindex", help="Rebuild a snapshot index from the encrypted original."
    )
    q.add_argument("snapshot", type=int)
    q.add_argument("--index-mib", type=int, default=DEFAULT_INDEX_BYTES // (1024**2))
    q = sub.add_parser(
        "forget",
        help="Delete one entire local snapshot and its otherwise-unreferenced index rows.",
    )
    q.add_argument("snapshot", type=int)
    q.add_argument("--confirm-snapshot", type=int, required=True)
    q = sub.add_parser(
        "compile",
        help="Review source-linked candidates and coverage for one conversation version.",
    )
    q.add_argument("version", nargs="?", type=int)
    q.add_argument(
        "--all",
        action="store_true",
        help="Compile current conversations incrementally, one version at a time.",
    )
    q.add_argument(
        "--rebuild",
        action="store_true",
        help="Re-run the same rules on previously compiled versions.",
    )
    q.add_argument("--account", default="personal")
    q = sub.add_parser(
        "suggest",
        help="Ask the on-device Apple model to propose exact excerpts from a current version.",
    )
    q.add_argument("version", type=int)
    q.add_argument("--account", default="personal")
    q.add_argument(
        "--limit",
        type=int,
        default=15,
        help="Inspect up to 30 turns per run; repeat to continue.",
    )
    q.add_argument(
        "--report",
        action="store_true",
        help="Read saved coverage without invoking a model.",
    )
    q.add_argument(
        "--offset", type=int, default=0, help="Start the report at this batch number."
    )
    q = sub.add_parser("browse", help="Open a session-only, local source viewer.")
    q.add_argument(
        "--review",
        action="store_true",
        help="Enable account-confirmed local review actions in this session.",
    )
    q.add_argument(
        "--no-open",
        action="store_true",
        help="Print the one-time loopback access link instead of launching a browser.",
    )
    q = sub.add_parser("reply", help="Prepare a reply from one reviewed local bank.")
    q.add_argument("bank")
    q.add_argument("--account", default="personal")
    q.add_argument(
        "--exchange", required=True, help="Incoming SharedMind conversation URL."
    )
    q.add_argument(
        "--no-open", action="store_true", help="Print the browser consent link."
    )
    q.add_argument("--allow-loopback-test", action="store_true", help=argparse.SUPPRESS)
    q = sub.add_parser(
        "candidates",
        help="List evidence-linked proposals awaiting review or already reviewed.",
    )
    q.add_argument("--account", default="personal")
    q.add_argument(
        "--status", choices=("pending", "kept", "dismissed"), default="pending"
    )
    q.add_argument("--limit", type=int, default=30)
    q.add_argument("--offset", type=int, default=0)
    q = sub.add_parser(
        "review", help="Keep, dismiss or reopen a single proposal in this local vault."
    )
    q.add_argument("id")
    q.add_argument("decision", choices=("kept", "dismissed", "pending"))
    q.add_argument("--account", default="personal")
    q.add_argument("--title")
    q.add_argument(
        "--text-file",
        type=Path,
        help="Optional file containing the owner's revised wording.",
    )
    q = sub.add_parser(
        "coverage",
        help="Audit source coverage, skipped turns, review decisions and bank membership.",
    )
    q.add_argument("--account", default="personal")
    q.add_argument(
        "--reason",
        help="List source turns with this reason, or versions marked uncompiled.",
    )
    q.add_argument("--limit", type=int, default=30)
    q.add_argument("--offset", type=int, default=0)
    q = sub.add_parser(
        "excerpt",
        help="Propose a source-linked passage using Unicode character offsets.",
    )
    q.add_argument("ref")
    q.add_argument("start", type=int)
    q.add_argument("end", type=int)
    q.add_argument("--account", default="personal")
    q = sub.add_parser(
        "history", help="Show owner decisions and wording changes for one candidate."
    )
    q.add_argument("id")
    q.add_argument("--account", default="personal")
    q.add_argument("--limit", type=int, default=30)
    q.add_argument("--offset", type=int, default=0)
    q = sub.add_parser(
        "correct",
        help="Replace a kept memory with another kept memory and record their relationship.",
    )
    q.add_argument("previous")
    q.add_argument("replacement")
    q.add_argument(
        "--effective-on",
        help="Optional owner-specified effective date in YYYY-MM-DD form.",
    )
    q.add_argument("--account", default="personal")
    q = sub.add_parser(
        "export-memories",
        help="Write reviewed entries to a new private JSON file for import or inspection.",
    )
    q.add_argument("output", type=Path)
    q.add_argument("--account", default="personal")
    q = sub.add_parser("members", help="Inspect files inside a stored export ZIP.")
    q.add_argument("snapshot", type=int)
    q.add_argument("--query", default="")
    q.add_argument("--limit", type=int, default=50)
    q.add_argument("--offset", type=int, default=0)
    q = sub.add_parser(
        "export-member", help="Copy one named ZIP member to an explicit new path."
    )
    q.add_argument("snapshot", type=int)
    q.add_argument("member")
    q.add_argument("output", type=Path)
    project = sub.add_parser("project", help="Use a read-only SharedMind project from this Mac.")
    ask = project.add_subparsers(dest="project_command", required=True).add_parser(
        "ask", help="Ask the on-device Apple model for a cited passage from one shared project."
    )
    ask.add_argument("question", nargs="?", help="Omit to read the question from a prompt or stdin.")
    ask.add_argument("--environment", choices=("production", "staging"), default="production")
    from .banks import register_arguments

    register_arguments(sub)
    return parser


def execute(db, args):
    command = args.command
    if command == "ocr":
        from .ocr import recognize

        return recognize(db, args.account, args.snapshot, args.member)
    if command == "bank":
        from .banks import execute_bank

        return execute_bank(db, args)
    if command == "init":
        return {"vault": str(args.vault), "schema": SCHEMA_VERSION}
    if command == "import":
        if args.file.is_file() and args.vault.samefile(args.file):
            raise VaultError("Choose an export file as the source.")
        return import_file(
            db,
            args.file,
            args.account,
            args.index_mib * 1024**2,
            provider=args.provider,
            allow_multi_product=args.allow_multi_product,
        )
    if command == "snapshots":
        return list_snapshots(db)
    if command == "conversations":
        return list_conversations(db, args.account, args.limit, args.offset)
    if command == "conversation":
        return conversation_nodes(db, args.account, args.version)
    if command == "changes":
        return version_changes(
            db,
            args.account,
            args.version,
            limit=args.limit,
            offset=args.offset,
            review_offset=args.review_offset,
            include_alternates=args.include_alternates,
            include_hidden=args.include_hidden,
        )
    if command == "carry-forward":
        return carry_forward(
            db, args.account, args.version, args.candidate, confirmation=args.confirm
        )
    if command == "search":
        return search(
            db,
            args.account,
            args.query,
            args.limit,
            args.include_alternates,
            args.include_hidden,
            from_date=args.from_date,
            through_date=args.through_date,
            role=args.role,
            provider=args.provider,
            at_snapshot=args.at_snapshot,
            match=args.match,
        )
    if command == "show":
        if args.ref.startswith("evidence_"):
            from .review import candidate_evidence

            return candidate_evidence(db, args.account, args.ref)
        return read_evidence(db, args.ref)
    if command == "export":
        export_snapshot(db, args.snapshot, args.output)
        return {
            "snapshot": args.snapshot,
            "original_file": str(args.output),
            "checksum_verified": True,
        }
    if command == "forget":
        if args.confirm_snapshot != args.snapshot:
            raise VaultError("Confirmation must match the snapshot being deleted.")
        forget_snapshot(db, args.snapshot)
        return {"forgotten_snapshot": args.snapshot}
    if command == "reindex":
        if args.index_mib < 1:
            raise VaultError("The index budget must be positive.")
        with write_transaction(db):
            info = source_info(db, args.snapshot)
            db.execute("DELETE FROM appearances WHERE snapshot=?", (args.snapshot,))
            report = index_snapshot(
                db,
                args.snapshot,
                info["byte_size"],
                info["filename"],
                info["account"],
                args.index_mib * 1024**2,
                provider=info["provider"],
            )
            db.execute(
                "UPDATE snapshots SET report=? WHERE id=?",
                (encode(report), args.snapshot),
            )
            db.execute(
                "DELETE FROM versions WHERE NOT EXISTS (SELECT 1 FROM appearances WHERE version=versions.id)"
            )
        return report
    if command == "compile":
        from .review import compile_account, compile_and_store

        if (args.version is not None) == args.all:
            raise VaultError("Choose a conversation version or --all.")
        if args.all:
            return compile_account(db, args.account, args.rebuild)
        return compile_and_store(db, args.account, args.version)
    if command == "suggest":
        from .suggestions import suggest, suggestion_report

        if args.report:
            return suggestion_report(db, args.account, args.version, offset=args.offset)
        if args.offset:
            raise VaultError(
                "Use --offset with --report to page through saved batches."
            )
        return suggest(db, args.account, args.version, limit=args.limit)
    if command == "coverage":
        from .coverage import coverage_items, coverage_report

        if args.reason:
            return coverage_items(
                db, args.account, args.reason, args.limit, args.offset
            )
        return coverage_report(db, args.account)
    if command == "excerpt":
        from .review import select_excerpt

        return select_excerpt(db, args.account, args.ref, args.start, args.end)
    if command == "history":
        from .review import review_history

        return review_history(db, args.account, args.id, args.limit, args.offset)
    if command == "correct":
        from .review import correct

        return correct(
            db,
            args.account,
            args.previous,
            args.replacement,
            effective_on=args.effective_on,
        )
    if command == "candidates":
        from .review import candidates

        return candidates(db, args.account, args.status, args.limit, args.offset)
    if command == "review":
        from .review import decide

        wording = None
        if args.text_file:
            with args.text_file.open(encoding="utf-8") as source:
                wording = source.read(4001)
        return decide(db, args.account, args.id, args.decision, args.title, wording)
    if command == "export-memories":
        from .review import export_reviewed

        return export_reviewed(db, args.account, args.output)
    if command == "members":
        from .attachments import list_members

        return list_members(db, args.snapshot, args.query, args.limit, args.offset)
    if command == "export-member":
        from .attachments import export_member

        return export_member(db, args.snapshot, args.member, args.output)
    raise VaultError("Unknown command.")


def main(argv=None):
    args = arguments().parse_args(argv)
    args.vault = args.vault.expanduser()
    try:
        if args.command == "project":
            from .project_ask import run_project_ask

            return run_project_ask(args)
        if args.command == "demo":
            from .demo import run_demo

            run_demo(open_browser=not args.no_open)
            return 0
        if args.command == "reply":
            from .local_reply import run_local_reply

            return run_local_reply(args)
        if args.command == "bank" and args.bank_command in (
            "serve",
            "connect",
            "attach",
        ):
            from .bank_mcp import run_bank_mcp

            return run_bank_mcp(args)
        if args.passphrase_stdin:
            secret = sys.stdin.readline().rstrip("\r\n")
        elif sys.stdin.isatty():
            secret = getpass("Vault passphrase: ")
            if args.command == "init" and secret != getpass("Repeat passphrase: "):
                raise VaultError("The two passphrases differ.")
        else:
            raise VaultError(
                "Use a terminal for the passphrase, or provide it via --passphrase-stdin."
            )
        if args.command == "browse":
            from .viewer import serve

            serve(args.vault, secret, open_browser=not args.no_open, review=args.review)
            return 0
        if args.command == "import-ui":
            from .import_ui import serve_import

            serve_import(
                args.vault, secret, args.account, open_browser=not args.no_open
            )
            return 0
        if args.command == "verify":
            with open_vault(args.vault, secret, readonly=True, allow_legacy=True) as db:
                report = verify_vault(db, deep=args.deep)
            print(json.dumps(report, indent=2))
            return int(not report["ok"])
        if args.command == "backup":
            with open_vault(args.vault, secret, readonly=True, allow_legacy=True) as db:
                backup_secret = _backup_passphrase(args, secret)
                report = backup_vault(db, args.output, backup_secret)
            print(json.dumps({"created": True, "verification": report}, indent=2))
            return 0
        readonly = (
            args.command == "changes"
            or (args.command == "carry-forward" and args.confirm is None)
            or (args.command == "bank" and args.bank_command == "ask")
        )
        with open_vault(
            args.vault,
            secret,
            create=args.command == "init",
            readonly=readonly or args.command == "ocr",
        ) as db:
            print(json.dumps(execute(db, args), ensure_ascii=False, indent=2))
            return 0
    except (VaultError, OSError, sql.Error, ValueError) as e:
        print(f"Vault error: {e}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Interrupted.", file=sys.stderr)
        return 130


def _backup_passphrase(args, source_secret):
    if args.new_passphrase_stdin:
        first = sys.stdin.readline().rstrip("\r\n")
        repeat = sys.stdin.readline().rstrip("\r\n")
    elif args.new_passphrase:
        if not sys.stdin.isatty():
            raise VaultError(
                "Use a terminal or --new-passphrase-stdin for a different backup passphrase."
            )
        first = getpass("New backup passphrase: ")
        repeat = getpass("Repeat backup passphrase: ")
    else:
        return source_secret
    if not first or first != repeat:
        raise VaultError("Enter the same nonempty backup passphrase twice.")
    return first


if __name__ == "__main__":
    sys.exit(main())
