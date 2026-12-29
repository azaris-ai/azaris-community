"""Tests for the Mac app inventory. Run: python3 -m unittest scripts/test_mac_components.py"""
import contextlib
import gzip
import hashlib
import io
import json
import os
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import desktop_notices as desktop  # noqa: E402
import mac_components as mac  # noqa: E402
import test_third_party as base  # noqa: E402
import third_party as tp  # noqa: E402

MIT = ("Copyright (c) 2026 Example\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n"
       "of this software and associated documentation files\n")
MPL = "Copyright (c) Example\n\nMozilla Public License, version 2.0\n\n1. Definitions\n"
IMSG = MIT.replace("2026 Example", "2026 Peter Steinberger")
PIN = 'const LIMA_VERSION = "2.2.0"\nconst LIMA_SHA256 = "%s"\nfetch(`https://github.com/lima-vm/lima/releases/download/v${LIMA_VERSION}/lima.tar.gz`)\n'


class MacFixture(base.Fixture):
    """The shared fixture plus a small Mac app that passes every check."""

    def setUp(self):
        super().setUp()
        lock = json.loads(self.files["apps/desktop/package-lock.json"])
        lock["packages"].update({
            "node_modules/ws": {"version": "8.22.0", "license": "MIT", "dev": True},
            "node_modules/esbuild": {"version": "0.28.2", "license": "MIT", "dev": True},
            "node_modules/ws/node_modules/ms": {"version": "2.1.3", "license": "ISC", "dev": True},
            "node_modules/unused": {"version": "1.0.0", "license": "MIT", "dev": True},
        })
        self.write("apps/desktop/package-lock.json", json.dumps(lock))
        self.write("apps/desktop/mac/scripts/build.mjs", "import { build } from 'esbuild'\n")
        self.write("apps/desktop/mac/src/main.ts", "import ws from 'ws'\n")
        self.write("apps/desktop/mac/native/azaris-helper/main.swift", "import Foundation\n@preconcurrency import AppKit\n")
        self.meta({
            "mac/src/main.ts": 40, "node_modules/ws/lib/ws.js": 900,
            "node_modules/ws/node_modules/ms/index.js": 60, "node_modules/unused/index.js": 0,
        })

    def write(self, rel, text):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text if isinstance(text, bytes) else text.encode())
        return path

    def meta(self, inputs, imports=(), name="main", script="1234"):
        self.write(f"{mac.OUT}/{name}.js", script)
        self.write(f"{mac.META}/{name}.json", json.dumps({
            "inputs": {k: {"bytes": 1, "imports": []} for k in inputs},
            "outputs": {
                f"dist/mac/{name}.js": {"bytes": len(script), "imports": list(imports),
                                        "inputs": {k: {"bytesInOutput": v} for k, v in inputs.items()}},
                f"dist/mac/{name}.js.map": {"bytes": 0, "imports": [], "inputs": {}},
            }}))

    def problems(self):
        return "\n".join(tp.inventory(self.root)["mac"]["problems"])


