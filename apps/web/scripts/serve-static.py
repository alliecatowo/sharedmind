"""Local-only static export server used by browser tests."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


class BrowserTestServer(ThreadingHTTPServer):
    # Chromium opens concurrent connections for Next's split JS bundles. The
    # default Python accept backlog of five can reset those cold-start requests.
    request_queue_size = 128
    daemon_threads = True


with BrowserTestServer(
    ("127.0.0.1", 3000),
    partial(QuietHandler, directory=str(Path("out").resolve())),
) as server:
    server.serve_forever()
