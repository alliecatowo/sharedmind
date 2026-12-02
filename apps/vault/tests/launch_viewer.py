"""Disposable synthetic encrypted fixture for the optional browser regression."""

import json
import tempfile
from pathlib import Path

from sharedmind_vault.database import open_vault
from sharedmind_vault.ingest import import_file
from sharedmind_vault.viewer import serve

with tempfile.TemporaryDirectory(prefix="sharedmind-viewer-test-") as directory:
    path = Path(directory)
    fixture = json.loads(
        (Path(__file__).parent / "fixtures/chatgpt-branches.json").read_text()
    )
    fixture["mapping"]["active"]["message"]["content"]["parts"].append(
        "<script>window.__sourceExecuted=true</script>"
    )
    source = path / "synthetic.json"
    source.write_text(json.dumps([fixture]))
    vault = path / "synthetic.smvault"
    with open_vault(vault, "synthetic browser fixture only", create=True) as db:
        import_file(db, source, "Synthetic account")
    serve(vault, "synthetic browser fixture only", open_browser=False)
