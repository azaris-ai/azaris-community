# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Azaris LLC. The Commons Clause does not apply to this file, which
# builds and runs Honcho (AGPL).
"""Runs the agents' long-term memory: Honcho's server, its worker, and the
model that searches. When one of them ends, all do, and Docker starts anew.

The app makes the key that both sides know and leaves it in a small volume. It
can come later than this container, and it changes when that volume was lost.
"""
import hashlib
import hmac
import os
import signal
import subprocess
import sys
import time

KEY = "/run/link/key"


def read_key():
    try:
        with open(KEY) as f:
            key = f.read().strip()
        return key if len(key) == 64 else ""
    except OSError:
        return ""


def secret(key, use):
    """As memorySecret in services/local/learned.go."""
    return hmac.new(key.encode(), use.encode(), hashlib.sha256).hexdigest()


def main():
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    while not (key := read_key()):
        time.sleep(1)
    python = "/app/.venv/bin/python"
    env = {**os.environ, "AUTH_JWT_SECRET": secret(key, "honcho"), "LLM_OPENAI_API_KEY": secret(key, "bridge")}
    for step in (["scripts/provision_db.py"], ["scripts/configure_embeddings.py", "--yes"]):
        for wait in (2, 4, 8, 16, 0):  # the database may still be starting
            if subprocess.run([python, *step], env=env).returncode == 0:
                break
            if not wait:
                return 1
            time.sleep(wait)
    running = [
        subprocess.Popen(["/opt/search/bin/python", "-I", "/opt/search/search.py"], env={"PATH": "/usr/bin:/bin", "HOME": "/tmp"}),
        subprocess.Popen([python, "-m", "src.deriver"], env={**env, "DB_POOL_SIZE": "2"}),
        subprocess.Popen(["/app/.venv/bin/fastapi", "run", "--host", "0.0.0.0", "src/main.py"], env=env),
    ]
    try:
        while all(p.poll() is None for p in running) and read_key() in ("", key):
            time.sleep(2)
        return 1
    finally:
        for p in running:
            p.terminate()
        for p in running:
            try:
                p.wait(8)
            except subprocess.TimeoutExpired:
                p.kill()


if __name__ == "__main__":
    sys.exit(main())
