"""Tests for scripts/provider_notices.py. Run: python3 -m unittest scripts/test_provider_notices.py"""
import contextlib
import io
import json
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import provider_notices as pn  # noqa: E402


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

        self.svg_mit = b'<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10H0z"/></svg>\n'
        self.svg_si = b'<svg xmlns="http://www.w3.org/2000/svg"><rect width="12" height="12"/><path d="M1 1h8v8H1z"/></svg>\n'
        self.svg_vendor = b'<svg xmlns="http://www.w3.org/2000/svg"><path d="M2 2h6v6H2z"/></svg>\n'
        self.svg_first = b'<svg xmlns="http://www.w3.org/2000/svg"><circle cx="6" cy="6" r="4"/></svg>\n'
        self.svg_unresolved = b'<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>\n'

        providers = self.root / pn.PROVIDERS_DIR
        providers.mkdir(parents=True)
        for name, data in (
            ("alpha.svg", self.svg_mit),
            ("beta.svg", self.svg_si),
            ("custom.svg", self.svg_first),
            ("gamma.svg", self.svg_vendor),
            ("mystery.svg", self.svg_unresolved),
        ):
            (providers / name).write_bytes(data)

        lic_dir = self.root / pn.NOTICES_DIR / "licenses"
        lic_dir.mkdir(parents=True)
        (lic_dir / "upstream-MIT.txt").write_text("MIT License\n\nCopyright (c) Example\n", encoding="utf-8")
        (lic_dir / "si-CC0.txt").write_text("CC0 1.0 Universal\n", encoding="utf-8")

        self.manifest = {
            "schema_version": 1,
            "asset_dir": pn.PROVIDERS_DIR,
            "verified_at": "2026-12-20",
            "trademark_notice": "Upstream licenses cover icon files only and do not grant trademark rights.",
            "upstreams": {
                "composio-logo-cdn": {
                    "name": "Example Upstream",
                    "repository": "https://example.com/upstream",
                    "commits": ["1" * 40],
                    "license": "MIT",
                    "license_file": "licenses/upstream-MIT.txt",
                    "copyright": "Copyright (c) Example",
                    "trademark_cleared": False,
                },
                "simple-icons": {
                    "name": "Simple Icons",
                    "repository": "https://github.com/simple-icons/simple-icons",
                    "package": "simple-icons@15.10.0",
                    "license": "CC0-1.0",
                    "license_file": "licenses/si-CC0.txt",
                    "trademark_cleared": False,
                },
            },
            "files": [
                {
                    "file": "alpha.svg",
                    "bytes": len(self.svg_mit),
                    "sha256": pn.sha256_bytes(self.svg_mit),
                    "status": "licensed-upstream",
                    "upstream": "composio-logo-cdn",
                    "match": "exact-sha256",
                    "ref": "1" * 40,
                    "upstream_path": "src/assets/alpha.svg",
                    "upstream_sha256": pn.sha256_bytes(self.svg_mit),
                    "license": "MIT",
                    "license_file": "licenses/upstream-MIT.txt",
                    "depicts_third_party_brand": True,
                    "trademark_cleared": False,
                },
                {
                    "file": "beta.svg",
                    "bytes": len(self.svg_si),
                    "sha256": pn.sha256_bytes(self.svg_si),
                    "status": "licensed-upstream",
                    "upstream": "simple-icons",
                    "match": "exact-paths",
                    "ref": "simple-icons@15.10.0",
                    "upstream_path": "icons/beta.svg",
                    "upstream_sha256": "a" * 64,
                    "paths_sha256": pn.paths_sha256(self.svg_si),
                    "license": "CC0-1.0",
                    "license_file": "licenses/si-CC0.txt",
                    "depicts_third_party_brand": True,
                    "trademark_cleared": False,
                },
                {
                    "file": "custom.svg",
                    "bytes": len(self.svg_first),
                    "sha256": pn.sha256_bytes(self.svg_first),
                    "status": "first-party-generic",
                    "match": "first-party",
                    "license": "Repository LICENSE",
                    "depicts_third_party_brand": False,
                    "trademark_cleared": False,
                    "note": "Generic UI icon.",
                },
                {
                    "file": "gamma.svg",
                    "bytes": len(self.svg_vendor),
                    "sha256": pn.sha256_bytes(self.svg_vendor),
                    "status": "vendor-source-no-license",
                    "match": "exact-sha256",
                    "upstream_url": "https://gamma.example/favicon.svg",
                    "upstream_sha256": pn.sha256_bytes(self.svg_vendor),
                    "license": None,
                    "depicts_third_party_brand": True,
                    "trademark_cleared": False,
                    "note": "Verified vendor SVG; no license recorded.",
                },
                {
                    "file": "mystery.svg",
                    "bytes": len(self.svg_unresolved),
                    "sha256": pn.sha256_bytes(self.svg_unresolved),
                    "status": "unresolved",
                    "kind": "unverified-vector",
                    "match": "none",
                    "license": None,
                    "depicts_third_party_brand": True,
                    "trademark_cleared": False,
                    "note": "No verified upstream distribution or license recorded.",
                },
            ],
        }
        self.write_manifest()

    def write_manifest(self):
        (self.root / pn.MANIFEST_PATH).write_text(
            json.dumps(self.manifest, indent=2) + "\n", encoding="utf-8"
        )

    def run_main(self, *args):
        out = io.StringIO()
        err = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = pn.main(["--root", str(self.root), *args])
        return code, out.getvalue(), err.getvalue()


