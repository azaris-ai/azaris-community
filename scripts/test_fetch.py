"""How scripts/fetch.sh tries a download again, with stand-ins for the programs."""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("fetch.sh")


class FetchTest(unittest.TestCase):
    def fetch(self, *args, fail):
        """Runs it with a network that fails so many times. Returns the result and the calls."""
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            log = base / "log"
            log.touch()
            programs = {
                "timeout": 'shift 2; echo "timed $*" >> "$LOG"\n'
                           '[ "$(grep -c "^timed" "$LOG")" -gt "$FAIL" ]',
                "apt-get": 'echo "plain $*" >> "$LOG"',
                "sleep": '[ "$1" = 2 ]',
                "rm": "true",
            }
            for name, source in programs.items():
                (base / name).write_text("#!/bin/sh\n" + source + "\n")
                (base / name).chmod(0o755)
            env = dict(PATH=f"{base}:{os.environ['PATH']}", LOG=str(log), FAIL=str(fail))
            result = subprocess.run(["sh", str(SCRIPT), *args], env=env, timeout=20, capture_output=True)
            return result.returncode, log.read_text().splitlines()

    def test_tries_again_with_more_time(self):
        code, calls = self.fetch("retry", "get", "it", fail=2)
        self.assertEqual((code, calls), (0, ["timed 120 get it", "timed 300 get it", "timed 600 get it"]))

    def test_gives_up(self):
        code, calls = self.fetch("retry", "get", "it", fail=9)
        self.assertEqual((code, len(calls)), (1, 4))

    def test_packages_are_all_here_before_anything_is_installed(self):
        code, calls = self.fetch("packages", "jq", "zip", fail=1)
        self.assertEqual(code, 0)
        self.assertEqual([c.split()[0] for c in calls], ["timed", "timed", "timed", "plain"])
        # The lists hung: they are asked for again soon, and the packages start afresh.
        self.assertEqual([c.split()[1] for c in calls[:3]], ["30", "120", "30"])
        self.assertIn("--download-only", calls[2])
        self.assertEqual(calls[3], "plain install -y --no-install-recommends --no-download jq zip")
        code, calls = self.fetch("packages", "jq", fail=9)
        self.assertNotEqual(code, 0)
        self.assertFalse([c for c in calls if c.startswith("plain")])


if __name__ == "__main__":
    unittest.main()