class BundleTests(MacFixture):
    def test_dev_dependencies_in_the_bundle_are_listed_as_shipped(self):
        self.assertEqual(self.run_main("--record-bundle"), (0, ""))
        inv = tp.inventory(self.root)
        self.assertEqual([p["name"] for p in inv["mac"]["npm"]], ["ms", "ws"])
        self.assertEqual({p["name"] for p in inv["dev"]} & {"ws", "ms", "esbuild", "unused"}, {"esbuild", "unused"})
        doc = tp.render(inv)
        self.assertIn("### Mac app only", doc)
        self.assertIn("**MIT** (1): ws 8.22.0", doc)
        self.assertNotIn("unused 1.0.0", doc)
        self.assertEqual(self.run_main("--write")[0], 0)
        self.assertEqual(self.run_main("--check"), (0, ""))
        self.assertEqual(self.run_main("--check-bundle"), (0, ""))

    def test_missing_record_fails_check_without_a_build(self):
        self.run_main("--write")
        code, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("scripts/mac_bundle.json is missing", err)

    def test_unknown_inputs_fail_and_nothing_is_recorded(self):
        self.write("apps/desktop/mac/vendor/copied.js", "x")
        cases = {
            "node_modules/not-locked/index.js": "is not in apps/desktop/package-lock.json",
            "../../node_modules/hoisted/index.js": "is not in apps/desktop/package-lock.json",
            "../elsewhere/file.ts": "is not tracked source",
            "mac/src/generated.ts": "is not tracked source",
            "mac/vendor/copied.js": "vendored code",
            "/opt/build/file.js": "Unknown bundled input",
            "http-loader:https://example.invalid/x.js": "Unknown bundled input",
            "<stdin>": "Unknown bundled input",
        }
        for path, message in cases.items():
            with self.subTest(path=path):
                self.meta({"mac/src/main.ts": 1, path: 1})
                code, err = self.run_main("--record-bundle")
                self.assertEqual(code, 1)
                self.assertIn(message, err)
                self.assertFalse((self.root / mac.BUNDLE_RECORD).exists())

    def test_disabled_modules_and_define_shims_are_still_named(self):
        self.meta({"(disabled):node_modules/ws/browser.js": 5, "<define:process.env>": 2, "mac/src/main.ts": 1})
        self.assertEqual(mac.read_metafiles(self.root, tp.tracked(self.root)), ({"node_modules/ws": "8.22.0"}, []))

    def test_only_known_modules_may_stay_outside_the_bundle(self):
        def external(path, kind="require-call"):
            return {"path": path, "kind": kind, "external": True}
        self.meta({"mac/src/main.ts": 1}, [external(n) for n in ("electron", "electron/main", "node:fs", "fs/promises", "bufferutil")]
                  + [external("../../preload/default.js", "require-resolve")])
        self.assertEqual(self.run_main("--record-bundle"), (0, ""))
        for bad in (external("@napi-rs/canvas"), external("./other.js"), external("electron-updater"),
                    external("buffer/"), external("punycode/"), external("process/browser")):
            self.meta({"mac/src/main.ts": 1}, [bad])
            code, err = self.run_main("--record-bundle")
            self.assertEqual(code, 1)
            self.assertIn(f"loads {bad['path']}, which is not in the bundle", err)

    def test_files_that_esbuild_did_not_write_are_refused(self):
        for rel, message in (("extra.js", "no esbuild metafile"), ("addon.node", "Unknown file"), ("notes.wasm", "Unknown file")):
            path = self.write(f"{mac.OUT}/{rel}", "x")
            self.assertIn(message, self.run_main("--record-bundle")[1])
            path.unlink()
        self.write(f"{mac.OUT}/renderer/page.html", "<p>")
        self.assertIn("page.html is in the Mac build but is not a copy of a tracked file", self.run_main("--record-bundle")[1])
        self.write("apps/desktop/mac/src/renderer/page.html", "<p>")
        self.assertEqual(self.run_main("--record-bundle"), (0, ""))
        self.write(f"{mac.OUT}/main.js", "changed after the build")
        self.assertIn("does not match its esbuild metafile", self.run_main("--record-bundle")[1])

    def test_changed_bundle_and_changed_lockfile_are_noticed(self):
        self.run_main("--record-bundle")
        self.meta({"mac/src/main.ts": 1, "node_modules/ws/lib/ws.js": 1, "node_modules/unused/index.js": 7})
        code, err = self.run_main("--check-bundle")
        self.assertEqual(code, 1)
        self.assertIn("node_modules/unused, node_modules/ws/node_modules/ms", err)
        lock = (self.root / tp.DESKTOP_LOCK).read_text()
        self.write(tp.DESKTOP_LOCK, lock.replace("8.22.0", "8.23.0"))
        self.assertIn("lists node_modules/ws 8.22.0", self.problems())

    def test_no_metafile_is_an_error_and_other_bundlers_are_refused(self):
        self.assertEqual(self.run_main("--record-bundle")[0], 0)
        for path in (self.root / mac.META).iterdir():
            path.unlink()
        self.assertIn("No esbuild metafiles", self.run_main("--check-bundle")[1])
        self.write("apps/desktop/mac/scripts/other.mjs", "import { rollup } from 'rollup'\n")
        self.assertIn("other.mjs uses rollup", self.problems())
        package = json.loads((self.root / tp.DESKTOP_PACKAGE).read_text())
        self.write(tp.DESKTOP_PACKAGE, json.dumps({**package, "scripts": {"x": "webpack --mode production"}}))
        self.assertIn("package.json uses webpack", self.problems())

    def test_bundlers_are_found_however_they_are_started(self):
        script = "apps/desktop/mac/scripts/other.mjs"
        for text, tool in (("execFileSync('npx', ['--yes', 'webpack', 'a.ts'])", "webpack"), ("run('node_modules/.bin/rollup')", "rollup"),
                           ("run(join(root, '.bin', 'tsup'))", "tsup"), ("import ncc from '@vercel/ncc'", "@vercel/ncc"),
                           ("run('npm exec -- parcel build')", "parcel"), ("await import('esbuild-wasm')", "esbuild-wasm")):
            with self.subTest(text=text):
                self.write(script, text)
                self.assertEqual(mac.bundlers(self.root, tp.tracked(self.root)).get(script), tool)
        self.write(script, "// import 'webpack'\nimport { defineConfig } from 'vitest/config'\n")
        self.assertNotIn(script, mac.bundlers(self.root, tp.tracked(self.root)))
        # A build nobody can recognise is a problem, not an empty list.
        self.write(mac.BUILD_ENTRY, "import { make } from './make.mjs'\n")
        self.assertIn("build.mjs uses an unknown bundler", self.problems())


