"""Run open.sh with an isolated PATH, without Docker or a browser."""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().with_name("open.sh")
CODE = "aB3_-" * 8 + "xyz"

# $RUNS holds one word per container: its port, or "local" and "replay".
DOCKER = r"""
[ -z "$DOWN" ] || exit 1
echo "docker $*" >>"$LOG"
has() { case " $RUNS " in *" $1 "*) return 0 ;; esac; return 1; }
case "$*" in
  "ps -q") ;;
  "ps -q --filter publish=3210") ! has live || echo aaaaaaaaaaaa; ! has replay || echo dddddddddddd ;;
  "ps -q --filter publish=3212") ! has app || echo bbbbbbbbbbbb ;;
  *project=azaris-community-local\ *) ! has local || echo cccccccccccc ;;
  *project=azaris-community-desktop-local\ *) ;;
  "ps -q --filter id=dddddddddddd --filter label=com.docker.compose.service=replay") echo dddddddddddd ;;
  "ps -q --filter id="*) ;;
  exec\ *\ curl\ *)
    count=0
    if [ -f "$COUNT.curl" ]; then read -r count <"$COUNT.curl"; fi
    echo "$((count+1))" >"$COUNT.curl"
    [ "$count" -ge "$ANSWERS" ] || exit "$CURL_RC" ;;
  exec\ *)
    count=0
    if [ -f "$COUNT" ]; then read -r count <"$COUNT"; fi
    echo "$((count+1))" >"$COUNT"
    [ "$count" -ge "$WAIT" ] || { echo "not started yet" >&2; exit 1; }
    echo "$LINK" ;;
  *) exit 2 ;;
esac
"""


class OpenTest(unittest.TestCase):
    def open(self, *args, success=True, **overrides):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            log = base / "log"
            log.touch()
            commands = {"docker": DOCKER, "uname": 'echo "$OS"', "sleep": "exit 0"}
            for opener in ("open", "xdg-open", "cmd.exe"):
                commands[opener] = f'echo "browser {opener} $*" >>"$LOG"; exit "$OPENER_RC"'
            for name, source in commands.items():
                (base / name).write_text("#!/bin/sh\n" + source + "\n")
                (base / name).chmod(0o755)
            env = dict(PATH=str(base), LOG=str(log), COUNT=str(base / "count"), OS="Darwin", RUNS="live",
                       WAIT="0", ANSWERS="0", CURL_RC="7", LINK=f"http://127.0.0.1:9/enter#{CODE}", OPENER_RC="0", DOWN="")
            env.update(overrides)
            result = subprocess.run([shutil.which("sh"), str(SCRIPT), *args], env=env, timeout=20,
                                    text=True, capture_output=True)
            self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
            return log.read_text(), result.stdout, result.stderr

    def test_opens_what_runs_signed_in(self):
        for runs, args, port in [("live", [], 3210), ("app", [], 3212), ("local", [], 3211),
                                 ("app local", [], 3212), ("app local", ["local"], 3211)]:
            with self.subTest(runs=runs, args=args):
                trace, out, _ = self.open(*args, RUNS=runs)
                url = f"http://127.0.0.1:{port}/enter#{CODE}"
                self.assertIn(f"browser open {url}\n", trace)
                self.assertEqual(out.splitlines()[-1], url)

    def test_replay_needs_no_link(self):
        trace, out, _ = self.open(RUNS="replay")
        self.assertNotIn("open-link", trace)
        self.assertEqual(out.splitlines()[-1], "http://127.0.0.1:3210/")

    def test_waits_for_a_workspace_that_starts(self):
        trace, _, _ = self.open(WAIT="3")
        self.assertEqual(trace.count("open-link"), 4)
        self.assertEqual(trace.count("browser "), 1)
        _, _, err = self.open(WAIT="99", success=False)
        self.assertIn("not started yet", err)
        trace, _, _ = self.open(ANSWERS="3")
        self.assertEqual((trace.count("curl"), trace.count("open-link"), trace.count("browser ")), (4, 1, 1))
        trace, _, err = self.open(ANSWERS="999", success=False)
        self.assertNotIn("open-link", trace)
        self.assertIn("doesn't answer yet", err)
        self.open(ANSWERS="999", CURL_RC="127") # no curl in the image

    def test_only_prints_the_link_without_a_browser_here(self):
        for option in ({"BROWSER": "none"}, {"SSH_CONNECTION": "x"}, {"OS": "Linux"}, {"OS": "FreeBSD"}):
            with self.subTest(option=option):
                trace, out, _ = self.open(**option)
                self.assertNotIn("browser ", trace)
                self.assertTrue(out.startswith("Open this link"))
                self.assertIn(CODE, out)
        _, out, _ = self.open(OPENER_RC="1")
        self.assertTrue(out.startswith("Open this link"))

    def test_other_systems(self):
        trace, _, _ = self.open(OS="MINGW64_NT")
        self.assertIn("browser cmd.exe /d /c start", trace)
        _, out, _ = self.open(OS="Linux", DISPLAY=":0")
        self.assertTrue(out.startswith("Azaris is opening"))

    def test_nothing_to_open(self):
        for option, words in [({"RUNS": ""}, "isn't running"), ({"DOWN": "1"}, "Start Docker"),
                              ({"LINK": "https://example.org/"}, "isn't Azaris"),
                              ({"LINK": "http://x/enter#a b;c"}, "isn't Azaris")]:
            with self.subTest(option=option):
                trace, out, err = self.open(success=False, **option)
                self.assertIn(words, err)
                self.assertNotIn("browser ", trace)
                self.assertEqual(out, "")
        self.open("live", RUNS="app", success=False)
        self.open("cloud", success=False)

    def test_one_live_workspace_at_a_time(self):
        self.open("check", RUNS="live")
        _, _, err = self.open("check", RUNS="app", success=False)
        self.assertIn("make open", err)


if __name__ == "__main__":
    unittest.main()
