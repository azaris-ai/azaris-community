#!/usr/bin/env python3
"""Unit tests for scripts/preflight.py using temporary git fixtures."""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import preflight  # noqa: E402

SAFE_COMPOSE = """\
services:
  replay:
    build: .
    ports:
      - "127.0.0.1:3210:3210"
    volumes:
      - azaris-data:/var/lib/azaris
volumes:
  azaris-data: {}
"""


def _git(repo: Path, *args: str) -> None:
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "Test",
        "GIT_AUTHOR_EMAIL": "test@example.invalid",
        "GIT_COMMITTER_NAME": "Test",
        "GIT_COMMITTER_EMAIL": "test@example.invalid",
    }
    subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        env=env,
    )


def _write(repo: Path, rel: str, content: str | bytes) -> Path:
    path = repo / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, bytes):
        path.write_bytes(content)
    else:
        path.write_text(content, encoding="utf-8")
    return path


def _make_fixture(tmp: str, *, with_license: bool = False, commit: bool = True) -> Path:
    repo = Path(tmp) / "repo"
    repo.mkdir()
    _git(repo, "init")
    _write(repo, "README.md", "# Demo\n")
    _write(repo, "SECURITY.md", "# Security\n")
    _write(repo, "docs/streaming.md", "# Streaming\n")
    _write(repo, "docs/release.md", "# Release\n")
    _write(repo, "compose.yaml", SAFE_COMPOSE)
    if with_license:
        _write(repo, "LICENSE", "MIT License\n")
    _git(repo, "add", ".")
    if commit:
        _git(repo, "commit", "-m", "initial")
    return repo


def _snapshot(repo: Path) -> dict[str, bytes]:
    snap: dict[str, bytes] = {}
    for path in sorted(repo.rglob("*")):
        if ".git" in path.parts:
            continue
        if path.is_file():
            snap[path.relative_to(repo).as_posix()] = path.read_bytes()
    return snap


def _run_cli(repo: Path, *extra: str) -> tuple[int, str]:
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = preflight.main(["--root", str(repo), "--no-gitleaks", *extra])
    return code, buf.getvalue()


