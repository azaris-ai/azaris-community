"""Tests for scripts/third_party.py. Run: python3 -m unittest scripts/test_third_party.py"""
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
import desktop_notices as desktop  # noqa: E402
import third_party as tp  # noqa: E402

SHA_A = "a" * 64
SHA_B = "b" * 64


def lock(packages):
    return json.dumps({"lockfileVersion": 3, "packages": {"": {"name": "x"}, **packages}})


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.files = {
            "apps/web/package-lock.json": lock({
                "../../packages/ui": {"name": "@azaris/ui", "version": "0.3.1"},
                "node_modules/@azaris/ui": {"resolved": "../../packages/ui", "link": True},
                "node_modules/react": {"version": "19.2.0", "license": "MIT"},
                "node_modules/a/node_modules/nested": {"version": "1.0.0", "license": "ISC"},
                "node_modules/@types/react": {"version": "19.2.0", "license": "MIT"},
                "node_modules/mystery": {"version": "0.1.0"},
                "node_modules/vite": {"version": "7.3.0", "license": "MIT", "dev": True},
            }),
            "apps/desktop/package-lock.json": lock({
                "node_modules/electron": {"version": "44.5.1", "license": "MIT", "dev": True},
                "node_modules/electron-builder": {"version": "26.15.3", "license": "MIT", "dev": True},
                "node_modules/electron-updater": {"version": "6.8.9", "license": "MIT"},
            }),
            "apps/chrome-extension/package-lock.json": lock({
                "node_modules/@types/chrome": {"version": "0.3.4", "license": "MIT", "dev": True},
            }),
            tp.CLAUDE_LOCK: lock({
                "": {"dependencies": {"@scope/cli": "2.1.0"}},
                "node_modules/@scope/cli": {"version": "2.1.0"},
                "node_modules/@scope/cli-linux-x64": {"version": "2.1.0", "optional": True},
            }),
            "apps/desktop/package.json": json.dumps({"version": "9.8.7"}),
            "services/local/go.mod": "module example.com/x\n\ngo 1.25\n",
            "Dockerfile": "FROM golang:1.26.10-alpine AS server\nFROM scratch\nCOPY --from=server /a /a\n",
            "Dockerfile.live": (
                "ARG BASE=vendor/base:v1\n"
                "FROM --platform=$BUILDPLATFORM node:22-alpine AS web\n"
                "FROM ${BASE} AS plans\n"
                f"RUN curl -fsSL https://codeload.github.com/acme/plugins/tar.gz/{'1' * 40} -o p.tgz \\\n"
                f" && echo '{SHA_A}  p.tgz' | sha256sum -c -\n"
                "FROM plans AS runtime\n"
            ),
            "compose.local.yaml": (
                "x: &h\n  image: azaris-local-honcho:abc\nservices:\n  db:\n    image: vendor/db:pg17\n"
                "  dl:\n    image: &o vendor/ollama:0.1\n    command: |\n      for model in tiny:1b embed; do\n"
                "  o2:\n    image: *o\n  app:\n    image: azaris-community-local:local\n"
                "    build:\n      args:\n        BASE_IMAGE: vendor/base:v0\n"
            ),
            "scripts/local-memory.sh": (
                f"revision={'2' * 40}\n"
                'curl -fsSL "https://codeload.github.com/acme/memory/tar.gz/$revision" -o src.tgz\n'
                f"[ \"${{digest%% *}}\" = {SHA_B} ] || exit 1\n"
                "python -c \"[tiktoken.get_encoding(e) for e in ('cl100k_base','o200k_base')]\"\n"
                "  $1==\"tiny:1b\" && $2==\"abcdef123456\" {chat=1}\n"
            ),
            "apps/web/src/IntegrationIcon.tsx": "const u = 'https://logos.composio.dev/api/' + slug\n",
            "apps/web/src/providers/acme.svg": "<svg/>",
            "apps/web/public/model-vendors/m.svg": "<svg/>",
            "apps/web/public/model-vendors/LICENSE.txt": "Marks from example-icons 1.0.\n\nMIT License\n",
            "apps/web/public/inter-license.txt": "This Font Software is licensed under the SIL Open Font License, Version 1.1.\n",
            "apps/web/src/composio-toolkits.txt": "gmail\nslack\n",
            "integrations/x.py": "# SPDX-License-Identifier: AGPL-3.0-or-later\n",
        }
        for rel, text in self.files.items():
            path = self.root / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        tp.ROLES.update({k: {"role": "test"} for k in (
            "vendor/base", "vendor/db", "vendor/ollama", "acme/plugins", "acme/memory", "@scope/cli", "tiny:1b", "embed")})
        self.addCleanup(lambda: [tp.ROLES.pop(k, None) for k in (
            "vendor/base", "vendor/db", "vendor/ollama", "acme/plugins", "acme/memory", "@scope/cli", "tiny:1b", "embed")])
        self.addCleanup(self.tmp.cleanup)

    def run_main(self, *args):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = tp.main(["--root", str(self.root), *args])
        return code, err.getvalue()


