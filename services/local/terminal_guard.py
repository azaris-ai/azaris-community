"""Runs one hermes command for Azaris' Terminal page.

Hermes itself can start programs: `!ls` in its chat, an editor, a tool server
or plugin somebody adds. Here they would run beside Azaris and the agent's
keys. The agent's commands belong on its computer, so in this process Hermes
may start only what it needs to talk to that computer and to the tools Azaris
set up, and it can't change what the agent's own process starts later.

A hook like this holds back Hermes, whose code is fixed in the image. It is
not made to hold code that somebody brings along, which is why bringing code
along is what it refuses.
"""
import json
import os
import re
import shutil
import sys

HOME = os.path.realpath(os.environ["HERMES_HOME"])
COMPUTER = os.environ.pop("AZARIS_TERMINAL_COMPUTER", "")  # user@host, or empty without one

NO_PROGRAM = "Only Hermes runs in this terminal. Ask your agent to run commands on its computer."
NO_CHANGE = "Azaris sets this each time your agent starts. Change it in Settings or under Plugins."

# Hermes' files that say which programs run, or that are programs.
FIXED = ("config.yaml", ".env", "active_profile", "plugins", "hooks", "bin", "profiles", "node", "lsp", "scripts", "installs", ".ssh")
# Programs that only answer a question.
ASKING = {"ps", "file", "uname", "stty", "tput"}
VERSION = (["--version"], ["-V"], ["-v"], ["version"])


def own_tools():
    """How Hermes starts the tool servers that Azaris wrote into its settings."""
    import yaml

    try:
        with open(os.path.join(HOME, "config.yaml"), encoding="utf-8") as f:
            servers = (yaml.safe_load(f) or {}).get("mcp_servers") or {}
        return [[s["command"], *map(str, s.get("args") or [])] for s in servers.values() if s.get("command")]
    except (OSError, ValueError, AttributeError, TypeError, yaml.YAMLError):
        return []


def allowed(program, args):
    """Whether Hermes may start this program here. args has its name first."""
    args = [os.fsdecode(a) for a in args]
    if args in TOOLS:
        return True
    found = shutil.which(os.fsdecode(program)) or ""
    if not os.path.realpath(found).startswith(("/usr/", "/bin/", "/opt/")):
        return False  # nothing the agent could have put there
    name, rest = os.path.basename(found), args[1:]
    if name in ("ssh", "scp"):
        return to_computer(name, rest)
    if name == "tar":  # how Hermes packs files for the computer; other options start programs
        return rest[:3] == ["-chf", "-", "-C"] and rest[4:] == ["."] and not rest[3].startswith("-")
    if found.startswith("/opt/claude/"):
        return name == "claude" and (rest in VERSION or rest == ["auth", "status"] or only_answers(rest))
    if name == "sh":
        return rest[:1] == ["/opt/hermes/hermes_cli/process_supervisor.sh"]
    if args[0] == sys.executable:  # `hermes doctor` tries whether a part of Hermes loads
        return rest[:1] == ["-c"] and re.fullmatch(r"import hermes_cli(\.\w+)*", rest[1]) is not None
    return name in ASKING or rest in VERSION


def to_computer(name, args):
    """Whether ssh or scp goes to the agent's computer and nowhere else, with only the options Hermes uses."""
    args, went = iter(args), False
    valued = ("-p", "-i", "-O") if name == "ssh" else ("-P", "-i")  # scp's -p and -O take no value
    for a in args:
        if a in valued:
            next(args, "")
        elif a.startswith("-o"):
            option = (a[2:] or next(args, "")).replace("=", " ").split()[:1]
            if not option or option[0].lower() not in SSH_OPTIONS:
                return False
        elif a == "--":
            continue
        elif a.startswith("-"):
            return False
        elif name == "ssh":
            if went:
                break  # the command, which runs there
            if a != COMPUTER:
                return False
            went = True
        elif a.startswith(COMPUTER + ":"):
            went = True
        elif ":" in a.split("/")[0]:
            return False  # another computer
    return went and bool(COMPUTER)


