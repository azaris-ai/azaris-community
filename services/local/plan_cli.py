#!/opt/hermes/.venv/bin/python
"""Run the provider CLI on the plan sign-ins that every agent shares."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import pty
import select
import time
import subprocess
import sys

CLAUDE = "claude-plan"


def select_home():
    base = Path(os.environ["AZARIS_PLANS"])
    home, config = base / "hermes", base / "claude"
    if home.resolve() != home or not home.is_dir() or config.resolve() != config:
        raise ValueError("Invalid plans folder")
    os.chdir(home)
    os.umask(0o077)
    os.environ.update(HOME=str(home), HERMES_HOME=str(home),
                      HERMES_WRITE_SAFE_ROOT=str(home), CLAUDE_CONFIG_DIR=str(config))
    # Never let an API key count as a paid plan, including during a switch.
    for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"):
        os.environ.pop(key, None)


def account_mark(*who):
    who = [str(part) for part in who if part]
    return hashlib.sha256("\n".join(who).encode()).hexdigest()[:16] if who else ""


def status():
    # Return only the expiry (0: the CLI renews it), a mark that is the same for the
    # same account, and Claude's plan. Never who that is, or a token.
    # Claude Code renews a sign-in that is about to end here. One that was
    # cut off meanwhile leaves a lock, which it never removes itself.
    lock = Path(os.environ["CLAUDE_CONFIG_DIR"]) / ".oauth_refresh.lock"
    if lock.is_dir() and time.time() - lock.stat().st_mtime > 60:
        lock.rmdir()
    result = subprocess.run(["claude", "auth", "status", "--json"], capture_output=True, timeout=20)
    record = json.loads(result.stdout)
    if (result.returncode == 0 and record.get("loggedIn") is True
            and record.get("authMethod") == "claude.ai"
            and record.get("apiProvider", "firstParty") == "firstParty"
            and record.get("subscriptionType") in ("pro", "max", "ultra", "team", "enterprise")):
        who = [record.get("email"), record.get("orgId")] if record.get("email") else []
        return " ".join(filter(None, ["0", account_mark(*who), record["subscriptionType"]]))
    return None


# Claude Code prints an OSC-8 hyperlink followed by the same URL in plain
# text. Wait for a complete line so a split read never truncates the URL.
ANSI = re.compile(rb"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][A-Za-z0-9]")
LINK = re.compile(rb"https://(?:claude\.ai|platform\.claude\.com|console\.anthropic\.com)/oauth/authorize\?[^\s\x00-\x1f]+")


def web_login():
    # The Go parent owns the process group and the 15 minute deadline. Keep
    # the PTY entirely in memory. Never forward terminal output or echo codes.
    os.environ.update(TERM="xterm-256color", BROWSER="/bin/false", NO_COLOR="1",
                      DISABLE_AUTOUPDATER="1")
    master, slave = pty.openpty()
    proc = subprocess.Popen(["claude", "auth", "login", "--claudeai"],
                            stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)
    sent_link = submitted = False
    output = b""
    deadline = time.monotonic() + 15 * 60
    try:
        while time.monotonic() < deadline and proc.poll() is None:
            ready, _, _ = select.select([master] if submitted else [master, 0], [], [], 0.25)
            if master in ready:
                try:
                    chunk = os.read(master, 8192)
                except OSError:
                    break
                if not chunk:
                    break
                if not sent_link:
                    output = (output + chunk)[-32768:]
                    lines = output.split(b"\n")
                    output = lines.pop()
                    for line in lines:
                        url = LINK.search(ANSI.sub(b"", line))
                        if url:
                            print(url.group().decode("ascii"), flush=True)
                            sent_link = True
                            output = b""
                            break
            if 0 in ready:
                code = sys.stdin.buffer.readline(514)
                if not sent_link or not re.fullmatch(rb"[!-~]{1,512}\n", code):
                    return 1
                os.write(master, code[:-1] + b"\r")
                del code
                submitted = True
        return 0 if submitted and proc.wait(timeout=2) == 0 else 1
    finally:
        os.close(master)
        if proc.poll() is None:
            proc.kill()
        proc.wait()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("web-login", "status", "disconnect"))
    parser.add_argument("provider", choices=(CLAUDE,))
    args = parser.parse_args()
    select_home()
    if args.action == "web-login":
        return web_login()
    if args.action == "disconnect":
        subprocess.run(["claude", "auth", "logout"], check=True, capture_output=True, timeout=20)
    print(status() or "offline")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit("Unable to verify the local provider session.")