class NpmTests(Fixture):
    def test_separates_shipped_type_only_and_dev(self):
        inv = tp.inventory(self.root)
        names = lambda key: sorted(p["name"] for p in inv[key])
        self.assertEqual(names("web_runtime"), ["mystery", "nested", "react"])
        self.assertEqual(names("web_types_only"), ["@types/react"])
        self.assertEqual(names("desktop_runtime"), ["electron-updater"])
        self.assertEqual(inv["electron"]["version"], "44.5.1")
        self.assertEqual(names("dev"), ["@types/chrome", "electron-builder", "vite"])
        self.assertEqual(inv["desktop_version"], "9.8.7")

    def test_extension_dependencies_that_would_ship_are_a_gap(self):
        self.assertFalse(any("extension" in g for g in tp.inventory(self.root)["gaps"]))
        (self.root / tp.EXTENSION_LOCK).write_text(lock({"node_modules/zod": {"version": "4.0.0", "license": "MIT"}}))
        self.assertTrue(any("`zod@4.0.0` at run time" in g for g in tp.inventory(self.root)["gaps"]))

    def test_undeclared_shipped_license_is_a_gap(self):
        gaps = tp.inventory(self.root)["gaps"]
        self.assertTrue(any("`mystery@0.1.0` declares no license" in g for g in gaps))


class DownloadTests(Fixture):
    def downloads(self):
        return {d["name"]: d for d in tp.inventory(self.root)["downloads"]}

    def test_images_resolve_args_and_skip_stages_scratch_and_local_tags(self):
        d = self.downloads()
        self.assertEqual(d["vendor/base"]["refs"], ["vendor/base:v0", "vendor/base:v1"])
        self.assertIn("golang", d)
        self.assertIn("node", d)
        for skipped in ("scratch", "plans", "server", "azaris-local-honcho", "azaris-community-local"):
            self.assertNotIn(skipped, d)
        self.assertEqual(d["vendor/ollama"]["refs"], ["vendor/ollama:0.1"])

    def test_digests_do_not_hide_image_names(self):
        (self.root / "Dockerfile").write_text(f"FROM node:22-alpine@sha256:{SHA_A} AS build\n")
        (self.root / "compose.local.yaml").write_text(f"services:\n  db:\n    image: vendor/db:pg17@sha256:{SHA_B}\n")
        (self.root / "scripts/local-memory.sh").write_text(f"uv_base=ghcr.io/astral-sh/uv:0.9.24@sha256:{SHA_B}\n")
        d = self.downloads()
        self.assertIn("sha256:" + SHA_A, d["node"]["pins"])
        self.assertIn("unpinned digest", d["node"]["pins"])  # original node in Dockerfile.live
        self.assertEqual(d["vendor/db"]["pins"], ["sha256:" + SHA_B])
        self.assertEqual(d["ghcr.io/astral-sh/uv"]["pins"], ["sha256:" + SHA_B])

    def test_archives_keep_commit_and_checksum(self):
        d = self.downloads()
        self.assertEqual(d["acme/plugins"]["pins"], ["commit 111111111111, sha256 aaaaaaaaaaaa…"])
        self.assertEqual(d["acme/memory"]["pins"], ["commit 222222222222, sha256 bbbbbbbbbbbb…"])
        self.assertEqual(d["@scope/cli"]["refs"], ["@scope/cli@2.1.0"])

    def test_models_tokenizers_and_runtime_fetches(self):
        d = self.downloads()
        self.assertEqual(d["tiny:1b"]["pins"], ["Mac mode checks ID abcdef123456", "Ollama tag"])
        self.assertIn("embed", d)
        self.assertEqual(d["tiktoken"]["refs"], ["cl100k_base, o200k_base"])
        self.assertIn("logos.composio.dev", d)

    def test_unreviewed_download_fails_check(self):
        del tp.ROLES["vendor/db"]
        self.assertEqual(self.run_main("--write")[0], 0)
        code, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("unreviewed download: vendor/db", err)
        self.assertIn("**not reviewed**", (self.root / tp.NOTICES).read_text())