class VerificationTests(Fixture):
    def test_write_then_check_and_stale_notices(self):
        code, _, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("stale", err)

        self.assertEqual(self.run_main("--write"), (0, "", ""))
        self.assertEqual(self.run_main("--check"), (0, "", ""))

        (self.root / pn.NOTICES_PATH).write_text("edited by hand\n", encoding="utf-8")
        code, _, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("stale", err)

    def test_detects_missing_extra_and_modified_svgs(self):
        self.assertEqual(self.run_main("--write")[0], 0)

        (self.root / pn.PROVIDERS_DIR / "extra.svg").write_bytes(b"<svg/>")
        code, _, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("extra.svg", err)
        (self.root / pn.PROVIDERS_DIR / "extra.svg").unlink()

        (self.root / pn.PROVIDERS_DIR / "alpha.svg").write_bytes(b"<svg>tampered</svg>")
        code, _, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("sha256 mismatch", err)

    def test_detects_modified_vector_path_for_exact_paths_entry(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        mutated = b'<svg xmlns="http://www.w3.org/2000/svg"><rect width="12" height="12"/><path d="M9 9h1v1H9z"/></svg>\n'
        (self.root / pn.PROVIDERS_DIR / "beta.svg").write_bytes(mutated)
        self.manifest["files"][1]["bytes"] = len(mutated)
        self.manifest["files"][1]["sha256"] = pn.sha256_bytes(mutated)
        self.write_manifest()
        code, _, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("paths_sha256 mismatch", err)

    def test_rejects_invented_rights_and_trademark_clearance(self):
        self.manifest["files"][4]["license"] = "MIT"
        self.manifest["files"][0]["trademark_cleared"] = True
        self.write_manifest()
        problems = pn.verify(self.root)
        joined = "\n".join(problems)
        self.assertIn("must not invent a license", joined)
        self.assertIn("trademark_cleared must be false", joined)

    def test_detects_missing_or_unreferenced_license_files(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        (self.root / pn.NOTICES_DIR / "licenses" / "orphan.txt").write_text("extra\n", encoding="utf-8")
        problems = pn.verify(self.root)
        self.assertTrue(any("unreferenced license file" in p for p in problems))
        (self.root / pn.NOTICES_DIR / "licenses" / "orphan.txt").unlink()

        (self.root / pn.NOTICES_DIR / "licenses" / "upstream-MIT.txt").unlink()
        problems = pn.verify(self.root)
        self.assertTrue(any("missing or empty license_file" in p for p in problems))

    def test_rejects_local_machine_paths(self):
        self.manifest["files"][4]["note"] = "Copied from /Users/example/private/logo.svg"
        self.write_manifest()
        problems = pn.verify(self.root)
        self.assertTrue(any("forbidden local/machine path" in p for p in problems))

    def test_json_output_summary_and_full(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        code, out, err = self.run_main("--json")
        self.assertEqual((code, err), (0, ""))
        data = json.loads(out)
        self.assertEqual(data["total"], 5)
        self.assertEqual(data["licensed_count"], 2)
        self.assertEqual(data["vendor_unlicensed_count"], 1)
        self.assertEqual(data["first_party_count"], 1)
        self.assertEqual(data["unresolved_count"], 1)
        self.assertEqual(data["unlicensed_third_party_count"], 2)
        self.assertEqual(data["third_party_brand_count"], 4)
        self.assertEqual(data["trademark_cleared_count"], 0)
        self.assertNotIn("files", data)

        code, out_full, _ = self.run_main("--json", "--full")
        self.assertEqual(code, 0)
        full_data = json.loads(out_full)
        self.assertEqual(len(full_data["files"]), 5)


class RepositoryTests(unittest.TestCase):
    def test_checked_in_provider_notices_pass_offline(self):
        def refuse(*args, **kwargs):
            raise AssertionError("network access attempted")

        with (
            mock.patch.object(socket, "create_connection", refuse),
            mock.patch.object(socket.socket, "connect", refuse),
        ):
            out = io.StringIO()
            err = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = pn.main(["--check"])
        self.assertEqual(code, 0, err.getvalue())

    def test_repository_summary_matches_all_provider_svgs(self):
        svgs = pn.provider_svgs(pn.ROOT)
        info = pn.summary(pn.ROOT)
        self.assertEqual(info["total"], len(svgs))
        self.assertEqual(info["total"], 148)
        self.assertEqual(sum(info["by_status"].values()), info["total"])
        self.assertEqual(info["trademark_cleared_count"], 0)
        for rel in info["license_files"]:
            path = pn.ROOT / rel
            self.assertTrue(path.is_file(), f"Missing license file {rel}")
            self.assertTrue(path.read_text(encoding="utf-8").strip())
        notices = (pn.ROOT / pn.NOTICES_PATH).read_text(encoding="utf-8")
        self.assertNotIn(str(pn.ROOT), notices)
        self.assertNotIn(str(Path.home()), notices)


if __name__ == "__main__":
    unittest.main()
