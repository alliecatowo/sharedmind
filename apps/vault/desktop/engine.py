"""Bundled local engine. Release the vault if the launcher is closed or killed."""

import os
import signal
import threading
import time

from sharedmind_vault.cli import main


def watch_parent(parent):
    while os.getppid() == parent:
        time.sleep(0.5)
    os.kill(os.getpid(), signal.SIGINT)


if __name__ == "__main__":
    parent = os.environ.get("SHAREDMIND_DESKTOP_PARENT")
    if parent:
        threading.Thread(target=watch_parent, args=(int(parent),), daemon=True).start()
    raise SystemExit(main())