class AssetAndReviewTests(Fixture):
    def test_generic_model_evidence_validates_the_actual_artwork(self):
        from source_candidate import GENERIC_MODEL_LICENSE_NOTE, generic_model_icon
        folder = self.root / tp.MODEL_MARKS
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "LICENSE.txt").write_text(GENERIC_MODEL_LICENSE_NOTE)
        icon = folder / "m.svg"
        icon.write_bytes(generic_model_icon(icon.name))
        inventory = tp.inventory(self.root)
        self.assertTrue(inventory["assets"]["generic_models"])
        self.assertNotIn("LobeHub", tp.render(inventory))
        icon.write_text("<svg/>")
        with self.assertRaisesRegex(ValueError, "Generic model icons"):
            tp.inventory(self.root)

    def test_asset_gaps(self):
        gaps = "\n".join(tp.inventory(self.root)["gaps"])
        self.assertIn("No root license exists", gaps)
        self.assertIn("`integrations/x.py` declares `SPDX-License-Identifier: AGPL-3.0-or-later`", gaps)
        self.assertIn("1 integration logos", gaps)
        self.assertIn("no font file is in the repo", gaps)
        self.assertIn("2 toolkit identifiers", gaps)

    def test_root_license_and_font_clear_their_gaps(self):
        (self.root / "LICENSE").write_text("terms\n")
        (self.root / "apps/web/public/Inter.woff2").write_bytes(b"x")
        gaps = "\n".join(tp.inventory(self.root)["gaps"])
        self.assertNotIn("No root license", gaps)
        self.assertNotIn("no font file", gaps)

    def test_review_items_follow_their_files(self):
        self.assertFalse(any("selection.patch" in g for g in tp.inventory(self.root)["gaps"]))
        (self.root / "integrations/honcho").mkdir()
        (self.root / "integrations/honcho/selection.patch").write_text("")
        self.assertTrue(any("selection.patch" in g for g in tp.inventory(self.root)["gaps"]))

    def test_review_item_clears_when_its_fix_lands(self):
        prepare = self.root / "apps/desktop/prepare.mjs"
        prepare.write_text("build()\n")
        self.assertTrue(any("license texts to the installer" in g for g in tp.inventory(self.root)["gaps"]))
        prepare.write_text("run('scripts/desktop_notices.py')\n")
        self.assertFalse(any("license texts to the installer" in g for g in tp.inventory(self.root)["gaps"]))


class OutputTests(Fixture):
    def test_write_then_check_and_stale_detection(self):
        self.assertEqual(self.run_main("--check")[0], 1)
        self.assertEqual(self.run_main("--write")[0], 0)
        self.assertEqual(self.run_main("--check"), (0, ""))
        (self.root / "apps/desktop/package.json").write_text(json.dumps({"version": "9.9.0"}))
        code, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("stale", err)

    def test_document_sections_and_no_machine_paths(self):
        doc = tp.render(tp.inventory(self.root))
        for heading in ("## 1. Shipped in Azaris Community Desktop 9.8.7", "## 2. Downloaded separately",
                        "## 3. Development and build only", "## 4. Open items for maintainer review"):
            self.assertIn(heading, doc)
        self.assertIn("**Electron 44.5.1** (MIT)", doc)
        self.assertIn("SIL Open Font License 1.1 text", doc)
        self.assertNotIn(str(self.root), doc)
        self.assertNotIn(str(Path.home()), doc)

    def test_texts_collects_installed_licenses_and_reports_missing(self):
        for rel, version in (("apps/web/node_modules/react", "19.2.0"), ("apps/desktop/node_modules/electron", "44.5.1")):
            package = {"name": Path(rel).name, "version": version}
            (self.root / rel).mkdir(parents=True)
            (self.root / rel / "package.json").write_text(json.dumps(package))
            (self.root / rel / "LICENSE").write_text("Copyright (c) Example\n")
        out = self.root / "texts.txt"
        code, err = self.run_main("--texts", str(out))
        self.assertEqual(code, 1)
        text = out.read_text()
        self.assertIn("react 19.2.0 (MIT): LICENSE", text)
        self.assertIn("electron 44.5.1 (MIT): LICENSE", text)
        self.assertIn("no license file installed for mystery@0.1.0", err)


    def test_stale_or_empty_notice_is_missing(self):
        base = self.root / "apps/web/node_modules/react"
        base.mkdir(parents=True)
        for version, text in [("18.0.0", "Old notice"), ("19.2.0", "  ")]:
            (base / "package.json").write_text(json.dumps({"name": "react", "version": version}))
            (base / "LICENSE").write_text(text)
            collected, missing = tp.collect_texts(self.root, tp.inventory(self.root))
            self.assertIn("react@19.2.0", missing)
            self.assertNotIn("Old notice", collected)

    def test_takes_a_license_kept_in_the_readme(self):
        react = self.root / "apps/web/node_modules/react"
        react.mkdir(parents=True, exist_ok=True)
        (react / "package.json").write_text('{"name":"react","version":"19.2.0"}')
        for name in ("LICENSE", "LICENSE.md"):
            (react / name).unlink(missing_ok=True)
        (react / "README.md").write_text("# React\nA library.")
        self.assertIn("react@19.2.0", tp.collect_texts(self.root, tp.inventory(self.root))[1])
        (react / "README.md").write_text("## License\nCopyright (c) Somebody\nPermission is hereby granted, free of charge")
        collected, missing = tp.collect_texts(self.root, tp.inventory(self.root))
        self.assertNotIn("react@19.2.0", missing)
        self.assertIn("Copyright (c) Somebody", collected)


