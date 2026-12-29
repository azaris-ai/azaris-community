"""The prompt on Azaris' Terminal page. It runs hermes commands and nothing else."""
import os
import shlex
import signal
import subprocess
import sys

try:
    import readline  # noqa: F401  (arrow keys and history)
except ImportError:
    pass

GUARD = sys.argv[1]  # terminal_guard.py, which runs one command
HERMES = "/opt/hermes"
HELP = """Hermes commands. Some common ones:

  hermes chat              talk to your agent here
  hermes status            what is configured and running
  hermes doctor            find out what is wrong
  hermes skills list       the skills your agent has
  hermes mcp list          the tools it can use
  hermes sessions list     its conversations
  hermes --help            everything else

Azaris sets the model, its key and the tools each time your agent starts, so
change those in Settings. Type `exit` to close the session."""

SETTINGS = "Azaris sets this each time your agent starts. Change it in Settings."
ELSEWHERE = {
    "gateway": "Azaris runs the gateway. Use Settings to stop, start or restart your agent.",
    "cron": "Hermes' own schedules are off here. Use Routines instead.",
    "update": "Hermes is part of Azaris. Update Azaris instead.",
    "uninstall": "Hermes is part of Azaris and can't be removed on its own.",
    "profile": "Each agent in Azaris is on its own. Create another agent instead.",
    "import": "A Hermes backup can't be put back from here.",
    "setup": SETTINGS,
}
SERVERS = {"dashboard", "serve", "webapp", "desktop", "gui", "proxy", "acp", "cloud"}
CHANGES = {"config": {"set", "unset", "edit", "migrate"}, "mcp": {"add", "remove", "rm"}, "plugins": {"install", "enable", "disable", "remove", "update"}}


def refusal(args):
    """Why these arguments don't run here, or None."""
    after_option = False
    for i, arg in enumerate(args):
        if arg.startswith("-"):
            if arg in ("-p", "--profile") or arg.startswith("--profile="):
                return ELSEWHERE["profile"]
            after_option = "=" not in arg
            continue
        if arg in ELSEWHERE:
            return ELSEWHERE[arg]
        if arg in SERVERS:
            return "`hermes %s` can't be opened from here." % arg
        if CHANGES.get(arg, set()) & set(args[i + 1:i + 2]):
            return "Tools and plugins are under Plugins in Azaris." if arg != "config" else SETTINGS
        if not after_option:
            return None
        after_option = False  # this may be the option's value and not the command
    return None


def run(args):
    """Runs one hermes command the way its own launcher does, but guarded."""
    packages = HERMES + "/.venv/lib/python%d.%d/site-packages" % sys.version_info[:2]
    code = os.memfd_create("hermes")
    os.write(code, GUARD.encode())
    env = dict(os.environ, PYTHONPATH=HERMES + ":" + packages, HERMES_SITE=packages)
    try:
        subprocess.call([sys.executable, "-P", "/proc/self/fd/%d" % code, *args], env=env, pass_fds=[code],
                        preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
    finally:
        os.close(code)


def main():
    print("\x1b[1mAzaris terminal\x1b[0m: Hermes commands for this agent.")
    print("Type `help` for common commands, `exit` to close.\n")
    while True:
        try:
            line = input("\001\x1b[36m\002azaris\001\x1b[0m\002$ ").strip()
        except EOFError:
            print()
            return
        except KeyboardInterrupt:
            print()
            continue
        if not line:
            continue
        if line in ("exit", "quit"):
            return
        if line in ("help", "?"):
            print(HELP)
            continue
        try:
            parts = shlex.split(line)
        except ValueError:
            print("That has an open quote.")
            continue
        if parts[0] != "hermes":
            print("Only hermes commands work here, and `%s` isn't one. Try `help`." % parts[0])
            continue
        why = refusal(parts[1:])
        if why:
            print(why)
            continue
        # Ctrl-C is for the command while it runs, not for this prompt.
        before = signal.signal(signal.SIGINT, signal.SIG_IGN)
        try:
            run(parts[1:])
        except OSError:
            print("That command couldn't start.")
        finally:
            signal.signal(signal.SIGINT, before)


if __name__ == "__main__":
    main()
