"""Tests for scripts/check_mac.py and its CI job. Run: python3 -m unittest scripts/test_check_mac.py"""
import contextlib
import io
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_mac  # noqa: E402

PLIST = ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
         '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict/></plist>\n')


class CheckMacTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.ran = []

    def write(self, rel, text=""):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def full(self):
        for name in ("tsc", "eslint", "vitest"):
            self.write("apps/desktop/node_modules/.bin/" + name)
        for name in ("tsconfig.json", "tsconfig.renderer.json", "eslint.config.mjs", "vitest.config.mts", "src/main.ts",
                     "scripts/build.mjs", "resources/host/a.plist", "native/azaris-helper/main.swift"):
            self.write("apps/desktop/mac/" + name)
        self.write("services/azarisd/go.mod")

    def run_main(self, platform="darwin", call=None):
        def record(command, cwd):
            self.ran.append((cwd.relative_to(self.root).as_posix(), [Path(command[0]).name, *command[1:]]))
            return 0
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = check_mac.main(self.root, platform, call or record)
        return code, out.getvalue()

    def test_absent_folder_is_a_quiet_pass_everywhere(self):
        for platform in ("darwin", "linux"):
            self.assertEqual(self.run_main(platform)[0], 0)
        self.assertEqual(self.ran, [])

    def test_every_step_runs_once_the_source_is_there(self):
        self.full()
        self.assertEqual(self.run_main()[0], 0)
        self.assertEqual([command[:2] for _, command in self.ran], [
            ["tsc", "-p"], ["tsc", "-p"], ["eslint", "."], ["vitest", "run"], ["swiftc", "-O"], ["swiftc", "-O"],
            ["plutil", "-lint"], ["node", "mac/scripts/build.mjs"], [Path(sys.executable).name, "-B"], ["go", "vet"], ["go", "test"]])
        self.assertEqual({c[3] for _, c in self.ran if c[0] == "swiftc"}, set(check_mac.TARGETS))
        self.assertEqual(self.run_main("linux")[0], 1)

    def test_missing_configs_and_tools_fail(self):
        self.full()
        (self.root / "apps/desktop/mac/vitest.config.mts").unlink()
        (self.root / "apps/desktop/node_modules/.bin/eslint").unlink()
        code, out = self.run_main()
        self.assertEqual(code, 1)
        self.assertIn("apps/desktop/mac/vitest.config.mts is missing", out)
        self.assertIn("eslint is not installed", out)
        self.assertEqual(self.ran, [])
        shutil.rmtree(self.root / "apps/desktop/mac")
        self.write("apps/desktop/mac/README.md")
        self.assertIn("neither src nor a Swift helper", self.run_main()[1])

    def test_hosting_program_is_checked_without_the_app_source(self):
        self.write("services/azarisd/go.mod")
        self.assertEqual(self.run_main()[0], 0)
        self.assertEqual([command[:2] for _, command in self.ran], [["go", "vet"], ["go", "test"]])
        (self.root / "services/azarisd/go.mod").unlink()
        self.assertIn("services/azarisd/go.mod is missing", self.run_main()[1])

    def test_source_without_a_build_script_says_what_was_not_checked(self):
        self.full()
        (self.root / "apps/desktop/mac/scripts/build.mjs").unlink()
        code, out = self.run_main()
        self.assertEqual(code, 0)
        self.assertIn("no build or bundle check runs", out)

    def test_first_failure_stops_the_check(self):
        self.full()
        seen = []
        self.assertEqual(self.run_main(call=lambda command, cwd: seen.append(command) or 1)[0], 1)
        self.assertEqual(len(seen), 1)

    @unittest.skipUnless(sys.platform == "darwin" and shutil.which("swiftc"), "needs a Mac with Swift")
    def test_real_helper_compiles_and_a_broken_one_fails(self):
        self.write("apps/desktop/mac/native/azaris-helper/main.swift", "import Foundation\nprint(greeting())\n")
        self.write("apps/desktop/mac/native/azaris-helper/text.swift", 'func greeting() -> String { "hello" }\n')
        self.write("apps/desktop/mac/resources/a.plist", PLIST)
        quiet = lambda command, cwd: subprocess.run(command, cwd=cwd, capture_output=True).returncode
        code, out = self.run_main(call=quiet)
        self.assertEqual(code, 0, out)
        self.write("apps/desktop/mac/native/azaris-helper/text.swift", 'func greeting() -> Int { "hello" }\n')
        self.assertEqual(self.run_main(call=quiet)[0], 1)

    def test_ci_job_waits_for_the_folder(self):
        text = (check_mac.ROOT / ".github/workflows/checks.yml").read_text(encoding="utf-8")
        job = re.search(r"\n  mac:\n(.*?)(?=\n  \w+:\n|\Z)", text, re.S)[1]
        self.assertIn("needs: mac-source", job)
        self.assertIn("if: needs.mac-source.outputs.present == 'true'", job)
        self.assertIn("runs-on: macos-15", job)
        self.assertIn("run: make check-mac", job)
        self.assertIn("test -d apps/desktop/mac || test -d services/azarisd", text)
        self.assertNotIn("secrets.", text)


if __name__ == "__main__":
    unittest.main()