class BundleTests(Fixture):
    def setUp(self):
        super().setUp()
        self.electron = self.root / "apps/desktop/node_modules/electron/dist"
        self.electron.mkdir(parents=True)
        for name, text in (("version", "44.5.1"), ("LICENSE", "Electron"), ("LICENSES.chromium.html", "Chromium")):
            (self.electron / name).write_text(text)
        self.go = self.root / "go"
        self.go.mkdir()
        (self.go / "LICENSE").write_text("Copyright 2009 The Go Authors.")
        self.dest = self.root / "notices"
        self.assertEqual(self.run_main("--write"), (0, ""))
        patcher = mock.patch.multiple(desktop, ROOT=self.root, inventory=lambda: tp.inventory(self.root))
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_preview_collects_homebrew_notices_and_reports_missing_texts(self):
        with contextlib.redirect_stderr(io.StringIO()):
            desktop.bundle(self.dest, self.go / "libexec", False)
        self.assertEqual((self.dest / "Go-LICENSE.txt").read_bytes(), (self.go / "LICENSE").read_bytes())
        self.assertEqual((self.dest / "Electron-LICENSE.txt").read_text(), "Electron")
        self.assertEqual((self.dest / "LICENSES.chromium.html").read_text(), "Chromium")
        self.assertIn("mystery@0.1.0", (self.dest / "npm-licenses.txt").read_text())

    def test_unreviewed_artwork_blocks_official_build(self):
        with self.assertRaisesRegex(SystemExit, "Unresolved provider artwork"):
            desktop.bundle(self.dest, self.go, True)
        self.assertFalse(self.dest.exists())

    def test_missing_texts_block_official_bundle(self):
        for logo in (self.root / tp.PROVIDER_LOGOS).glob("*.svg"):
            logo.unlink()
        self.assertEqual(self.run_main("--write"), (0, ""))
        with self.assertRaisesRegex(SystemExit, "Missing installed license texts"):
            desktop.bundle(self.dest, self.go, True)
        self.assertFalse(self.dest.exists())

    def test_different_electron_version_is_refused(self):
        (self.electron / "version").write_text("40.0.0")
        with self.assertRaisesRegex(SystemExit, "locked version"):
            desktop.bundle(self.dest, self.go, False)
        self.assertFalse(self.dest.exists())


class RepositoryTests(unittest.TestCase):
    def test_checked_in_notices_are_current_and_offline(self):
        def refuse(*args, **kwargs):
            raise AssertionError("network access attempted")
        with mock.patch.object(socket, "create_connection", refuse), mock.patch.object(socket.socket, "connect", refuse):
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                code = tp.main(["--check"])
        self.assertEqual(code, 0, err.getvalue())

    def test_publication_inputs(self):
        inv = tp.inventory(tp.ROOT)
        self.assertTrue(inv["assets"]["toolkit_verified"])
        images = [d for d in inv["downloads"] if d["kind"] == "container image"]
        self.assertEqual(sum(len(d["refs"]) for d in images), 10)
        for image in images:
            for pin in image["pins"]:
                self.assertRegex(pin, r"^sha256:[0-9a-f]{64}$")
        for name in ("Mantle", "ReactiveObjC", "Squirrel.Mac", "core-js"):
            notice = tp.ROOT / "apps/desktop/notices/mac" / (name + "-LICENSE.txt")
            self.assertIn("Copyright", notice.read_text(encoding="utf-8"))

    def test_every_repository_download_is_reviewed(self):
        inv = tp.inventory(tp.ROOT)
        self.assertEqual([d["name"] for d in inv["downloads"] if not d["role"]], [])
        self.assertTrue(inv["electron"])
        self.assertTrue(inv["web_runtime"])


if __name__ == "__main__":
    unittest.main()