class GoTests(MacFixture):
    GO_MOD = ("module github.com/azaris-ai/azaris-community/services/azarisd\n\ngo 1.25\n\nrequire (\n"
              "\texample.com/Acme/mux v0.1.2\n\texample.com/plain v1.0.0 // indirect\n)\n")

    def setUp(self):
        super().setUp()
        self.run_main("--record-bundle")
        self.write("services/azarisd/go.mod", self.GO_MOD)
        self.write("services/azarisd/go.sum", "x")
        self.cache = self.root / "node_modules/cache"  # Outside the inventory walk.
        self.write("node_modules/cache/example.com/!acme/mux@v0.1.2/LICENSE", MPL)
        self.write("node_modules/cache/example.com/plain@v1.0.0/LICENSE.txt", MIT)
        patch = mock.patch.dict(os.environ, {"GOMODCACHE": str(self.cache)})
        patch.start()
        self.addCleanup(patch.stop)

    def test_every_service_module_is_reviewed_from_its_real_license(self):
        self.run_main("--write")
        code, err = self.run_main("--check")
        self.assertEqual(code, 1)
        self.assertIn("Unreviewed Go module example.com/Acme/mux@v0.1.2 in services/azarisd/go.mod", err)
        self.assertEqual(self.run_main("--record-go"), (0, ""))
        doc = tp.render(tp.inventory(self.root))
        self.assertIn("**MPL-2.0** (1): example.com/Acme/mux v0.1.2", doc)
        self.assertIn("https://proxy.golang.org/example.com/!acme/mux/@v/v0.1.2.zip", doc)
        self.assertIn("(`services/local`): module dependencies: none; standard library only", doc)
        self.run_main("--write")
        self.assertEqual(self.run_main("--check"), (0, ""))
        # A second new service is found without naming it anywhere.
        self.write("services/other/cmd/go.mod", "module x\nrequire example.com/new v2.0.0\n")
        self.assertIn("example.com/new@v2.0.0 in services/other/cmd/go.mod", self.problems())
        self.assertIn("services/other/cmd/go.sum is missing", self.problems())

    def test_unreadable_license_is_not_recorded(self):
        self.write("node_modules/cache/example.com/plain@v1.0.0/LICENSE.txt", "All rights reserved.\n")
        code, err = self.run_main("--record-go")
        self.assertEqual(code, 1)
        self.assertIn("No recognised license for example.com/plain@v1.0.0", err)

    def test_replacements_and_copied_modules_are_refused(self):
        self.run_main("--record-go")
        self.assertEqual(self.problems(), "")
        self.write("services/azarisd/go.mod", self.GO_MOD + "replace example.com/plain => ../fork\n")
        self.write("services/azarisd/vendor/modules.txt", "")
        self.assertIn("replaces example.com/plain", self.problems())
        self.assertIn("services/azarisd/vendor holds copied Go modules", self.problems())

    def test_texts_must_match_the_reviewed_license(self):
        self.run_main("--record-go")
        info = tp.inventory(self.root)["mac"]
        texts, missing = mac.program_texts(self.root, info, True)
        self.assertEqual(missing, [])
        self.assertIn("example.com/Acme/mux@v0.1.2 (MPL-2.0): LICENSE", texts["Go-module-licenses.txt"])
        self.write("node_modules/cache/example.com/plain@v1.0.0/LICENSE.txt", MIT + "changed")
        self.assertEqual(mac.program_texts(self.root, info, True)[1], ["Go module example.com/plain@v1.0.0"])


    def test_modules_that_would_be_missed_are_refused(self):
        self.run_main("--record-go")
        self.write("services/azarisd/go.mod", self.GO_MOD.replace("go 1.25", "go 1.16"))
        self.assertIn("services/azarisd/go.mod needs go 1.17 or later", self.problems())
        self.write("services/azarisd/go.mod", self.GO_MOD)
        for rel in ("services/go.work", "apps/desktop/mac/native/tool/go.mod"):
            path = self.write(rel, "module x\n")
            self.assertIn(rel + " is not inventoried", self.problems())
            path.unlink()
        self.write("services/azarisd/peer_darwin.go", "/*\n#cgo LDFLAGS: -framework Security -lbsm\n*/\nimport \"C\"\n")
        self.assertEqual(self.problems(), "")
        self.write("services/azarisd/peer_darwin.go", "/*\n#cgo LDFLAGS: -lssl ${SRCDIR}/libz.a\n#cgo pkg-config: opus\n*/\nimport \"C\"\n")
        problems = self.problems()
        for library in ("-lssl", "${SRCDIR}/libz.a", "pkg-config"):
            self.assertIn("links " + library, problems)


