"""Offline fixtures for publication history review."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

if __package__:
    from . import review_history as review
else:
    import review_history as review


class ReviewTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.private = Path(tmp.name).resolve()
        self.root = self.private / "source"
        self.root.mkdir()
        self.run_git("init", "-q", "-b", "main")
        self.run_git("config", "user.name", "Sensitive Author")
        self.run_git("config", "user.email", "author@example.invalid")
        (self.root / "initial").write_text("no issues\n")
        self.first = self.commit("sensitive title")

    def run_git(self, *args):
        return subprocess.check_output(
            ["git", "-C", self.root, "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", *args],
            env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
            stderr=subprocess.DEVNULL,
        ).decode().strip()

    def commit(self, message):
        self.run_git("add", "--all")
        self.run_git("commit", "-qm", message)
        return self.run_git("rev-parse", "HEAD")

    def cli(self, *args):
        output = StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            status = review.main(args, root=self.root)
        self.assertNotIn("sensitive", output.getvalue().lower())
        self.assertNotIn(str(self.root), output.getvalue())
        self.assertNotIn(self.first, output.getvalue())
        self.assertNotIn("@", output.getvalue())
        return status, output.getvalue()

    def test_attribution_and_prior_tree(self):
        (self.root / "initial").unlink()
        (self.root / "CONTRIBUTING.md").write_text("agreement")
        self.commit("work\n\nCo-authored-by: Helper <helper@example.org>\n"
                    "Signed-off-by: Sensitive Author <author@example.invalid>\nCo-Authored-By: invalid")
        report = review.scan(self.root)
        recent, old = report["commits"]
        self.assertIsNone(old["agreement_blob"])
        self.assertTrue(recent["agreement_blob"])
        self.assertEqual(recent["author"], recent["signed-off-by"][0])
        self.assertNotEqual(recent["author"], recent["co-authored-by"][0])
        self.assertEqual(len(report["identities"]), 2)
        self.assertEqual(report["absent_from_head"], [{"path": "initial", "oid": self.first}])
        self.assertIn("unparsed-trailer", [f["rule"] for f in report["findings"]])
        self.assertNotIn("sensitive", json.dumps(report).lower())

    def test_other_refs_annotated_tag_and_replaced_files(self):
        self.run_git("switch", "-qc", "sensitive-branch")
        (self.root / "initial").write_text("/" + "Users/" + "sensitive-user/separate\n")
        (self.root / ".env").write_text("empty")
        side = self.commit("sensitive side")
        self.run_git("tag", "-a", "sensitive-tag", "-m", "tag carries https://sensitive." + "lan/")
        self.run_git("switch", "-q", "main")
        self.run_git("branch", "-D", "sensitive-branch")
        report = review.scan(self.root)
        self.assertEqual(len(report["refs"]), 2)
        self.assertEqual([c["oid"] for c in report["commits"] if not c["reachable_from_head"]], [side])
        self.assertEqual(report["objects_outside_head_tree"], 2)
        self.assertEqual({f["rule"] for f in report["findings"]}, {"machine-path", "private-file", "private-host"})
        self.assertEqual(len(report["identities"]), 1)
        self.assertEqual(self.cli()[0], 0)

    def test_made_up_homes_count_only_when_every_path_is_a_test(self):
        home = "/" + "Users/x/notes\n"
        (self.root / "test").mkdir()
        (self.root / "test/only.ts").write_text(home)
        self.commit("test only")
        self.assertEqual(review.scan(self.root)["findings"], [])
        (self.root / "zcopy.ts").write_text(home)
        self.commit("copied out of the tests")
        self.assertEqual([(f["path"], f["rule"]) for f in review.scan(self.root)["findings"]], [("zcopy.ts", "machine-path")])

    def test_redacted_report_and_read_only_git(self):
        (self.root / "sensitive file").write_text("private text")
        self.commit("do not copy this message")
        (self.root / "uncommitted").write_text("outside history")
        before = self.run_git("status", "--short")
        status, summary = self.cli()
        self.assertEqual(status, 0)
        self.assertIn("Manual privacy", summary)
        self.assertEqual(before, self.run_git("status", "--short"))
        self.assertEqual(list(self.private.iterdir()), [self.root])

    def test_no_content_for_binary_large_or_placeholder_blobs(self):
        (self.root / "binary").write_bytes(b"a\x00b")
        (self.root / "large").write_bytes(b"a" * 512)
        (self.root / "example").write_text("test@fixture.example.org\n")
        self.commit("changed")
        with patch.object(review, "MAX_BLOB", 128):
            report = review.scan(self.root)
        self.assertEqual({f["reason"] for f in report["unread"]}, {"oversized", "binary"})
        self.assertFalse(report["findings"])

    @unittest.skipUnless(os.name == "posix", "POSIX-only private output")
    def test_report_permissions_and_sensitive_content(self):
        private = self.private / "review.json"
        (self.root / "file").write_text("sensitive body")
        self.commit("sensitive message")
        self.assertEqual(self.cli("--private-report", str(private))[0], 0)
        self.assertEqual(private.stat().st_mode & 0o777, 0o600)
        contents = private.read_text()
        self.assertNotIn("sensitive", contents.lower())
        self.assertNotIn("author@example.invalid", contents)
        self.assertEqual(len(json.loads(contents)["commits"]), 2)

    @unittest.skipUnless(os.name == "posix", "POSIX-only private output")
    def test_refuses_insecure_or_existing_destinations(self):
        out = self.private / "existing"
        out.write_text("unchanged")
        link = self.private / "link"
        link.symlink_to(out)
        broad = self.private / "broad"
        broad.mkdir()
        broad.chmod(0o755)
        self.root.chmod(0o700)
        alias = self.private / "alias"
        alias.symlink_to(self.root)
        for path in (out, link, broad / "bad", self.root / "bad", alias / "bad", Path("relative")):
            with self.assertRaises(ValueError if not path.exists() else FileExistsError):
                review.write_private({}, path)
        self.assertEqual(out.read_text(), "unchanged")
        self.assertFalse((self.root / "bad").exists())

    def test_incomplete_checkout_fails_without_details(self):
        (self.root / ".git/shallow").write_text(self.first + "\n")
        self.assertEqual(self.cli()[0], 2)


if __name__ == "__main__":
    unittest.main()