class PreflightTest(unittest.TestCase):
    def setUp(self) -> None:
        # A maintainer's own word list must not change these results.
        patch = mock.patch.dict(os.environ)
        patch.start()
        os.environ.pop(preflight.WORDS_ENV, None)
        self.addCleanup(patch.stop)

    def test_dev_mode_allows_missing_license_but_release_blocks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=False)
            dev_code, dev_out = _run_cli(repo)
            self.assertEqual(dev_code, 0, dev_out)
            self.assertIn("WARN [license]", dev_out)

            rel_code, rel_out = _run_cli(repo, "--release")
            self.assertEqual(rel_code, 1, rel_out)
            self.assertIn("ERROR [license]", rel_out)

    def test_release_passes_with_tracked_license(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            code, out = _run_cli(repo, "--release")
            self.assertEqual(code, 0, out)
            self.assertIn("Preflight (release) passed", out)

    def test_untracked_files_are_not_blockers(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, ".env", "API_KEY=untracked-secret\n")
            _write(repo, "apps/web/dist/index.js", "console.log(1)\n")
            _write(repo, "scratch.txt", "/Us" + "ers/privateperson/notes\n")
            code, out = _run_cli(repo, "--release")
            self.assertEqual(code, 0, out)

    def test_missing_and_untracked_required_docs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _git(repo, "rm", "-f", "docs/streaming.md")
            code, out = _run_cli(repo)
            self.assertEqual(code, 1, out)
            self.assertIn("ERROR [docs] docs/streaming.md:", out)

            # Recreate on disk without staging: warn in dev, error in release.
            _write(repo, "docs/streaming.md", "# Streaming\n")
            dev_code, dev_out = _run_cli(repo)
            self.assertEqual(dev_code, 0, dev_out)
            self.assertIn("WARN [docs] docs/streaming.md:", dev_out)

            rel_code, rel_out = _run_cli(repo, "--release")
            self.assertEqual(rel_code, 1, rel_out)
            self.assertIn("ERROR [docs] docs/streaming.md:", rel_out)

    def test_private_env_and_key_files_blocked(self) -> None:
        cases = [
            ".env",
            ".env.production",
            "certs/server.key",
            "certs/ca.pem",
            "override.local",
            ".hermes/auth.json",
            "state/app.sqlite3",
            "ssh/id_ed25519",
        ]
        for rel in cases:
            with self.subTest(rel=rel), tempfile.TemporaryDirectory() as tmp:
                repo = _make_fixture(tmp, with_license=True, commit=False)
                _write(repo, rel, "placeholder\n")
                _git(repo, "add", rel)
                code, out = _run_cli(repo)
                self.assertEqual(code, 1, out)
                self.assertIn("ERROR [private-file]", out)

        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, ".env.example", "PORT=3210\n")
            _git(repo, "add", ".env.example")
            code, out = _run_cli(repo)
            self.assertEqual(code, 0, out)

    def test_machine_paths_blocked_and_never_printed(self) -> None:
        samples = [
            "/Us" + "ers/secretuser/work/repo",
            "/ho" + "me/secretuser/work/repo",
            "C:\\Us" + "ers\\secretuser\\repo",
            "/mnt/c/Us" + "ers/secretuser/repo",
            "'C:\\\\Us" + "ers\\\\secretuser\\\\repo'",  # As a JavaScript string spells it.
            "/Vol" + "umes/PrivateDrive/data",
            "/private/var/fol" + "ders/xx/tmp",
        ]
        for sample in samples:
            with self.subTest(sample=sample), tempfile.TemporaryDirectory() as tmp:
                repo = _make_fixture(tmp, with_license=True, commit=False)
                _write(repo, "notes.txt", f"path = {sample}\n")
                _git(repo, "add", "notes.txt")
                code, out = _run_cli(repo)
                self.assertEqual(code, 1, out)
                self.assertIn("ERROR [machine-path] notes.txt:1:", out)
                self.assertNotIn("secretuser", out)
                self.assertNotIn("PrivateDrive", out)
                self.assertNotIn(tmp, out)

    def test_placeholder_home_path_allowed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, "test_sample.go", 'const s = "/ho' + 'me/me/.hermes"\n')
            _git(repo, "add", "test_sample.go")
            code, out = _run_cli(repo)
            self.assertEqual(code, 0, out)

    def test_made_up_homes_are_allowed_only_in_tests(self) -> None:
        homes = ["/Us" + f"ers/{name}/Documents" for name in ("x", "jsmith", "other")]
        for rel, expected in (("apps/desktop/mac/test/files.test.ts", 0), ("services/azarisd/paths_test.go", 0),
                              ("scripts/test_paths.py", 0), ("apps/desktop/mac/src/files.ts", 3), ("docs/contest.md", 3)):
            with self.subTest(rel=rel):
                self.assertEqual(len(preflight.check_text_content(rel, "\n".join(homes))), expected)
        for name in ("jsmithson", "Other", "realperson"):
            line = "/Us" + f"ers/{name}/Documents"
            self.assertEqual(len(preflight.check_text_content("test/files.test.ts", line)), 1, name)

    def test_mac_sources_pass_and_mac_build_output_does_not(self) -> None:
        plist = '<?xml version="1.0"?>\n<plist version="1.0"><dict/></plist>\n'
        good = {
            "apps/desktop/mac/resources/entitlements.mac.plist": plist,
            "apps/desktop/mac/resources/host/ai.example.host.daemon.plist": plist,
            "apps/desktop/mac/resources/AppIcon.icon/icon.json": "{}\n",
            "apps/desktop/mac/scripts/build.mjs": "export {}\n",
            "apps/desktop/mac/native/azaris-helper/main.swift": "import Foundation\n",
            "apps/desktop/mac/test/fixtures/two-pages.pdf": b"%PDF-1.7\x00\x01",
            "services/azarisd/cmd/azarisd/main.go": "package main\n",
        }
        bad = {
            "apps/desktop/mac/build/entitlements.mac.plist": plist,
            "apps/desktop/mac/resources/build/x.plist": plist,
            "apps/desktop/dist/mac/main.js": "x\n",
            "apps/desktop/mac/dist-native/readme.txt": "x\n",
            "apps/desktop/mac/dist-host/arm64/lima/VERSION": "2.2.0\n",
            "apps/desktop/mac/native/.build/debug.yaml": "x\n",
            "apps/desktop/mac/resources/tool.sh": "x\n",
            "apps/desktop/mac/resources/host/azarisd.plist": b"\xcf\xfa\xed\xfe" + b"\0" * 32,
            "apps/desktop/mac/native/libx.txt": b"!<arch>\n",
            "out/Azaris.app/Contents/Info.plist": plist,
            "out/Azaris.dmg": "x\n",
            "apps/desktop/mac/Build/Info.txt": "x\n",
            "apps/desktop/mac/src/decoder.wasm": b"\0asm",
            "services/azarisd/rsrc_windows_arm64.syso": b"\x64\xaa",
            "apps/desktop/mac/test/fixtures/lima.tar.gz": b"\x1f\x8b",
        }
        for rel, content in good.items():
            blob = content if isinstance(content, bytes) else content.encode()
            self.assertEqual(preflight.check_private_path(rel) + preflight.check_build_output(rel, [blob]), [], rel)
        for rel, content in bad.items():
            blob = content if isinstance(content, bytes) else content.encode()
            self.assertEqual([f.check for f in preflight.check_build_output(rel, [blob])], ["build-output"], rel)
        for rel in ("keys/Example.p8", "apps/desktop/mac/Azaris.provisionprofile"):
            self.assertEqual(preflight.check_private_path(rel)[0].check, "private-file")

    def test_only_the_reviewed_copy_of_an_archive_passes(self) -> None:
        for rel, checksum in preflight.REVIEWED_ARCHIVES.items():
            blob = (preflight.ROOT / rel).read_bytes()
            self.assertEqual(hashlib.sha256(blob).hexdigest(), checksum, rel)
            self.assertEqual(preflight.check_build_output(rel, [blob]), [], rel)
            for name, blobs in ((rel, [blob + b"x"]), (rel, [blob, b"staged"]), (rel.replace("vendor/", "vendor/other-"), [blob])):
                self.assertEqual([f.check for f in preflight.check_build_output(name, blobs)], ["build-output"], name)

    # Samples are split so that this file passes its own checks.
    TEAM = "9ZY8" + "XW7V6U"
    PRIVATE = {
        f'const team = "{TEAM}"': "signing or notary identity",
        f'certificate leaf[subject.' + f'OU] = "{TEAM}"': "signing or notary identity",
        f"Developer ID Application: Someone Ltd ({TEAM})": "signing or notary identity",
        f"{TEAM}.ai.azaris.desktop": "signing or notary identity",
        "export KEY=AuthKey_" + "AB12" + "CD34EF.p8": "signing or notary identity",
        "keys=$HOME/.private" + "_keys/list.txt": "signing or notary identity",
        "APPLE_API_ISSUER" + "=12345678-" + "1234-1234-1234-123456789abc": "signing or notary identity",
        "// See docs/" + "design/some-plan.md": "path to a private design document",
        "// docs/" + "local-access.md section 3": "path to a private design document",
        'import "github.com/azaris-ai/' + 'azaris/services/platform/internal/x"': "link to the private repository",
        "wss://some-app.fly" + ".dev/v1/tunnel": "internal hostname",
        "http://some-app.fly" + "cast:8080": "internal hostname",
        "http://azaris-thing" + ".internal": "internal hostname",
        "abc123.vm.some-app" + ".internal": "internal hostname",
        "https://" + "0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42": "Sentry DSN",
        "https://o4500000000" + ".ingest.us.sentry.io": "Sentry DSN",
        "aws s3" + " cp a s3://bucket": "release upload command",
        "run('aw" + "s', ['s3', 'cp', file])": "release upload command",
        "aw" + "s --endpoint-url https://example.invalid s3 cp a b": "release upload command",
        "  --upload" + '-file "$2" "$endpoint/$1"': "release upload command",
        "curl --aws" + '-sigv4 "aws:amz:auto:s3" "$url"': "release upload command",
        "registry.fly" + ".io/some-agents:v1": "internal hostname",
        "<key>TeamIdentifier</key>\n" + f"<string>{TEAM}</string>": "signing or notary identity",
        "teamID:\n\n" + f'  "{TEAM}",': "signing or notary identity",
        "issuer:\n  12345678-" + "1234-1234-1234-123456789abc": "signing or notary identity",
        "gh release" + " upload v1 a.dmg": "release upload command",
        "electron-builder --publish" + " always": "release upload command",
    }

    def test_private_references_blocked_and_never_printed(self) -> None:
        for sample, message in self.PRIVATE.items():
            with self.subTest(sample=sample):
                found = preflight.check_private_references("apps/desktop/mac/src/a.ts", "one\n" + sample + "\n")
                self.assertEqual([(f.check, f.line) for f in found], [("private-reference", 2 + sample.count("\n"))])
                self.assertIn(message, found[0].message)
                self.assertNotIn(sample, found[0].format())
        for rel in ("apps/desktop/mac/scripts/release-mac.sh", "scripts/upload-feed.mjs", "tools/publish.sh", "scripts/release", "apps/desktop/mac/scripts/mac-release.sh",
                    "tools/ship-upload.command", "docs/design" + "/plan.md"):
            self.assertEqual(len(preflight.check_private_references(rel, "")), 1, rel)

    def test_ordinary_signing_and_host_text_is_allowed(self) -> None:
        text = "\n".join([
            "set CSC_NAME to the approved publisher, for example `Example LLC (ABCDEFGHIJ)`",
            "CSC_NAME='Example LLC (ABCDE12345)'", "requireSettings('APPLE_API_KEY','APPLE_API_KEY_ID','APPLE_API_ISSUER')",
            "electron-builder --config builder.cjs --publish never", "http://ollama.internal:11434", "host.docker.internal",
            "https://metadata.google.internal/v1", "https://llm.internal.example/v1", "https://us.sentry.io/api/0",
            "https://azaris.ai/privacy", "https://fly.storage.tigris.dev", "docs/designs.md", "const CHECKSUM8 = 'A1B2C3D4E5F6'",
            "Check the signing record against SHA256SUMS", "registry.fly.io/app", "github.com/azaris-ai/azaris-community/services/local", "awsome s3 cp", "uploadFile()",
        ])
        self.assertEqual(preflight.check_private_references("apps/desktop/package-signed.cjs", text), [])
        for rel in ("apps/desktop/package-signed.cjs", "docs/release.md", "apps/web/src/upload-button.tsx", "scripts/review_history.py",
                    "apps/desktop/mac/src/files/upload.ts", "docs/releases.txt"):
            self.assertEqual(preflight.check_private_references(rel, ""), [], rel)

    def test_allowlist_covers_only_the_named_host_and_files(self) -> None:
        host, other = "tunnel-example.fly" + ".dev", "other-example.fly" + ".dev"
        allow = {
            "fly_hosts": [{"host": host, "paths": ["services/azarisd/tunnel.go"], "reason": "Preview tunnel"}],
            "signing_identity": [{"paths": ["services/azarisd/peer.go"], "reason": "Checks who is calling"}],
        }
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, preflight.ALLOW_FILE, json.dumps(allow))
            _write(repo, "services/azarisd/tunnel.go", f'const url = "wss://{host}/v1"\n')
            _write(repo, "services/azarisd/peer.go", f'const team = "{self.TEAM}"\n')
            _git(repo, "add", ".")
            code, out = _run_cli(repo)
            self.assertEqual(code, 0, out)
            self.assertNotIn("[allowlist]", out)

            _write(repo, "services/azarisd/tunnel.go", f'const url = "wss://{other}/v1"\n')
            _write(repo, "services/azarisd/other.go", f'const url = "wss://{host}/v1"\nconst team = "{self.TEAM}"\n')
            _git(repo, "add", ".")
            code, out = _run_cli(repo)
            self.assertEqual(code, 1, out)
            for place in ("tunnel.go:1: internal hostname", "other.go:1: internal hostname", "other.go:2: signing or notary identity"):
                self.assertIn(place, out)
            self.assertIn("WARN [allowlist] services/azarisd/tunnel.go: entry no longer needed", out)

    def test_upload_commands_need_a_reviewed_file(self) -> None:
        line = "curl --upload" + "-file app.zip https://example.org/\n"
        entry = {"paths": ["feed.cjs"], "reason": "Runs in GitHub Actions"}
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, preflight.ALLOW_FILE, json.dumps({"upload_command": [entry]}))
            _write(repo, "feed.cjs", line)
            _git(repo, "add", ".")
            code, out = _run_cli(repo)
            self.assertEqual(code, 0, out)
            self.assertNotIn("[allowlist]", out)
            _write(repo, "other.cjs", line)
            _write(repo, "feed.cjs", "nothing\n")
            _git(repo, "add", ".")
            code, out = _run_cli(repo)
            self.assertEqual(code, 1, out)
            self.assertIn("other.cjs:1: release upload command", out)
            self.assertIn("WARN [allowlist] feed.cjs: entry no longer needed", out)

    def test_untracked_allowlist_is_an_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, preflight.ALLOW_FILE, "{}")
            code, out = _run_cli(repo)
            self.assertEqual(code, 1, out)
            self.assertIn("stage the allowlist", out)

    def test_git_copy_symlinks_and_unreadable_text_are_checked(self) -> None:
        home = "/Us" + "ers/secretuser/notes"
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, "fixed.md", home + "\n")
            _write(repo, "gone.md", home + "\n")
            (repo / "link").symlink_to(home)
            _write(repo, "utf16.plist", "<plist/>".encode("utf-16"))
            _write(repo, "binary.plist", b"bplist00\x00\x01")
            _write(repo, "icon.png", b"\x89PNG\r\n\x1a\n\x00")
            _git(repo, "add", ".")
            _git(repo, "commit", "-m", "leaks")
            _write(repo, "fixed.md", "clean, but not staged\n")
            (repo / "gone.md").unlink()
            code, out = _run_cli(repo)
            self.assertEqual(code, 1, out)
            for place in ("[machine-path] fixed.md:1:", "[machine-path] gone.md:1:", "[machine-path] link:1:",
                          "[unreadable] utf16.plist:", "[unreadable] binary.plist:"):
                self.assertIn(place, out)
            self.assertNotIn("icon.png", out)
            self.assertNotIn("secretuser", out)

    def test_malformed_allowlist_allows_nothing(self) -> None:
        host = "tunnel-example.fly" + ".dev"
        entry = {"host": host, "paths": ["a.go"], "reason": "Tunnel"}
        for data in ("not json", [], {"fly_hosts": [{**entry, "reason": " "}]}, {"fly_hosts": [{**entry, "paths": ["services/*"]}]},
                     {"fly_hosts": [{**entry, "paths": []}]}, {"fly_hosts": [entry], "anything": []}, {"signing_identity": ["a.go"]}):
            with self.subTest(data=data), tempfile.TemporaryDirectory() as tmp:
                repo = _make_fixture(tmp, with_license=True)
                _write(repo, preflight.ALLOW_FILE, data if isinstance(data, str) else json.dumps(data))
                _write(repo, "a.go", f"// {host}\n")
                _git(repo, "add", ".")
                code, out = _run_cli(repo)
                self.assertEqual(code, 1, out)
                self.assertIn("ERROR [allowlist]", out)
                self.assertIn("ERROR [private-reference] a.go:1:", out)

    def test_private_word_list(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            words = _write(Path(tmp), "words.txt", "# customers\n\nZorblatt\nQuux Farms\n")
            _write(repo, "a.md", "Zorblatts and prezorblatt are fine.\nFixed for zorblatt_home.\nMet quux\nfarms today.\n")
            _write(repo, "docs/zorblatt-notes.md", "x\n")
            _git(repo, "add", ".")
            code, out = _run_cli(repo, "--private-words", str(words))
            self.assertEqual(code, 1, out)
            for expected in ("a.md:2: matches entry 3", "a.md:3: matches entry 4", "file name matches entry 3"):
                self.assertIn(expected, out)
            self.assertNotIn("Zorblatt", out)
            self.assertNotIn("quux", out.lower())
            self.assertEqual(out.count("[private-word]"), 3)
            with mock.patch.dict(os.environ, {preflight.WORDS_ENV: str(words)}):
                self.assertEqual(_run_cli(repo)[0], 1)
            self.assertEqual(_run_cli(repo)[0], 0)
            self.assertIn("WARN [private-word] no private word list", _run_cli(repo, "--release")[1])

    def test_private_words_inside_identifiers_and_wrapped_comments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # Editors may save the list with a byte order mark.
            path = _write(Path(tmp), "words.txt", "\ufeffZorblatt\nQuux Farms\nBee\nCaf\u00e9 Uno\n")
            words, problems = preflight.load_private_words(Path(tmp) / "repo", path, [])
        self.assertEqual(problems, [])
        for text, entry in (("fixZorblattLogin()", 1), ("HTTPZorblatt", 1), ("zorblatt2", 1), ("ZORBLATT_ID", 1), ("quux-farms.test", 2),
                            ("quuxFarms", 2), ("// for Quux\n  // Farms", 2), ("the bee sting", 3), ("cafe\u0301-uno", 4)):
            found = preflight.check_private_words("a.ts", text, words)
            self.assertEqual([f.message for f in found], [f"matches entry {entry} of the private word list"], text)
        for text in ("prezorblatt", "zorblatts", "beer", "sha512-xBeeQ7", "5bee9", "Quux and Farms"):
            self.assertEqual(preflight.check_private_words("a.ts", text, words), [], text)
        self.assertEqual(len(preflight.check_private_words("test/quux-farms.test.ts", "", words)), 1)

    def test_private_word_list_must_be_readable_and_untracked(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            empty = _write(Path(tmp), "empty.txt", "# nothing\n")
            listed = _write(repo, "words.txt", "Zorblatt\n")
            for path, message in ((Path(tmp) / "absent.txt", "cannot read"), (empty, "is empty"), (listed, "outside the checkout")):
                code, out = _run_cli(repo, "--private-words", str(path))
                self.assertEqual(code, 1, out)
                self.assertIn(message, out)
            _write(repo, ".gitignore", "words.txt\n")
            self.assertEqual(_run_cli(repo, "--private-words", str(listed))[0], 0)
            _git(repo, "add", "-f", "words.txt")
            self.assertIn("outside the checkout", _run_cli(repo, "--private-words", str(listed))[1])

    def test_secret_content_blocked_and_never_printed(self) -> None:
        fake_pem = "-----BEGIN RSA " + "PRIVATE KEY-----"
        fake_or = "sk-or-v1-" + ("ab12cd34" * 8)
        fake_gh = "ghp_" + ("Ab12Cd34Ef56" * 3)
        for marker in (fake_pem, fake_or, fake_gh, "ck_" + "a" * 24, "ApiKey_" + "b" * 24):
            with self.subTest(marker=marker[:10]), tempfile.TemporaryDirectory() as tmp:
                repo = _make_fixture(tmp, with_license=True, commit=False)
                _write(repo, "leak.txt", f"value={marker}\n")
                _git(repo, "add", "leak.txt")
                code, out = _run_cli(repo)
                self.assertEqual(code, 1, out)
                self.assertIn("ERROR [secret] leak.txt:1:", out)
                self.assertNotIn(marker, out)

    def test_staged_blob_checked_even_if_working_tree_reverted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, "README.md", "# Demo\n" + "/Us" + "ers/stagedonly/src\n")
            _git(repo, "add", "README.md")
            _write(repo, "README.md", "# Demo\n")
            code, out = _run_cli(repo)
            self.assertEqual(code, 1, out)
            self.assertIn("ERROR [machine-path] README.md:2:", out)
            self.assertNotIn("stagedonly", out)

    def test_unreviewed_build_outputs_blocked(self) -> None:
        cases: list[tuple[str, str | bytes]] = [
            ("apps/web/dist/app.js", "console.log(1)\n"),
            ("node_modules/pkg/index.js", "module.exports = {}\n"),
            ("coverage/lcov.info", "TN:\n"),
            ("apps/web/tsconfig.tsbuildinfo", "{}\n"),
            ("assets/bundle.min.js", "(()=>{})()\n"),
            (".DS_Store", b"\x00\x00\x00\x01Bud1"),
            ("services/local/local", b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 32),
            ("services/local/azaris", b"\xcf\xfa\xed\xfe" + b"\x00" * 32),
        ]
        for rel, content in cases:
            with self.subTest(rel=rel), tempfile.TemporaryDirectory() as tmp:
                repo = _make_fixture(tmp, with_license=True, commit=False)
                _write(repo, rel, content)
                _git(repo, "add", rel)
                code, out = _run_cli(repo)
                self.assertEqual(code, 1, out)
                self.assertIn("ERROR [build-output]", out)

    def test_compose_binds_safe_variants(self) -> None:
        safe = """\
services:
  app:
    ports:
      - "127.0.0.1:3210:3210"
      - "[::1]:3211:3211/tcp"
      - "localhost:3212:3212"
      - target: 3213
        published: "3213"
        host_ip: 127.0.0.1
    volumes:
      - azaris-live-data:/var/lib/azaris
      - /var/lib/anonymous
      - type: volume
        source: azaris-live-data
        target: /data
      - type: tmpfs
        target: /tmp
volumes:
  azaris-live-data: {}
"""
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            _write(repo, "compose.live.yaml", safe)
            _git(repo, "add", "compose.live.yaml")
            code, out = _run_cli(repo)
            self.assertEqual(code, 0, out)

    def test_compose_unsafe_binds_blocked(self) -> None:
        unsafe_cases = [
            ("wildcard port", 'services:\n  app:\n    ports:\n      - "0.0.0.0:3210:3210"\n'),
            ("bare port", 'services:\n  app:\n    ports:\n      - "3210:3210"\n'),
            ("ipv6 wildcard", 'services:\n  app:\n    ports:\n      - "[::]:3210:3210"\n'),
            ("lan ip", 'services:\n  app:\n    ports:\n      - "192.168.1.5:3210:3210"\n'),
            ("inline port", 'services:\n  app:\n    ports: ["3210:3210"]\n'),
            ("long port missing host_ip", "services:\n  app:\n    ports:\n      - target: 3210\n        published: 3210\n"),
            ("long port wildcard host_ip", "services:\n  app:\n    ports:\n      - target: 3210\n        host_ip: 0.0.0.0\n"),
            ("network_mode host", "services:\n  app:\n    network_mode: host\n"),
            ("relative volume bind", "services:\n  app:\n    volumes:\n      - ./data:/data\n"),
            ("docker sock bind", "services:\n  app:\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n"),
            ("home volume bind", "services:\n  app:\n    volumes:\n      - ~/.hermes:/var/lib/azaris\n"),
            ("long volume bind", "services:\n  app:\n    volumes:\n      - type: bind\n        source: ./data\n        target: /data\n"),
        ]
        for label, body in unsafe_cases:
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                repo = _make_fixture(tmp, with_license=True, commit=False)
                _write(repo, "compose.yaml", body)
                _git(repo, "add", "compose.yaml")
                code, out = _run_cli(repo)
                self.assertEqual(code, 1, out)
                self.assertIn("ERROR [compose-bind] compose.yaml:", out)

    def test_optional_gitleaks_handling_and_redaction(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)

            # Missing binary does not fail.
            missing_findings = preflight.run_optional_gitleaks(repo, release=False, gitleaks_bin="")
            self.assertEqual(len(missing_findings), 1)
            self.assertEqual(missing_findings[0].severity, "info")

            rel_missing = preflight.run_optional_gitleaks(repo, release=True, gitleaks_bin="")
            self.assertEqual(rel_missing[0].severity, "warn")

            # Fake gitleaks returning 0 -> no findings.
            ok_bin = Path(tmp) / "fake-gitleaks-ok"
            ok_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            ok_bin.chmod(ok_bin.stat().st_mode | stat.S_IEXEC)
            self.assertEqual(preflight.run_optional_gitleaks(repo, release=True, gitleaks_bin=str(ok_bin)), [])

            # Fake gitleaks returning 2 with JSON -> secret must not appear in formatted output.
            secret_val = "super-secret-value-never-print"
            payload = json.dumps([{"RuleID": "generic-api-key", "File": "README.md", "StartLine": 1, "Secret": secret_val}])
            bad_bin = Path(tmp) / "fake-gitleaks-bad"
            bad_bin.write_text(f"#!/bin/sh\nprintf '%s' '{payload}'\nexit 2\n", encoding="utf-8")
            bad_bin.chmod(bad_bin.stat().st_mode | stat.S_IEXEC)
            leak_findings = preflight.run_optional_gitleaks(repo, release=True, gitleaks_bin=str(bad_bin))
            self.assertTrue(any(f.severity == "error" and f.check == "gitleaks" for f in leak_findings))
            rendered = "\n".join(f.format() for f in leak_findings)
            self.assertIn("README.md:1:", rendered)
            self.assertIn("generic-api-key", rendered)
            self.assertNotIn(secret_val, rendered)

    def test_script_does_not_modify_repository_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = _make_fixture(tmp, with_license=True)
            before = _snapshot(repo)
            code, out = _run_cli(repo, "--release")
            after = _snapshot(repo)
            self.assertEqual(code, 0, out)
            self.assertEqual(before, after)

    def test_non_git_directory_fails_without_leaking_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            code, out = _run_cli(Path(tmp))
            self.assertEqual(code, 1, out)
            self.assertIn("ERROR [git]", out)
            self.assertNotIn(tmp, out)

    def test_owned_files_do_not_self_trigger(self) -> None:
        repo_root = SCRIPTS_DIR.parent
        allow, problems = preflight.load_allowlist(repo_root)
        self.assertEqual(problems, [])
        for rel in (
            "scripts/preflight.py",
            "scripts/test_preflight.py",
            preflight.ALLOW_FILE,
            "docs/streaming.md",
            "docs/release.md",
        ):
            text = (repo_root / rel).read_text(encoding="utf-8")
            findings = preflight.check_text_content(rel, text) + preflight.check_private_references(rel, text, allow)
            self.assertEqual(findings, [], f"unexpected findings in {rel}: {findings}")


if __name__ == "__main__":
    unittest.main()