class LicenseTextTests(unittest.TestCase):
    def test_known_texts(self):
        bsd = "Redistribution and use in source and binary forms, with or without\nmodification, are permitted"
        for text, expected in (
            (MIT, "MIT"), (MPL, "MPL-2.0"), ("Apache License\n   Version 2.0, January 2004", "Apache-2.0"),
            (MIT + "\nLicensed under the Apache License, Version 2.0", "Apache-2.0 AND MIT"),
            (bsd, "BSD-2-Clause"), (bsd + "\n * Neither the name of Example nor", "BSD-3-Clause"),
            ("Permission to use, copy, modify, and distribute this software for any\npurpose with or without fee", "ISC"),
            ("GNU GENERAL PUBLIC LICENSE\n" + MIT, None), (MIT + "x" * 400 + "\nGNU Lesser General Public License", None),
            (MPL + "Secondary License means the GNU General Public License", "MPL-2.0"), ("Commons Clause\n" + MIT, None), ("Proprietary", None), ("", None),
        ):
            with self.subTest(expected=expected):
                self.assertEqual(mac.identify_license(text), expected)


class LimaTests(MacFixture):
    def setUp(self):
        super().setUp()
        self.run_main("--record-bundle")
        self.archive = self.root / "node_modules/lima-2.2.0-Darwin-arm64.tar.gz"
        self.archive.parent.mkdir(exist_ok=True)
        self.license = b"Apache License\nVersion 2.0, January 2004\n"
        with tarfile.open(self.archive, "w:gz") as tar:
            for name, data in (("./bin/limactl", b"limactl"), ("./share/doc/lima/LICENSE", self.license),
                               ("./share/lima/lima-guestagent.Linux-aarch64.gz", gzip.compress(b"guest"))):
                info = tarfile.TarInfo(name)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
        self.cache = self.root / "node_modules/cache"
        self.write("node_modules/cache/example.com/a@v1.0.0/LICENSE", MIT)
        self.sha = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        built = {b"limactl": ["example.com/a@v1.0.0"], b"guest": ["example.com/a@v1.0.0", "example.com/b@v2.0.0"]}
        for patch in (mock.patch.object(mac, "go_build_modules", built.__getitem__),
                      mock.patch.dict(os.environ, {"GOMODCACHE": str(self.cache), "AZARIS_LIMA_ARCHIVE": str(self.archive)})):
            patch.start()
            self.addCleanup(patch.stop)

    def pin(self, sha):
        self.write("apps/desktop/mac/scripts/build-host.mjs", PIN % sha)

    def test_lima_is_listed_only_when_a_build_script_pins_it(self):
        self.assertEqual(self.run_main("--record-lima", str(self.archive), "2.2.0"), (0, ""))
        self.assertIsNone(tp.inventory(self.root)["mac"]["lima"])
        self.assertNotIn("Lima", tp.render(tp.inventory(self.root)))
        self.pin(self.sha)
        inv = tp.inventory(self.root)
        self.assertEqual(inv["mac"]["problems"], [])
        doc = tp.render(inv)
        self.assertIn(f"**Lima 2.2.0** (Apache-2.0), pinned in `apps/desktop/mac/scripts/build-host.mjs` by SHA-256 `{self.sha}`", doc)
        self.assertIn("**License not on record** (1): example.com/b v2.0.0", doc)
        self.assertIn("1 Go modules inside Lima 2.2.0 have no license on record", doc)

    def test_other_pins_are_refused(self):
        self.pin(self.sha)
        self.assertIn("has not reviewed", self.problems())
        self.run_main("--record-lima", str(self.archive), "2.2.0")
        self.assertEqual(self.problems(), "")
        self.pin("0" * 64)
        self.assertIn("has not reviewed", self.problems())
        self.write("apps/desktop/mac/scripts/build-host.mjs", PIN % self.sha + PIN % ("0" * 64))
        self.assertIn("has not reviewed", self.problems())  # Two pins, so either could be the one in use.
        self.write("apps/desktop/mac/scripts/build-host.mjs", "const url = 'https://github.com/lima-vm/lima/releases/download/v3/x.tar.gz'\n")
        self.assertIn("SHA-256 missing", self.problems())

    def test_other_downloads_are_refused(self):
        self.write("apps/desktop/mac/scripts/fetch.mjs", "// https://example.invalid/comment\nget('https://example.invalid/tool')\n")
        self.assertEqual(self.problems(), "apps/desktop/mac/scripts/fetch.mjs fetches https://example.invalid/tool, which has no reviewed entry")
        (self.root / "apps/desktop/mac/scripts/fetch.mjs").unlink()
        self.write("apps/desktop/prepare.mjs", "get('https://example.invalid/tool.tar.gz')\n")
        self.assertIn("prepare.mjs fetches", self.problems())
        self.write("apps/desktop/prepare.mjs", "get('https://example.invalid/tool.tar.gz?raw=1')\n")
        self.assertIn("prepare.mjs fetches", self.problems())
        self.write("apps/desktop/prepare.mjs", "")
        self.write("services/azarisd/scripts/fetch.sh", "curl -O https://example.invalid/tool.zip\n")
        self.assertIn("fetch.sh fetches", self.problems())
        package = json.loads((self.root / tp.DESKTOP_PACKAGE).read_text())
        self.write(tp.DESKTOP_PACKAGE, json.dumps({**package, "scripts": {"postinstall": "curl -O https://example.invalid/a.dmg"}}))
        self.assertIn("package.json fetches", self.problems())

    def test_archive_and_every_module_need_a_checked_license(self):
        self.run_main("--record-lima", str(self.archive), "2.2.0")
        self.pin(self.sha)
        info = tp.inventory(self.root)["mac"]
        texts, missing = mac.program_texts(self.root, info, True)
        self.assertEqual(missing, ["Go module example.com/b@v2.0.0"])
        self.assertEqual(texts["Lima-LICENSE.txt"], self.license.decode())
        self.write("node_modules/cache/example.com/b@v2.0.0/COPYING", MPL)
        self.run_main("--record-lima", str(self.archive), "2.2.0")
        info = tp.inventory(self.root)["mac"]
        self.assertEqual(mac.program_texts(self.root, info, True)[1], [])
        self.archive.write_bytes(b"other")
        self.assertIn("archive with the pinned SHA-256", mac.program_texts(self.root, info, True)[1][0])


