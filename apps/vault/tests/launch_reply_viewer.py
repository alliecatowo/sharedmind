"""Fictional loopback-only viewer used by the two-owner browser test."""

import secrets
import tempfile
from pathlib import Path

from sharedmind_vault import bank_answers, banks, coverage, query, review
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import seed
from sharedmind_vault.local_reply import HostedReply, parse_exchange_url
from sharedmind_vault.reply_viewer import ReplyViewer
from sharedmind_vault.viewer import _VaultServer

if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        key = secrets.token_urlsafe(24)
        with open_vault(seed(Path(folder), key), key) as db:
            server = _VaultServer(
                db,
                query,
                review_mode=True,
                review_api=review,
                bank_api=banks,
                coverage_api=coverage,
                answer_api=bank_answers,
                vault_error=VaultError,
            )
            server.reply = ReplyViewer(
                client_factory=lambda url: HostedReply(
                    parse_exchange_url(url, allow_loopback_test=True),
                    allow_loopback_test=True,
                )
            )
            print(server.origin + "/#" + server.bootstrap, flush=True)
            server.serve_forever()
