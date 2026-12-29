import contextlib
import io
import json
import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path
from unittest import mock
from zipfile import ZipFile, ZipInfo

from scripts import source_candidate as candidate
from scripts import third_party
from scripts.test_provider_notices import Fixture


class CandidateTests(Fixture):
    def _add_web_icon_fixture(self):
        self.svg_claude = b'<svg xmlns="http://www.w3.org/2000/svg"><title>Claude</title><path d="M1 1h2v2H1z"/></svg>\n'
        self.svg_gemini = b'<svg xmlns="http://www.w3.org/2000/svg"><title>Gemini</title><path d="M2 2h3v3H2z"/></svg>\n'
        self.svg_openai = b'<svg xmlns="http://www.w3.org/2000/svg"><title>OpenAI</title><path d="M3 3h4v4H3z"/></svg>\n'
        self.svg_azaris = b'<svg xmlns="http://www.w3.org/2000/svg"><rect width="32" height="32" fill="#2659e3"/></svg>\n'

        models = self.root / third_party.MODEL_MARKS
        models.mkdir(parents=True, exist_ok=True)
        (models / "claude.svg").write_bytes(self.svg_claude)
        (models / "gemini-color.svg").write_bytes(self.svg_gemini)
        (models / "openai.svg").write_bytes(self.svg_openai)
        (models / "LICENSE.txt").write_text("Model marks from @lobehub/icons-static-svg 1.107.0.\n\nMIT License\n", encoding="utf-8")

        (self.root / "apps/web/public/azaris.svg").write_bytes(self.svg_azaris)

        web_src = self.root / "apps/web/src"
        web_src.mkdir(parents=True, exist_ok=True)
        (self.root / candidate.INTEGRATION_ICON_PATH).write_text(
            f"{candidate.REMOTE_LOGO_ENABLED_LINE}\n"
            f"{candidate.GENERIC_ICONS_DISABLED_LINE}\n"
            "export function integrationLogo(slug: string, live: boolean) {\n"
            "  return live && REMOTE_LOGO_BASE ? REMOTE_LOGO_BASE + slug : undefined\n"
            "}\n",
            encoding="utf-8",
        )
        (self.root / candidate.MODEL_MARK_PATH).write_text(
            f"{candidate.GENERIC_MODEL_MARKS_DISABLED_LINE}\n"
            "export function ModelMark() { return GENERIC_MODEL_MARKS }\n",
            encoding="utf-8",
        )

    def test_changes_only_unlicensed_icons_and_updates_evidence(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        logos = candidate.logos
        icons = self.root / logos.PROVIDERS_DIR
        removed = candidate.substitute(self.root)
        self.assertEqual(removed, {logos.sha256_bytes(b) for b in [self.svg_unresolved, self.svg_vendor]})
        self.assertEqual((icons / "alpha.svg").read_bytes(), self.svg_mit)
        self.assertEqual((icons / "beta.svg").read_bytes(), self.svg_si)
        self.assertEqual((icons / "custom.svg").read_bytes(), self.svg_first)
        self.assertIn(b">GA</text>", (icons / "gamma.svg").read_bytes())
        self.assertIn(b">MY</text>", (icons / "mystery.svg").read_bytes())
        self.assertEqual(self.run_main("--check")[0], 0)
        self.assertEqual(candidate.substitute(self.root), set())

    def test_stale_evidence_stops_export(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        (self.root / candidate.logos.PROVIDERS_DIR / "gamma.svg").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            candidate.substitute(self.root)

    def test_rejects_metadata_traversal_and_links(self):
        for name in (".git/config", "../outside", "x/../../outside", "link"):
            with self.subTest(name=name):
                data = io.BytesIO()
                with ZipFile(data, "w") as archive:
                    entry = ZipInfo(name)
                    if name == "link":
                        entry.external_attr = stat.S_IFLNK << 16
                    archive.writestr(entry, "target")
                with self.assertRaises(ValueError):
                    candidate.unpack(data, self.root)

    def test_generic_icons_replaces_all_third_party_artwork_and_disables_remote_logos(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        self._add_web_icon_fixture()
        logos = candidate.logos
        icons = self.root / logos.PROVIDERS_DIR
        models = self.root / third_party.MODEL_MARKS
        modes = {
            p.relative_to(self.root).as_posix(): 0o644
            for p in self.root.rglob("*")
            if p.is_file()
        }

        removed = candidate.apply_generic_icons(self.root, modes=modes)

        expected_removed = {
            logos.sha256_bytes(b)
            for b in [
                self.svg_mit,
                self.svg_si,
                self.svg_vendor,
                self.svg_unresolved,
                self.svg_claude,
                self.svg_gemini,
                self.svg_openai,
            ]
        }
        self.assertEqual(removed, expected_removed)
        self.assertEqual((icons / "custom.svg").read_bytes(), self.svg_first)
        self.assertEqual((self.root / "apps/web/public/azaris.svg").read_bytes(), self.svg_azaris)
        for name, monogram in (("alpha.svg", b">AL</text>"), ("beta.svg", b">BE</text>"),
                               ("gamma.svg", b">GA</text>"), ("mystery.svg", b">MY</text>")):
            raw = (icons / name).read_bytes()
            self.assertIn(b'data-azaris-generic="true"', raw)
            self.assertIn(monogram, raw)
        for name, monogram in (("claude.svg", b">CL</text>"), ("gemini-color.svg", b">GE</text>"),
                               ("openai.svg", b">OA</text>")):
            raw = (models / name).read_bytes()
            self.assertIn(b'data-azaris-generic="true"', raw)
            self.assertIn(monogram, raw)
        model_license = (models / "LICENSE.txt").read_text(encoding="utf-8")
        self.assertIn("First-party generic model marks", model_license)
        self.assertNotIn("lobehub", model_license.lower())

        self.assertEqual(self.run_main("--check")[0], 0)
        info = logos.summary(self.root)
        self.assertEqual(info["third_party_brand_count"], 0)
        self.assertEqual(info["unlicensed_third_party_count"], 0)
        self.assertEqual(info["licensed_count"], 0)
        self.assertEqual(info["first_party_count"], 5)
        self.assertEqual(info["upstreams"], [])
        self.assertFalse((self.root / logos.NOTICES_DIR / "licenses").exists())
        self.assertFalse(any("/licenses/" in p for p in modes))

        icon_ts = (self.root / candidate.INTEGRATION_ICON_PATH).read_text(encoding="utf-8")
        self.assertIn(candidate.REMOTE_LOGO_DISABLED_LINE, icon_ts)
        self.assertIn(candidate.GENERIC_ICONS_ENABLED_LINE, icon_ts)
        self.assertNotIn("logos.composio.dev", icon_ts)
        model_ts = (self.root / candidate.MODEL_MARK_PATH).read_text(encoding="utf-8")
        self.assertIn(candidate.GENERIC_MODEL_MARKS_ENABLED_LINE, model_ts)

        inv = third_party.inventory(self.root)
        self.assertNotIn("logos.composio.dev", {d["name"] for d in inv["downloads"]})
        self.assertEqual(candidate.apply_generic_icons(self.root, modes=modes), set())

    def test_public_source_keeps_licensed_logos_with_their_licenses(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        self._add_web_icon_fixture()
        logos = candidate.logos
        icons, models = self.root / logos.PROVIDERS_DIR, self.root / third_party.MODEL_MARKS
        kept = [*models.iterdir(), *(self.root / logos.NOTICES_DIR / "licenses").iterdir(),
                *(icons / name for name in ("alpha.svg", "beta.svg", "custom.svg"))]
        before = {p: p.read_bytes() for p in kept}
        removed = candidate.apply_public_icons(self.root)
        self.assertEqual({p: p.read_bytes() for p in kept}, before)
        self.assertEqual(removed, {logos.sha256_bytes(b) for b in (self.svg_unresolved, self.svg_vendor)})
        for name in ("gamma.svg", "mystery.svg"):
            self.assertIn(b'data-azaris-generic="true"', (icons / name).read_bytes())
        info = logos.summary(self.root)
        self.assertEqual((info["licensed_count"], info["unlicensed_third_party_count"]), (2, 0))
        self.assertTrue(info["upstreams"])
        self.assertEqual(self.run_main("--check")[0], 0)
        # Icons that wear a real logo need their dark-mode colours, so the app isn't told they are all initials.
        icon_ts = (self.root / candidate.INTEGRATION_ICON_PATH).read_text(encoding="utf-8")
        self.assertIn(candidate.REMOTE_LOGO_DISABLED_LINE, icon_ts)
        self.assertIn(candidate.GENERIC_ICONS_DISABLED_LINE, icon_ts)
        self.assertIn(candidate.GENERIC_MODEL_MARKS_DISABLED_LINE, (self.root / candidate.MODEL_MARK_PATH).read_text(encoding="utf-8"))
        self.assertEqual(candidate.apply_public_icons(self.root), set())
        (models / "LICENSE.txt").write_text("", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "license of the model marks"):
            candidate.apply_public_icons(self.root)

    def test_disable_remote_logos_rejects_remaining_url_in_source(self):
        self._add_web_icon_fixture()
        (self.root / "apps/web/src/other.ts").write_text(
            "export const url = 'https://logos.composio.dev/api/gmail'\n",
            encoding="utf-8",
        )
        with self.assertRaisesRegex(ValueError, "Remote logo URL remains"):
            candidate.disable_remote_logos(self.root)

    def test_generic_monogram_rules_and_filename_validation(self):
        self.assertIn(b">GC</text>", candidate.generic_provider_icon("googlecalendar.svg"))
        self.assertIn(b">GW</text>", candidate.generic_provider_icon("google_workspace.svg"))
        self.assertIn(b">DS</text>", candidate.generic_model_icon("deepseek-color.svg"))
        self.assertIn(b">CV</text>", candidate.generic_model_icon("custom_vendor-color.svg"))
        with self.assertRaises(ValueError):
            candidate.generic_provider_icon("../bad.svg")
        with self.assertRaises(ValueError):
            candidate.generic_model_icon("BadName.svg")

    def test_public_source_links_and_wording(self):
        for invalid in ("", "org/..", "org/other.git", "org/repo?x", "https://example.invalid/o/r",
                        "org/repo#x", "org/repo/extra", "org/repo'"):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "OWNER/REPO"):
                candidate.prepare_public_source(self.root, invalid)
        paths = ("services/local/go.mod", ".github/pull_request_template.md",
                 ".github/ISSUE_TEMPLATE/config.yml",
                 "apps/web/src/frame/issueDraft.ts", "apps/web/src/screens/channels/Channels.test.tsx",
                 "apps/web/src/screens/settings/index.tsx", "integrations/honcho/README.md", "README.md", "docs/release.md")
        for path in paths:
            target = self.root / path
            target.parent.mkdir(exist_ok=True, parents=True)
            target.write_bytes((candidate.ROOT / path).read_bytes())
        for _ in range(2):
            candidate.prepare_public_source(self.root, "demo-org/review")
        extra = self.root / "docs/new.md"
        extra.write_text("https://github.com/demo-org/review/issues", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "docs/new.md still links to the private repository"):
            candidate.prepare_public_source(self.root, "demo-org/other")
        extra.unlink()
        candidate.prepare_public_source(self.root, "demo-org/review")
        for path in paths[:7]:
            text = (self.root / path).read_text(encoding="utf-8")
            self.assertIn("github.com/demo-org/review/", text)
            self.assertNotIn("github.com/azaris-ai/azaris-community/", text)
        readme = (self.root / "README.md").read_text(encoding="utf-8")
        self.assertNotIn("private preview", readme.lower())
        self.assertIn("New here? Start with the [user guide](#user-guide).", readme)
        self.assertIn("docs/images/chat-meeting-notes.png", readme)
        for private_doc in ("docs/history-review.md", "docs/third-party-review.md", "docs/release.md"):
            self.assertNotIn(private_doc, readme)
        self.assertNotIn("is a private preview.", (self.root / "docs/release.md").read_text(encoding="utf-8"))
        (self.root / paths[3]).write_text("stale")
        with self.assertRaisesRegex(ValueError, "Expected exactly one"):
            candidate.prepare_public_source(self.root, "demo-org/different")

    def test_public_source_rejects_remaining_private_preview_or_evidence_in_readme(self):
        paths = ("services/local/go.mod", ".github/pull_request_template.md",
                 ".github/ISSUE_TEMPLATE/config.yml",
                 "apps/web/src/frame/issueDraft.ts", "apps/web/src/screens/channels/Channels.test.tsx", "apps/web/src/screens/settings/index.tsx", "integrations/honcho/README.md",
                 "README.md", "docs/release.md")
        for path in paths:
            target = self.root / path
            target.parent.mkdir(exist_ok=True, parents=True)
            target.write_bytes((candidate.ROOT / path).read_bytes())
        readme = (self.root / "README.md").read_text(encoding="utf-8")
        (self.root / "README.md").write_text(readme + "Extra Private Preview note.\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "private preview"):
            candidate.prepare_public_source(self.root, "demo-org/review")
        readme = (self.root / "README.md").read_text(encoding="utf-8")
        (self.root / "README.md").write_text(
            readme.replace("Extra Private Preview note.", "See docs/history-review.md."), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "private review doc"):
            candidate.prepare_public_source(self.root, "demo-org/review")

    def test_build_generic_icons_preserves_default_mode_and_is_deterministic(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        self._add_web_icon_fixture()
        (self.root / "apps/desktop").mkdir(parents=True, exist_ok=True)
        (self.root / "apps/desktop/package.json").write_text(json.dumps({"version": "1.0.0"}), encoding="utf-8")
        (self.root / third_party.NOTICES).write_text(
            third_party.render(third_party.inventory(self.root)), encoding="utf-8"
        )

        git = lambda *args: subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True)
        git("init")
        git("config", "user.email", "test@example.invalid")
        git("config", "user.name", "Test")
        git("add", ".")
        git("commit", "-m", "fixture")

        out_dir = Path(self.tmp.name).parent
        default_zip = self.root.parent / (self.root.name + "-default.zip")
        generic_zip_a = self.root.parent / (self.root.name + "-generic-a.zip")
        generic_zip_b = self.root.parent / (self.root.name + "-generic-b.zip")
        self.addCleanup(lambda: [p.unlink(missing_ok=True) for p in (default_zip, generic_zip_a, generic_zip_b)])

        with mock.patch.object(candidate, "ROOT", self.root), contextlib.redirect_stdout(io.StringIO()):
            candidate.build(default_zip)
            candidate.build(generic_zip_a, generic_icons=True)
            candidate.build(generic_zip_b, generic_icons=True)

        self.assertEqual(generic_zip_a.read_bytes(), generic_zip_b.read_bytes())

        with ZipFile(default_zip) as zf:
            names = set(zf.namelist())
            self.assertIn("azaris-community/apps/web/public/provider-notices/licenses/upstream-MIT.txt", names)
            self.assertEqual(zf.read("azaris-community/apps/web/src/providers/alpha.svg"), self.svg_mit)
            self.assertEqual(zf.read("azaris-community/apps/web/public/model-vendors/claude.svg"), self.svg_claude)
            self.assertIn(b"https://logos.composio.dev/api/", zf.read("azaris-community/" + candidate.INTEGRATION_ICON_PATH))
            self.assertIn(b"logos.composio.dev", zf.read("azaris-community/" + third_party.NOTICES))

        with ZipFile(generic_zip_a) as zf:
            names = set(zf.namelist())
            self.assertFalse(any(".git" in n for n in names))
            self.assertFalse(any("/provider-notices/licenses/" in n for n in names))
            self.assertEqual(zf.read("azaris-community/apps/web/public/azaris.svg"), self.svg_azaris)
            self.assertEqual(zf.read("azaris-community/apps/web/src/providers/custom.svg"), self.svg_first)
            self.assertIn(b'data-azaris-generic="true"', zf.read("azaris-community/apps/web/src/providers/alpha.svg"))
            self.assertIn(b'data-azaris-generic="true"', zf.read("azaris-community/apps/web/public/model-vendors/claude.svg"))
            self.assertNotIn(b"logos.composio.dev", zf.read("azaris-community/" + candidate.INTEGRATION_ICON_PATH))
            self.assertNotIn(b"logos.composio.dev", zf.read("azaris-community/" + third_party.NOTICES))
            manifest = json.loads(zf.read("azaris-community/" + candidate.logos.MANIFEST_PATH))
            self.assertEqual(manifest["upstreams"], {})
            self.assertTrue(all(e["status"] == "first-party-generic" for e in manifest["files"]))
            self.assertTrue(all(e["depicts_third_party_brand"] is False for e in manifest["files"]))

        # Verify duplicate original model artwork blocks generic-icons export.
        (self.root / "dup.svg").write_bytes(self.svg_claude)
        git("add", "dup.svg")
        git("commit", "-m", "dup")
        dup_zip = self.root.parent / (self.root.name + "-dup.zip")
        self.addCleanup(lambda: dup_zip.unlink(missing_ok=True))
        with mock.patch.object(candidate, "ROOT", self.root), self.assertRaisesRegex(ValueError, "duplicated"):
            candidate.build(dup_zip, generic_icons=True)

    PUBLIC_FILES = ("services/local/go.mod", ".github/pull_request_template.md", ".github/ISSUE_TEMPLATE/config.yml",
                    "apps/web/src/frame/issueDraft.ts", "apps/web/src/screens/channels/Channels.test.tsx", "apps/web/src/screens/settings/index.tsx", "integrations/honcho/README.md", "README.md", "docs/release.md")
    PLIST = (b'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
             b'"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict/></plist>\n')

    def _commit_mac_fixture(self):
        self.assertEqual(self.run_main("--write")[0], 0)
        self._add_web_icon_fixture()
        files = {path: (candidate.ROOT / path).read_bytes() for path in self.PUBLIC_FILES}
        # Read, not spelled out: these tests also run in the exported repository, which has another name.
        self.module = files["services/local/go.mod"].splitlines()[0].removeprefix(b"module ").removesuffix(b"services/local")
        module = self.module + b"services/azarisd"
        files.update({
            "apps/desktop/package.json": b'{"version": "1.0.0"}\n',
            "apps/desktop/mac/src/main.ts": b"export const greeting: string = 'hello'\n",
            "apps/desktop/mac/native/azaris-helper/main.swift": b'import Foundation\nprint("hello")\n',
            "apps/desktop/mac/resources/host/ai.example.daemon.plist": self.PLIST,
            "apps/desktop/mac/resources/icon.png": b"\x89PNG\r\n\x1a\n\x00\xff\r\n",
            "apps/desktop/mac/scripts/stamp.mjs": b"export const flag = '-X " + module + b"/internal/hello.Build=1'\n",
            "apps/desktop/mac/scripts/check.sh": b"#!/bin/sh\nexit 0\n",
            "services/local/main.go": b"package main\n\nfunc main() {}\n",
            "services/azarisd/go.mod": b"module " + module + b"\n\ngo 1.25\n",
            "services/azarisd/internal/hello/hello.go": b'package hello\n\nvar Build = "dev"\n',
            "services/azarisd/cmd/azarisd/main.go":
                b'package main\n\nimport "' + module + b'/internal/hello"\n\nfunc main() { println(hello.Build) }\n',
        })
        for rel, data in files.items():
            path = self.root / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        (self.root / "apps/desktop/mac/scripts/check.sh").chmod(0o755)
        self.git("init")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Test")
        self.commit()
        return files

    def git(self, *args):
        subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-m", "fixture")

    def _export(self, **kwargs):
        target = self.root.parent / (self.root.name + "-mac.zip")
        target.unlink(missing_ok=True)
        self.addCleanup(lambda: target.unlink(missing_ok=True))
        with mock.patch.object(candidate, "ROOT", self.root), contextlib.redirect_stdout(io.StringIO()):
            candidate.build(target, **kwargs)
        out = Path(self.tmp.name) / "exported"
        candidate.unpack(target, out)
        for item in ZipFile(target).infolist():
            (out / item.filename).chmod(item.external_attr >> 16 & 0o777)
        return out / "azaris-community"

    def test_mac_and_go_sources_export_as_a_buildable_tree(self):
        files = self._commit_mac_fixture()
        tree = self._export(public_repo="example-org/copy")
        for rel in files:
            if rel.startswith("apps/desktop/mac/") and not rel.endswith("stamp.mjs"):
                self.assertEqual((tree / rel).read_bytes(), files[rel], rel)
        self.assertTrue(os.access(tree / "apps/desktop/mac/scripts/check.sh", os.X_OK))
        self.assertIn("github.com/example-org/copy/services/azarisd/internal/hello.Build",
                      (tree / "apps/desktop/mac/scripts/stamp.mjs").read_text())
        for path in (tree / "services").rglob("*.*"):
            self.assertNotIn(self.module, path.read_bytes(), path.name)
        if shutil.which("go"):
            env = {**os.environ, "GOPROXY": "off", "GOFLAGS": "-mod=readonly", "GOWORK": "off"}
            for module in ("services/local", "services/azarisd"):
                subprocess.run(["go", "vet", "./..."], cwd=tree / module, env=env, check=True, capture_output=True)
        if sys.platform == "darwin" and shutil.which("swiftc"):
            subprocess.run(["swiftc", "-typecheck", str(tree / "apps/desktop/mac/native/azaris-helper/main.swift")], check=True)
            subprocess.run(["plutil", "-lint", "-s", str(tree / "apps/desktop/mac/resources/host/ai.example.daemon.plist")], check=True)

    def test_unknown_module_path_stops_a_public_export(self):
        self._commit_mac_fixture()
        (self.root / "services/azarisd/go.mod").write_text("module example.com/private/azarisd\n")
        self.commit()
        with self.assertRaisesRegex(ValueError, "Go module path in services/azarisd/go.mod"):
            self._export(public_repo="example-org/copy")

    def test_old_module_path_left_in_another_file_stops_a_public_export(self):
        self._commit_mac_fixture()
        (self.root / "services/azarisd/Makefile").write_bytes(b"build:\n\tgo build -ldflags '-X " + self.module + b"services/azarisd.V=1'\n")
        self.commit()
        with self.assertRaisesRegex(ValueError, "services/azarisd/Makefile still names the old Go module path"):
            self._export(public_repo="example-org/copy")

    def test_files_that_would_go_missing_stop_the_export(self):
        self._commit_mac_fixture()
        (self.root / ".gitignore").write_text("*.plist\n")
        self.commit()
        with self.assertRaisesRegex(ValueError, "matches .gitignore"):
            self._export()
        (self.root / ".gitignore").unlink()
        (self.root / ".gitattributes").write_text("*.swift export-ignore\n")
        self.commit()
        with self.assertRaisesRegex(ValueError, "leaves out tracked files"):
            self._export()

    def test_unreviewed_mac_inputs_stop_the_export(self):
        self._commit_mac_fixture()
        (self.root / "apps/desktop/mac/native/azaris-helper/main.swift").write_text("import Alamofire\n")
        self.commit()
        with self.assertRaisesRegex(ValueError, "imports Alamofire"):
            self._export()