class SwiftAndAdaptedTests(MacFixture):
    def setUp(self):
        super().setUp()
        self.run_main("--record-bundle")

    def test_helper_sources_and_frameworks(self):
        inv = tp.inventory(self.root)
        self.assertEqual(inv["mac"]["swift"]["frameworks"], ["AppKit", "Foundation"])
        self.assertIn("1 source files covered by the Community license", tp.render(inv))
        self.write("apps/desktop/mac/native/azaris-helper/more.swift", "import struct Alamofire.Session\n")
        for rel in ("Package.swift", "lib/libthing.a", "Thing.xcframework/Info.txt"):
            self.write("apps/desktop/mac/native/azaris-helper/" + rel, "x")
        problems = self.problems()
        self.assertIn("imports Alamofire", problems)
        self.assertEqual(problems.count("Unknown native input"), 3)

    def test_every_way_to_import_and_every_place_for_native_code_is_seen(self):
        for line in ("@_spi(Private) import Alamofire", "import Foundation; import Alamofire", "private import Alamofire",
                     "@preconcurrency internal import Alamofire", "\t@_exported import Alamofire"):
            with self.subTest(line=line):
                self.write("apps/desktop/mac/native/azaris-helper/more.swift", line + "\n")
                self.assertIn("imports Alamofire", self.problems())
        self.write("apps/desktop/mac/native/azaris-helper/more.swift", "")
        self.write("apps/desktop/mac/src/hidden.swift", "import Alamofire\n")
        self.assertIn("mac/src/hidden.swift is outside apps/desktop/mac/native/", self.problems())

    def test_adapted_code_needs_its_own_license_text(self):
        self.write("apps/desktop/mac/native/azaris-helper/messages.swift",
                   "// The decoder is ported from\n// openclaw/imsg (MIT, Copyright (c) Peter Steinberger).\nfunc decodeAttributedBody() {}\n")
        self.write("apps/desktop/mac/src/messages.ts", "// Adapted from openclaw/imsg's MessageSender (MIT).\nconst s = 'pre_dispatch'\n")
        self.assertIn("needs its MIT license text, copied from the project, in apps/desktop/notices/mac/imsg-LICENSE.txt", self.problems())
        self.write("apps/desktop/notices/mac/imsg-LICENSE.txt", MIT)
        self.assertIn("needs its MIT license text", self.problems())
        self.write("apps/desktop/notices/mac/imsg-LICENSE.txt", IMSG)
        self.assertEqual(self.problems(), "")
        doc = tp.render(tp.inventory(self.root))
        self.assertIn("[openclaw/imsg](https://github.com/openclaw/imsg)** (MIT, Peter Steinberger)", doc)
        self.assertIn("`apps/desktop/mac/native/azaris-helper/messages.swift`, `apps/desktop/mac/src/messages.ts`", doc)

    def test_removed_credit_and_unknown_origins_are_refused(self):
        self.write("apps/desktop/notices/mac/imsg-LICENSE.txt", IMSG)
        self.write("apps/desktop/mac/src/messages.ts", "const s = 'pre_dispatch'\n")
        self.assertIn("code adapted from openclaw/imsg without crediting it", self.problems())
        self.write("apps/desktop/mac/src/messages.ts", "// Based on https://github.com/acme/widget\n")
        self.assertIn("credits acme/widget", self.problems())
        self.write("apps/desktop/mac/src/messages.ts", "// Copyright 2024 Example Inc.\n")
        self.assertIn("another copyright notice", self.problems())
        for text in ("// SPDX-License-Identifier: BSD-2-Clause\n", "// Port of the Widget parser (MIT).\n", "// From Widget, Apache 2.0 license\n"):
            self.write("apps/desktop/mac/src/messages.ts", text)
            self.assertIn("mentions license terms without naming the project", self.problems())
        self.write("apps/desktop/mac/src/messages.ts", "// Copied from mac/src/main.ts. © 2026 Azaris\n")
        self.assertEqual(self.problems(), "")