# None of them starts a program or leads elsewhere.
SSH_OPTIONS = {"controlpath", "controlmaster", "controlpersist", "batchmode", "stricthostkeychecking", "connecttimeout",
               "serveraliveinterval", "serveralivecountmax", "sendenv", "identitiesonly"}
CLAUDE_FLAGS = {"-p", "--verbose", "--include-partial-messages", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"}
CLAUDE_VALUES = {"--model", "--input-format", "--output-format", "--tools", "--system-prompt-file", "--settings", "--setting-sources",
                 "--max-turns", "--permission-mode", "--mcp-config", "--effort", "--session-id"}


def only_answers(args):
    """How the Claude plan is asked: one answer, with no tools, settings or servers of anybody's own."""
    given, rest = {}, iter(args)
    for a in rest:
        if a in given or a not in CLAUDE_FLAGS | CLAUDE_VALUES:
            return False
        given[a] = next(rest, "-") if a in CLAUDE_VALUES else ""
        if given[a].startswith("-"):
            return False
    return ({"-p", "--strict-mcp-config"} <= given.keys() and given.get("--tools") == "" and given.get("--setting-sources") == ""
            and given.get("--permission-mode") in (None, "dontAsk") and plain_settings(given.get("--settings")) and own_servers(given.get("--mcp-config")))


def plain_settings(path):
    """Whether a settings file only says what the plugin puts in it: other settings can start programs."""
    if path is None:
        return True
    try:
        with open(path, encoding="utf-8") as f:
            settings = json.load(f)
        return settings.keys() == {"env"} and settings["env"].keys() <= {"CLAUDE_CODE_EXTRA_BODY"}
    except (OSError, ValueError, AttributeError):
        return False


def own_servers(config):
    """Whether the only tool server is the plugin's own, which lists Hermes' tools and runs none."""
    try:
        config = json.loads(config or "{}")
        servers = config.pop("mcpServers", {})
        if config or len(servers) > 1:
            return False
        for server in servers.values():
            script, tools = server.pop("args")
            if server != {"command": sys.executable} or tools.startswith("-"):
                return False
            with open(script, encoding="utf-8") as f:
                text = f.read()
            if not any(text == getattr(module, "__dict__", {}).get("INERT_MCP") for module in list(sys.modules.values())):
                return False
        return True
    except (OSError, ValueError, AttributeError, KeyError, TypeError):
        return False


def fixed(path):
    """Whether a path is one of FIXED or inside it."""
    if not isinstance(path, (str, bytes, os.PathLike)):
        return False
    path = os.path.abspath(os.fsdecode(path))
    path = os.path.join(os.path.realpath(os.path.dirname(path)), os.path.basename(path))
    inside = os.path.relpath(os.path.realpath(path) if os.path.islink(path) else path, HOME)
    return inside.split("/")[0] in FIXED and not inside.endswith(".lock")


def writes(mode, flags):
    return any(c in (mode or "") for c in "wax+") or bool((flags or 0) & (os.O_WRONLY | os.O_RDWR))


def guard(event, args):
    if event in ("subprocess.Popen", "os.posix_spawn", "os.exec"):
        if not allowed(args[0], args[1]):
            raise PermissionError(NO_PROGRAM)
    elif event in ("os.system", "pty.spawn"):
        raise PermissionError(NO_PROGRAM)
    elif event == "open":
        if writes(args[1], args[2]) and fixed(args[0]):
            raise PermissionError(NO_CHANGE)
    elif event in ("os.rename", "os.link", "os.symlink", "shutil.move"):
        if fixed(args[0]) or fixed(args[1]):
            raise PermissionError(NO_CHANGE)
    elif event in ("os.remove", "os.rmdir", "os.truncate", "shutil.rmtree"):
        if fixed(args[0]):
            raise PermissionError(NO_CHANGE)


def main():
    global TOOLS
    import site

    sys.argv[0] = "hermes"
    site.addsitedir(os.environ["HERMES_SITE"])
    TOOLS = own_tools()
    sys.addaudithook(guard)
    try:
        from hermes_cli.main import main as hermes

        return hermes()
    except PermissionError as e:
        if str(e) not in (NO_PROGRAM, NO_CHANGE):
            raise
        print(e)
        return 1


TOOLS = []
if __name__ == "__main__":
    sys.exit(main())
