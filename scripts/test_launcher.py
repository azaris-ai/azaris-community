"""Run the actual launcher with an isolated PATH, without Docker or a browser."""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

DOCKER = r"""
echo "docker $*" >>"$LOG"
case "$1 $2" in
  "context inspect") echo "$ENDPOINT" ;;
  "info --format") exit "$INFO_RC" ;;
  "compose version") exit 0 ;;
  "compose -f")
    [ "$PWD" = "$APP" ] || exit 2
    [ "$COMPOSE_DISABLE_ENV_FILE" = 1 ] || exit 2
    [ -z "$COMPOSE_FILE$COMPOSE_ENV_FILES$COMPOSE_PROJECT_NAME$COMPOSE_REMOVE_ORPHANS" ] || exit 2
    case "$*" in
      'compose -f compose.yaml up --build --detach --no-deps --no-recreate replay') exit "$UP_RC" ;;
      'compose -f compose.yaml port replay 3210') echo "$BIND" ;;
      *) exit 2 ;;
    esac ;;
  *) exit 2 ;;
esac
"""

CURL = r"""
echo "curl $*" >>"$LOG"
count=0
if [ -f "$COUNT" ]; then read -r count <"$COUNT"; fi
echo "$((count+1))" >"$COUNT"
[ "$count" -ge "$WAIT" ] || exit 7
case "$RESPONSE" in
  replay) printf '%s\n200' '{"configured":false,"connected":true,"managed":false,"mode":"replay"}' ;;
  live) printf '%s\n200' '{"configured":true,"connected":true,"managed":true,"mode":"live"}' ;;
  redirect) printf '%s\n302' '{"configured":false,"connected":true,"managed":false,"mode":"replay"}' ;;
  unexpected) printf 'do-not-echo-response\n200' ;;
  timeout) exit 28 ;;
esac
"""


class LauncherTest(unittest.TestCase):
    def launch(self, success=True, **overrides):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            app = base / "Community Folder"
            app.mkdir()
            script = app / "Start Azaris.command"
            shutil.copy(ROOT / script.name, script)
            log = base / "log"
            log.touch()
            commands = {
                "docker": DOCKER,
                "curl": CURL,
                "uname": 'echo "$OS"',
                "sleep": "exit 0",
                "dirname": 'echo "${1%/*}"',
            }
            for opener in ("open", "xdg-open", "cmd.exe"):
                commands[opener] = f'echo "browser {opener} $*" >>"$LOG"'
            for name, source in commands.items():
                exe = base / name
                exe.write_text("#!/bin/sh\n" + source + "\n")
                exe.chmod(0o755)
            env = dict(PATH=str(base), LOG=str(log), APP=str(app), OS="Darwin",
                       ENDPOINT="unix:///docker.sock", WAIT="0", COUNT=str(base / "count"),
                       RESPONSE="replay", BIND="127.0.0.1:3210", INFO_RC="0", UP_RC="0",
                       COMPOSE_FILE="compose.live.yaml", COMPOSE_PROJECT_NAME="live",
                       COMPOSE_REMOVE_ORPHANS="1", COMPOSE_ENV_FILES=".env")
            env.update(overrides)
            result = subprocess.run([str(script)], cwd=base, env=env, timeout=10,
                                    text=True, capture_output=True)
            trace = log.read_text()
            output = result.stdout + result.stderr
            self.assertNotIn("do-not-echo-response", output)
            self.assertEqual(result.returncode == 0, success, output + trace)
            self.assertEqual(trace.count("browser "), int(success), trace)
            self.assertNotIn("compose.live", trace)
            self.assertNotIn(" down", trace)
            if success:
                self.assertIn("port replay 3210", trace)
                self.assertIn("http://127.0.0.1:3210/api/status", trace)
                self.assertIn("--noproxy *", trace)
                self.assertTrue(trace.strip().endswith("http://127.0.0.1:3210"))
            return trace

    def test_start_then_wait_then_open_once(self):
        trace = self.launch(WAIT="3")
        self.assertEqual(trace.count(" up "), 1)
        self.assertEqual(trace.count("curl "), 4)
        self.assertIn("browser open ", trace)

    def test_reuse_running_replay(self):
        for system, opener in [("Linux", "xdg-open"), ("MINGW64_NT", "cmd.exe")]:
            with self.subTest(system=system):
                trace = self.launch(OS=system)
                self.assertNotIn(" up ", trace)
                self.assertIn("browser " + opener, trace)

    def test_conflicts_never_start_or_open(self):
        for response in ("live", "redirect", "unexpected", "timeout"):
            with self.subTest(response=response):
                trace = self.launch(False, RESPONSE=response)
                self.assertNotIn(" up ", trace)
        self.launch(False, BIND="0.0.0.0:3210")
        self.launch(False, BIND="")

    def test_failure_during_start_does_not_open(self):
        self.launch(False, WAIT="1", RESPONSE="live")
        self.launch(False, WAIT="1", UP_RC="1")
        self.launch(False, WAIT="99")

    def test_no_remote_or_unavailable_docker(self):
        for option in ({"ENDPOINT":"ssh://remote"}, {"DOCKER_HOST":"tcp://remote"}, {"INFO_RC":"1"}):
            with self.subTest(option=option):
                trace = self.launch(False, **option)
                self.assertNotIn("curl ", trace)
                self.assertNotIn(" up ", trace)


if __name__ == "__main__":
    unittest.main()