class PackagingTests(MacFixture):
    def setUp(self):
        super().setUp()
        for logo in (self.root / tp.PROVIDER_LOGOS).glob("*.svg"):
            logo.unlink()
        electron = self.root / "apps/desktop/node_modules/electron/dist"
        electron.mkdir(parents=True)
        for name, text in (("version", "44.5.1"), ("LICENSE", "Electron"), ("LICENSES.chromium.html", "Chromium")):
            (electron / name).write_text(text)
        self.write("go/LICENSE", "Copyright 2009 The Go Authors.")
        self.write("services/azarisd/go.mod", GoTests.GO_MOD)
        self.write("services/azarisd/go.sum", "x")
        self.write("node_modules/cache/example.com/!acme/mux@v0.1.2/LICENSE", MPL)
        self.write("node_modules/cache/example.com/plain@v1.0.0/LICENSE", MIT)
        for patch in (mock.patch.dict(os.environ, {"GOMODCACHE": str(self.root / "node_modules/cache")}),
                      mock.patch.multiple(desktop, ROOT=self.root, inventory=lambda: tp.inventory(self.root))):
            patch.start()
            self.addCleanup(patch.stop)
        self.assertEqual(self.run_main("--record-bundle"), (0, ""))
        self.assertEqual(self.run_main("--record-go"), (0, ""))
        for package in tp.inventory(self.root)["mac"]["npm"]:
            self.install(package)
        self.run_main("--write")

    def install(self, package):
        folder = Path(package["lock"]).parent / package["path"]
        self.write(folder / "package.json", json.dumps({"name": package["name"], "version": package["version"]}))
        self.write(folder / "LICENSE", "Terms of " + package["name"])

    def bundle(self, target, official=False):
        dest = Path(tempfile.mkdtemp(dir=self.tmp.name)) / "notices"
        with contextlib.redirect_stderr(io.StringIO()):
            desktop.bundle(dest, self.root / "go", official, target)
        return {p.name: p.read_text() for p in dest.iterdir()}

    def test_hosting_licenses_ship_only_with_apple_silicon(self):
        notices = self.bundle(("darwin", "arm64"))
        self.assertIn("example.com/Acme/mux@v0.1.2 (MPL-2.0)", notices["Go-module-licenses.txt"])
        self.assertIn("Terms of ws", notices["npm-licenses.txt"])
        for target in (("darwin", "x86_64"), ("win32", "AMD64"), ("linux", "x86_64")):
            self.assertNotIn("Go-module-licenses.txt", self.bundle(target))

    def test_replay_server_modules_ship_everywhere(self):
        self.write("services/local/go.mod", "module x\ngo 1.25\nrequire example.com/plain v1.0.0\n")
        self.write("services/local/go.sum", "x")
        self.assertIn("module dependencies: example.com/plain v1.0.0 (MIT)", tp.render(tp.inventory(self.root)))
        self.run_main("--write")
        notices = self.bundle(("win32", "AMD64"))["Go-module-licenses.txt"]
        self.assertIn("example.com/plain@v1.0.0 (MIT)", notices)
        self.assertNotIn("Acme", notices)

    def test_unreviewed_bundle_stops_even_a_preview(self):
        self.meta({"mac/src/main.ts": 1, "node_modules/unused/index.js": 7})
        with self.assertRaisesRegex(SystemExit, "npm packages changed"):
            self.bundle(("darwin", "arm64"))
        self.bundle(("linux", "x86_64"))  # Holds no Mac code.

    def test_python_under_rosetta_still_counts_as_apple_silicon(self):
        for chip, expected in (("1\n", "arm64"), ("", "x86_64")):
            with mock.patch.object(mac.sys, "platform", "darwin"), mock.patch.object(mac.platform, "machine", return_value="x86_64"), \
                    mock.patch.object(mac.subprocess, "run", return_value=mock.Mock(stdout=chip)):
                self.assertEqual(mac.build_machine(), ("darwin", expected))

    def test_an_unrecorded_mac_build_stops_packaging(self):
        (self.root / mac.BUILD_ENTRY).unlink()
        (self.root / mac.BUNDLE_RECORD).unlink()
        self.run_main("--write")
        with self.assertRaisesRegex(SystemExit, "npm packages changed"):
            self.bundle(("darwin", "arm64"))

    def test_missing_go_license_stops_an_official_build(self):
        for package in (p for p in tp.inventory(self.root)["desktop_runtime"] + tp.inventory(self.root)["web_runtime"]):
            self.install(package)
        self.install(tp.inventory(self.root)["electron"])
        self.assertIn("Go-module-licenses.txt", self.bundle(("darwin", "arm64"), official=True))
        (self.root / "node_modules/cache/example.com/plain@v1.0.0/LICENSE").unlink()
        with self.assertRaisesRegex(SystemExit, "Go module example.com/plain@v1.0.0"):
            self.bundle(("darwin", "arm64"), official=True)
        self.bundle(("darwin", "x86_64"), official=True)


class RepositoryTests(unittest.TestCase):
    def test_reviewed_lima_record(self):
        lima = json.loads((tp.ROOT / mac.COMPONENTS).read_text())["lima"]
        self.assertEqual((lima["version"], lima["sha256"], lima["license"]),
                         ("2.2.0", "bbdef91774885a0d05f7b048c4eb89ae2bcf3a0c252ae7ca7934e63df76d93c3", "Apache-2.0"))
        self.assertEqual(len(lima["go_modules"]), 94)


if __name__ == "__main__":
    unittest.main()
