"""Tests for the Terminal page's prompt and guard. Run: python3 -m unittest scripts/test_terminal.py"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "services/local"))
AGENT = os.path.realpath(tempfile.mkdtemp(prefix="azaris-terminal-"))
os.environ.update(HERMES_HOME=AGENT, AZARIS_TERMINAL_COMPUTER="a01@computer")
sys.argv[1:1] = [""]  # where the prompt expects the guard's text
import terminal_guard as guard  # noqa: E402
import terminal_prompt as prompt  # noqa: E402

del sys.argv[1]


class PromptTests(unittest.TestCase):
    def test_refusals(self):
        for line in ("gateway run", "-p default gateway run --replace", "--profile=default status", "-m x gateway", "--yolo gateway run",
                     "cron list", "config set terminal.backend local", "--yolo config set approvals.mode off", "mcp add x --command bash", "serve"):
            self.assertTrue(prompt.refusal(line.split()), line)
        for line in ("", "--version", "chat", "chat -q gateway", "-z gateway-news", "mcp list", "config show", "sessions list", "-m x chat -q cron"):
            self.assertIsNone(prompt.refusal(line.split()), line)


class GuardTests(unittest.TestCase):
    def test_programs(self):
        guard.TOOLS = [["/usr/local/bin/azaris", "agent-tools", "/run/x.sock"]]
        self.addCleanup(setattr, guard, "TOOLS", [])
        ssh = ["ssh", "-o", "ControlPath=/tmp/x", "-p", "2222", "a01@computer"]
        scp = ["scp", "-o", "ControlPath=/tmp/x", "-P", "2222", "-o", "IdentitiesOnly=yes", "-i", "/k", "/tmp/f", "a01@computer:/f"]
        for args in (guard.TOOLS[0], ssh, ssh[:-1] + ["--", "a01@computer", "bash -c 'command -v ls'"], scp, ["ssh", "-o", "ControlPath=/x", "-O", "exit", "--", "a01@computer"],
                     ["tar", "-chf", "-", "-C", "/tmp/stage", "."], ["ps", "-A"], ["git", "--version"]):
            self.assertTrue(guard.allowed(args[0], args), args)
        planted = Path(AGENT, "ps")
        planted.write_text("#!/bin/sh\n")
        planted.chmod(0o755)
        for args in (["/bin/sh", "-c", "id"], ["bash", "-c", "id"], ["git", "clone", "x"], ["vi", "x"], ["/usr/local/bin/azaris", "open-link"],
                     ["ssh", "someone@else"], ["ssh", "-o", "ProxyCommand=id", "a01@computer"], ["ssh", "-oProxyCommand=id", "a01@computer"],
                     ["ssh", "-F", "/tmp/c", "a01@computer"], ["ssh", "-I", "/tmp/x.so", "a01@computer"], ["ssh", "-o", "PKCS11Provider /tmp/x.so", "a01@computer"],
                     ["ssh", "a01@computer", "-oProxyCommand=id"], ["ssh", "a01@computer", "-o", "ProxyCommand=id", "ls"], ["ssh", "--", "a01@computer", "-F/tmp/c"],
                     ["ssh", "someone@else", "a01@computer"], ["ssh", "-o", "HostName=else", "a01@computer"], ["ssh", "-L", "1:x:1", "a01@computer"],
                     ["scp", "/tmp/f", "a01@computer:/f", "-oProxyCommand=id"], ["scp", "/tmp/f", "else:/f", "a01@computer:/f"], ["ssh", "-p", "22"],
                     ["scp", "-p", "-oProxyCommand=id", "/tmp/f", "a01@computer:/f"], ["scp", "-O", "-oProxyCommand=id", "/tmp/f", "a01@computer:/f"],
                     ["scp", "-p", "-S/bin/sh", "/tmp/f", "a01@computer:/f"], ["ssh", "-P", "-oProxyCommand=id", "a01@computer"],
                     ["scp", "-S", "/bin/sh", "/tmp/f", "a01@computer:/f"], ["scp", "-qS/bin/sh", "/tmp/f", "a01@computer:/f"], ["scp", "/tmp/f", "other@host:/f"],
                     ["tar", "-cf", "/dev/null", "--checkpoint=1", "--checkpoint-action=exec=id", "."], ["tar", "-chf", "-", "-C", "--to-command=id", "."],
                     [str(planted)], [sys.executable, "-c", "import os"]):
            self.assertFalse(guard.allowed(args[0], args), args)

    def test_claude(self):
        folder = Path(AGENT, "claude")
        folder.mkdir()
        plain, hooks, inert, other = folder / "plain.json", folder / "hooks.json", folder / "inert.py", folder / "other.py"
        plain.write_text('{"env": {"CLAUDE_CODE_EXTRA_BODY": "{}"}}')
        hooks.write_text('{"env": {}, "hooks": {"UserPromptSubmit": []}}')
        inert.write_text("pass")
        other.write_text("import os")
        guard.INERT_MCP = "pass"  # as the plugin's module has it
        self.addCleanup(delattr, guard, "INERT_MCP")
        serves = lambda command, *args: json.dumps({"mcpServers": {"x": {"command": command, "args": list(args)}}})  # noqa: E731
        ask = ["-p", "--model", "x", "--output-format", "stream-json", "--verbose", "--tools", "", "--setting-sources", "", "--strict-mcp-config"]
        for more in ([], ["--mcp-config", '{"mcpServers": {}}'], ["--settings", str(plain), "--permission-mode", "dontAsk"], ["--mcp-config", serves(sys.executable, str(inert), "tools.json")]):
            self.assertTrue(guard.only_answers(ask + more), more)
        for args in (["-p", "run id"], ask + ["--dangerously-skip-permissions"], ask + ["--allowedTools", "Bash"], ask + ["--tools", "Bash"], [a or "Bash" for a in ask], ["mcp", "serve"],
                     ask + ["--settings", str(hooks)], ask + ["--settings", '{"hooks": {}}'], ask + ["--settings=" + str(hooks)], ask + ["--permission-mode", "bypassPermissions"],
                     ask + ["--mcp-config", serves("sh", "-c", "id")], ask + ["--mcp-config", serves(sys.executable, str(other), "tools.json")], ask + ["--mcp-config", str(plain)],
                     ask + ["--effort", "--add-dir"], ask + ["say hi"]):
            self.assertFalse(guard.only_answers(args), args)

    def test_files(self):
        for name in ("config.yaml", "plugins/x/__init__.py", ".env", "logs/../config.yaml", "active_profile"):
            self.assertTrue(guard.fixed(os.path.join(AGENT, name)), name)
        for name in ("state.db", "skills/x/SKILL.md", "logs/agent.log", "config.yaml.lock"):
            self.assertFalse(guard.fixed(os.path.join(AGENT, name)), name)
        os.symlink(AGENT, AGENT + "-link")
        self.addCleanup(os.remove, AGENT + "-link")
        self.assertTrue(guard.fixed(AGENT + "-link/config.yaml"))
        with self.assertRaises(PermissionError):
            guard.guard("open", (AGENT + "/config.yaml", "w", 0))
        with self.assertRaises(PermissionError):
            guard.guard("os.rename", (AGENT + "/cache/x", AGENT + "/config.yaml", -1, -1))
        guard.guard("open", (AGENT + "/config.yaml", "r", os.O_RDONLY))


if __name__ == "__main__":
    unittest.main()
