import hashlib
import io
import shutil
import tarfile
import tempfile
import unittest
from pathlib import Path

from scripts import check_honcho_source as check

REAL = Path(__file__).resolve().parent.parent
PY_BASE = "python:3.13-slim-bookworm@sha256:" + "a" * 64
UV_BASE = "ghcr.io/astral-sh/uv:0.9.24@sha256:" + "b" * 64
UPSTREAM = {
    "LICENSE": None,  # filled from the real license copy
    "Dockerfile": b"FROM python:3.13-slim-bookworm\nCOPY --from=ghcr.io/astral-sh/uv:0.9.24 /uv /bin/uv\n",
    "docs/docs.json": b'{\n  "apiKey": "x",\n  "name": "docs"\n}\n',
    "src/deriver/deriver.py": b"from .prompts import minimal_deriver_prompt\n",
    "README.md": b"# Honcho\n",
}


def tar_bytes(files, prefix):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        for name, data in sorted(files.items()):
            info = tarfile.TarInfo(prefix + name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


class HonchoSourceTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        (self.root / "scripts").mkdir()
        shutil.copytree(REAL / check.HONCHO, self.root / check.HONCHO)
        self.upstream_files = dict(UPSTREAM, LICENSE=(REAL / check.HONCHO / "LICENSE").read_bytes())
        self.upstream = self.root / "upstream.tar.gz"
        self.upstream.write_bytes(tar_bytes(self.upstream_files, "honcho-rev/"))
        digest = hashlib.sha256(self.upstream.read_bytes()).hexdigest()
        real_pin = check.pins((REAL / check.SCRIPT).read_text(encoding="utf-8"))
        (self.root / check.SCRIPT).write_text(
            f"revision={real_pin['revision']}\nimage={real_pin['image']}\n"
            f'    [ "${{digest%% *}}" = {digest} ] || exit 1\n'
            f"    python_base={PY_BASE}\n    uv_base={UV_BASE}\n", encoding="utf-8")
        readme = self.root / check.HONCHO / "README.md"
        readme.write_text(readme.read_text(encoding="utf-8").replace(real_pin["digest"], digest), encoding="utf-8")

    def export(self, **changes):
        files = dict(self.upstream_files)
        files["Dockerfile"] = (f"FROM {PY_BASE}\nCOPY --from={UV_BASE} /uv /bin/uv\n"
                               "ENV TIKTOKEN_CACHE_DIR=/app/tiktoken-cache\n").encode()
        files["docs/docs.json"] = b'{\n  "name": "docs"\n}\n'
        files["src/deriver/deriver.py"] = b"from .local_selection import Selection\n"
        files["src/deriver/local_selection.py"] = (self.root / check.HONCHO / "local_selection.py").read_bytes()
        files["AZARIS-CHANGES.md"] = (self.root / check.HONCHO / "README.md").read_bytes()
        for name, data in changes.items():
            if data is None:
                del files[name]
            else:
                files[name] = data
        path = self.root / "export.tar.gz"
        path.write_bytes(tar_bytes(files, "./"))
        return path

    def test_real_checkout_passes(self):
        self.assertEqual(check.check_repo(REAL), [])

    def test_fixture_and_clean_export_pass(self):
        self.assertEqual(check.check_repo(self.root), [])
        self.assertEqual(check.check_archive(self.root, self.export(), self.upstream), [])

    def test_altered_license_is_reported(self):
        path = self.root / check.HONCHO / "LICENSE"
        path.write_bytes(path.read_bytes().replace(b"Version 3, 19 November 2007", b"Version 3"))
        self.assertEqual(len(check.check_repo(self.root)), 2)

    def test_note_must_state_pins_and_changed_files(self):
        readme = self.root / check.HONCHO / "README.md"
        readme.write_text(readme.read_text(encoding="utf-8").replace("`docs/docs.json`", "the docs file"), encoding="utf-8")
        self.assertEqual(check.check_repo(self.root),
                         [f"{check.HONCHO}/README.md does not list the changed file docs/docs.json"])

    def test_patch_may_only_touch_the_deriver(self):
        patch = self.root / check.HONCHO / "selection.patch"
        patch.write_text(patch.read_text(encoding="utf-8") + "--- a/src/main.py\n+++ b/src/main.py\n", encoding="utf-8")
        self.assertIn("selection.patch touches", check.check_repo(self.root)[0])

    def test_unlisted_change_is_reported(self):
        problems = check.check_archive(self.root, self.export(**{"README.md": b"# Changed\n"}), self.upstream)
        self.assertEqual(len(problems), 1)
        self.assertIn("'README.md'", problems[0])

    def test_extra_and_missing_files_are_reported(self):
        problems = check.check_archive(self.root, self.export(**{"extra.txt": b"x", "README.md": None}), self.upstream)
        self.assertEqual(len(problems), 2)

    def test_stale_note_key_and_unpinned_image_are_reported(self):
        archive = self.export(**{"AZARIS-CHANGES.md": b"old\n", "docs/docs.json": b'{"apiKey": "x"}\n',
                                 "Dockerfile": b"FROM python:3.13-slim-bookworm\n"})
        problems = check.check_archive(self.root, archive)
        self.assertEqual(len(problems), 4)

    def test_wrong_upstream_archive_is_rejected(self):
        self.upstream.write_bytes(tar_bytes({"LICENSE": b"x"}, "honcho-rev/"))
        problems = check.check_archive(self.root, self.export(), self.upstream)
        self.assertEqual(problems, [f"{self.upstream} does not match the pinned upstream digest"])

    def test_unsafe_member_path_is_reported(self):
        path = self.root / "bad.tar.gz"
        path.write_bytes(tar_bytes({"../escape": b"x"}, ""))
        self.assertIn("unsafe member path", check.members(path)[1][0])


if __name__ == "__main__":
    unittest.main()
