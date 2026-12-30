#!/usr/bin/env python3
"""Offline publication preflight checks for tracked/staged source."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
ALLOW_FILE = "scripts/preflight_allow.json"
WORDS_ENV = "AZARIS_PRIVATE_WORDS"

REQUIRED_DOCS = (
    "README.md",
    "SECURITY.md",
    "docs/streaming.md",
    "docs/release.md",
)

LICENSE_NAMES = frozenset({
    "license",
    "license.md",
    "license.txt",
    "copying",
    "copying.md",
    "copying.txt",
})

SAFE_ENV_NAMES = frozenset({
    ".env.example",
    ".env.sample",
    ".env.template",
})

PRIVATE_FILE_NAMES = frozenset({
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    "credentials.json",
    "auth.json",
    "secrets.json",
    "secrets.yaml",
    "secrets.yml",
    ".npmrc",
    ".pypirc",
    ".netrc",
})

PRIVATE_EXTENSIONS = frozenset({
    ".key",
    ".pem",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    ".kdbx",
    ".ovpn",
    ".ppk",
    ".p8",
    ".cer",
    ".mobileprovision",
    ".provisionprofile",
    ".sqlite",
    ".sqlite3",
    ".db",
    ".db-shm",
    ".db-wal",
    ".local",
})

PRIVATE_DIR_SEGMENTS = frozenset({
    ".hermes",
    ".local",
})

BUILD_DIR_SEGMENTS = frozenset({
    "node_modules",
    "dist",
    "build",
    "coverage",
    "__pycache__",
    ".next",
    ".vite",
    ".cache",
    ".parcel-cache",
    ".turbo",
    "bin",
    "dist-native",
    "dist-host",
    ".build",
    "deriveddata",
})

# Bundles and folders that Xcode and electron-builder write.
BUILD_DIR_SUFFIXES = (".app", ".dsym", ".xcarchive", ".framework", ".xcframework", ".iconset")

# The Mac app's reviewed inputs live here, not in build/, which stays blocked.
MAC_RESOURCES = "apps/desktop/mac/resources/"
MAC_RESOURCE_EXTENSIONS = frozenset({".plist", ".entitlements", ".png", ".svg", ".json", ".md"})

BUILD_FILE_NAMES = frozenset({
    ".DS_Store",
    "Thumbs.db",
})

BUILD_EXTENSIONS = frozenset({
    ".tsbuildinfo",
    ".pyc",
    ".pyo",
    ".log",
    ".map",
    ".exe",
    ".dll",
    ".so",
    ".dylib",
    ".a",
    ".o",
    ".out",
    ".node",
    ".dmg",
    ".pkg",
    ".asar",
    ".blockmap",
    ".appimage",
    ".car",
    ".wasm",
    ".syso",
    ".lib",
})

# Nothing here can look inside an archive. These packages were reviewed by hand, so only these exact
# files pass. docs/third-party-review.md says what each was compared with.
ARCHIVE_EXTENSIONS = (".zip", ".tgz", ".tar", ".gz", ".bz2", ".xz", ".zst", ".7z", ".jar", ".whl")
REVIEWED_ARCHIVES = {
    "apps/desktop/vendor/lazy-val-1.0.5-azaris.1.tgz": "83d0db038127bab33e64eb44e5fe1a37586cea4c0b7c3602344c495df97ac02d",
    "apps/web/vendor/xlsx-0.20.3.tgz": "8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8",
}

# These must be readable text. UTF-16 and binary plists would skip every rule below.
TEXT_EXTENSIONS = frozenset(
    ".c .cc .cjs .cpp .css .entitlements .go .h .html .js .json .jsx .m .md .mjs .mm .mod .mts .plist .py .sh "
    ".strings .sum .svg .swift .toml .ts .tsx .txt .xml .yaml .yml".split())

EXECUTABLE_MAGICS = (
    b"\x7fELF",
    b"\xfe\xed\xfa\xce",
    b"\xfe\xed\xfa\xcf",
    b"\xce\xfa\xed\xfe",
    b"\xcf\xfa\xed\xfe",
    b"\xca\xfe\xba\xbe",
    b"\xca\xfe\xba\xbf",
    b"!<arch>\n",
)

PLACEHOLDER_HOME_USERS = frozenset({
    "me",
    "example",
    "username",
    "yourname",
})

# Made-up accounts that tests may use as well.
TEST_HOME_USERS = frozenset({"x", "jsmith", "other"})
TEST_PATH_RE = re.compile(r"(^|/)(?:tests?|__tests__)/|[._]test\.[a-z]+$|(^|/)test_[^/]+\.py$")

# Patterns constructed without self-matching literals.
PEM_PRIVATE_KEY_RE = re.compile(r"-----BEGIN " + r"(?:[A-Z0-9]+ )*PRIVATE KEY-----")
TOKEN_PATTERNS = (
    (re.compile(r"\bck_[A-Za-z0-9_-]{20,}\b"), "Composio consumer key pattern"),
    (re.compile(r"\bApiKey_[A-Za-z0-9_-]{16,}\b"), "Inkbox key pattern"),
    (re.compile(r"\bsk-or-v1-[0-9a-fA-F]{40,}\b"), "OpenRouter API key pattern"),
    (re.compile(r"\bsk-proj-[A-Za-z0-9_-]{32,}\b"), "OpenAI API key pattern"),
    (re.compile(r"\bsk-ant-[A-Za-z0-9_-]{32,}\b"), "Anthropic API key pattern"),
    (re.compile(r"\bghp_[A-Za-z0-9]{36}\b"), "GitHub token pattern"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{82}\b"), "GitHub fine-grained token pattern"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "AWS access key pattern"),
)

MAC_USER_PATH_RE = re.compile(r"(?<![A-Za-z0-9._-])/Users/([A-Za-z0-9._-]+)")
LINUX_HOME_PATH_RE = re.compile(r"(?<![A-Za-z0-9._-])/home/([A-Za-z0-9._-]+)")
WIN_USER_PATH_RE = re.compile(r"(?<![A-Za-z0-9._-])[A-Za-z]:[/\\]{1,2}Users[/\\]{1,2}([A-Za-z0-9._-]+)")
WSL_USER_PATH_RE = re.compile(r"(?<![A-Za-z0-9._-])/mnt/[a-z]/Users/([A-Za-z0-9._-]+)")
HOST_SYSTEM_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9._-])(?:"
    + r"/private/var/"
    + r"folders/|"
    + r"/var/"
    + r"folders/|"
    + r"/Volumes/[A-Za-z0-9._-]+)"
)

# References that belong in the private repository. The same rule covers Apple
# team and notary key IDs, which are ten letters and digits.
APPLE_ID = r"(?=[A-Z]*[0-9])(?=[0-9]*[A-Z])[A-Z0-9]{10}"
APPLE_ID_RE = re.compile(r"(?<![A-Za-z0-9_])" + APPLE_ID + r"(?![A-Za-z0-9_])")
PLACEHOLDER_APPLE_IDS = frozenset({"ABCDE12345", "TEAMID1234", "A1B2C3D4E5", "ABCDEFGHI1", "SHA256SUMS"})
SIGNING_CONTEXT_RE = re.compile(
    r"team|subject\.OU|developer.?id|csc_name|codesign|notar|sign(?:er|ing)|publisher|api_?key|key_?id|key-id", re.IGNORECASE)
APP_PREFIX_RE = re.compile(r"(?<![A-Za-z0-9_])" + APPLE_ID + r"\.[a-z][\w-]*\.[a-z]")
NOTARY_KEY_RE = re.compile(r"AuthKey_[A-Z0-9]{10}|\.private" + r"_keys\b")
NOTARY_ISSUER_RE = re.compile(r"issuer.{0,40}?\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b", re.IGNORECASE)
DESIGN_DOC_RE = re.compile(r"\bdocs/" + r"design/|\bdocs/" + r"local-access\.md\b")
# A Go import or link into the private repository. Community's own path goes on after the name.
PRIVATE_REPO_RE = re.compile(r"\bazaris-ai/" + r"azaris(?![\w-])", re.IGNORECASE)
SENTRY_DSN_RE = re.compile(r"https?://[0-9a-f]{16,}(?::[0-9a-f]+)?@[\w.-]+/\d+|\bo\d{6,}\.ingest\.(?:[a-z]+\.)?sentry\.io\b", re.IGNORECASE)
FLY_HOST_RE = re.compile(
    r"(?<![\w.-])(?:[\w-]+\.)+(?:fly\.dev|flycast)(?![\w-])"
    + r"|(?<![\w.-])(?:[\w-]+\.)*(?:azaris[\w-]*|_api|_instances)\.internal(?![\w-])"
    + r"|(?<![\w.-])[\w-]+\.(?:vm|process|nearest\.of)\.[\w-]+\.internal(?![\w-])"
    + r"|(?<![\w.-])registry\.fly\.io/(?!(?:app|example)(?![\w-]))[\w-]+", re.IGNORECASE)
RELEASE_WORD = r"(?:[\w.-]*[-_.])?(?:release|publish|upload|deploy)[\w-]*"
RELEASE_SCRIPT_RE = re.compile(
    r"(?:^|/)" + RELEASE_WORD + r"[\w.-]*\.(?:sh|bash|zsh|command)$"
    r"|(?:^|/)scripts/(?:.*/)?" + RELEASE_WORD + r"(?:[\w.-]*\.(?:[cm]?[jt]s|py|rb))?$", re.IGNORECASE)
UPLOAD_RE = re.compile(
    r"\baws\b[^|;&]*?['\"\s,]s3(?:api)?['\"\s,]+(?:cp|sync|mv|put-object)\b|\brclone\s+(?:copy|copyto|sync|move)\b"
    r"|\bgsutil\b.*\s(?:cp|rsync)\s|\bs5cmd\b|\bgh\s+release\s+(?:create|upload)\b|\bwrangler\s+r2\s+object\s+put\b"
    r"|\bfly(?:ctl)?\s+(?:storage|deploy)\b|@aws-sdk/client" + r"-s3\b|\bbot" + r"o3\b|--aws" + r"-sigv4\b|--upload" + r"-file\b"
    r"|\bcurl\b.*\s-T\s|--publish[=\s]+(?:always|onTag)", re.IGNORECASE)

COMPOSE_NAME_RE = re.compile(r"^(?:docker-)?compose(?:\.[^/]+)?\.ya?ml$", re.IGNORECASE)
NAMED_VOLUME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*:")
LOOPBACK_PORT_PREFIXES = ("127.0.0.1:", "[::1]:", "localhost:")
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost"})


@dataclass(frozen=True)
class Finding:
    severity: str  # "error", "warn", "info"
    check: str
    message: str
    path: str | None = None
    line: int | None = None

    def format(self) -> str:
        loc = ""
        if self.path is not None:
            loc = f" {self.path}:{self.line}:" if self.line is not None else f" {self.path}:"
        return f"{self.severity.upper()} [{self.check}]{loc} {self.message}"


def _run_git(root: Path, args: list[str]) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        ["git", "-C", str(root), *args],
        capture_output=True,
        check=False,
    )


def list_tracked_and_staged(root: Path) -> tuple[list[str], set[str]] | None:
    check = _run_git(root, ["rev-parse", "--is-inside-work-tree"])
    if check.returncode != 0 or check.stdout.strip() != b"true":
        return None

    ls_proc = _run_git(root, ["ls-files", "-z"])
    if ls_proc.returncode != 0:
        return None
    files = sorted({p.decode("utf-8", "surrogateescape") for p in ls_proc.stdout.split(b"\x00") if p})

    # Files whose Git copy differs from HEAD or from the disk. A fix that is not
    # staged yet, or a deleted file, must not hide what Git still holds.
    staged: set[str] = set()
    for args in (["diff", "--cached", "--name-only", "--diff-filter=ACMRT", "-z"], ["diff", "--name-only", "-z"]):
        proc = _run_git(root, args)
        if proc.returncode == 0:
            staged |= {p.decode("utf-8", "surrogateescape") for p in proc.stdout.split(b"\x00") if p}
    return files, staged


def read_sources(root: Path, rel: str, is_staged: bool) -> list[bytes]:
    """Read working-tree and/or staged content without modifying anything."""
    blobs: list[bytes] = []
    disk_path = root / rel
    if disk_path.is_symlink():
        blobs.append(os.fsencode(os.readlink(disk_path)))  # Git publishes the target path.
    elif disk_path.is_file():
        try:
            blobs.append(disk_path.read_bytes())
        except OSError:
            pass
    if is_staged:
        proc = _run_git(root, ["show", f":{rel}"])
        if proc.returncode == 0 and proc.stdout not in blobs:
            blobs.append(proc.stdout)
    return blobs


def is_binary_blob(data: bytes) -> bool:
    return b"\x00" in data[:8192]


def is_compiled_binary(data: bytes) -> bool:
    if any(data.startswith(magic) for magic in EXECUTABLE_MAGICS):
        return True
    if data.startswith(b"MZ") and len(data) >= 64:
        pe_offset = int.from_bytes(data[60:64], "little")
        if 0 < pe_offset <= len(data) - 4 and data[pe_offset : pe_offset + 4] == b"PE\x00\x00":
            return True
    return False


def check_private_path(rel: str) -> list[Finding]:
    posix = PurePosixPath(rel)
    name = posix.name
    lower_name = name.lower()
    lower_parts = {part.lower() for part in posix.parts[:-1]}

    if lower_parts & PRIVATE_DIR_SEGMENTS:
        return [Finding("error", "private-file", "private runtime directory tracked or staged", rel)]

    if (lower_name == ".env" or lower_name.startswith(".env.")) and lower_name not in SAFE_ENV_NAMES:
        return [Finding("error", "private-file", "private environment file tracked or staged", rel)]

    if lower_name in PRIVATE_FILE_NAMES or ".secrets." in lower_name:
        return [Finding("error", "private-file", "private credential or key file tracked or staged", rel)]

    for ext in PRIVATE_EXTENSIONS:
        if lower_name.endswith(ext):
            return [Finding("error", "private-file", "private key, database, or local file tracked or staged", rel)]

    return []


def check_build_output(rel: str, blobs: list[bytes]) -> list[Finding]:
    posix = PurePosixPath(rel)
    name = posix.name
    lower_name = name.lower()
    dir_parts = {part.lower() for part in posix.parts[:-1]}

    # Mac file systems ignore case, so Build/ is build/.
    if dir_parts & BUILD_DIR_SEGMENTS or any(part.endswith(BUILD_DIR_SUFFIXES) for part in dir_parts):
        return [Finding("error", "build-output", "unreviewed build or dependency directory tracked or staged", rel)]

    if name in BUILD_FILE_NAMES:
        return [Finding("error", "build-output", "OS metadata file tracked or staged", rel)]

    if lower_name.endswith(".min.js") or lower_name.endswith(".min.css"):
        return [Finding("error", "build-output", "minified build artifact tracked or staged", rel)]

    for ext in BUILD_EXTENSIONS:
        if lower_name.endswith(ext):
            return [Finding("error", "build-output", "build or binary artifact tracked or staged", rel)]

    if lower_name.endswith(ARCHIVE_EXTENSIONS):
        if rel not in REVIEWED_ARCHIVES:
            return [Finding("error", "build-output", "archive tracked or staged. Its contents cannot be checked", rel)]
        if any(hashlib.sha256(blob).hexdigest() != REVIEWED_ARCHIVES[rel] for blob in blobs):
            return [Finding("error", "build-output", "archive differs from the reviewed copy. Review it and record its checksum", rel)]

    if any(is_compiled_binary(blob) for blob in blobs):
        return [Finding("error", "build-output", "compiled executable binary tracked or staged", rel)]

    if rel.startswith(MAC_RESOURCES) and posix.suffix.lower() not in MAC_RESOURCE_EXTENSIONS:
        return [Finding("error", "build-output", "file type not reviewed for Mac resources", rel)]

    return []


def _is_non_placeholder_user(user: str, is_test: bool) -> bool:
    return user.lower() not in PLACEHOLDER_HOME_USERS and not (is_test and user in TEST_HOME_USERS)


def check_text_content(rel: str, text: str) -> list[Finding]:
    findings: list[Finding] = []
    is_test = bool(TEST_PATH_RE.search(rel))
    for lineno, line in enumerate(text.splitlines(), start=1):
        if PEM_PRIVATE_KEY_RE.search(line):
            findings.append(Finding("error", "secret", "private key header detected", rel, lineno))

        for pattern, label in TOKEN_PATTERNS:
            if pattern.search(line):
                findings.append(Finding("error", "secret", f"{label} detected", rel, lineno))

        has_machine_path = False
        for regex in (MAC_USER_PATH_RE, LINUX_HOME_PATH_RE, WIN_USER_PATH_RE, WSL_USER_PATH_RE):
            if any(_is_non_placeholder_user(m.group(1), is_test) for m in regex.finditer(line)):
                has_machine_path = True
                break
        if not has_machine_path and HOST_SYSTEM_PATH_RE.search(line):
            has_machine_path = True

        if has_machine_path:
            findings.append(Finding("error", "machine-path", "machine-specific host path detected", rel, lineno))

    return findings


@dataclass
class Allowlist:
    """Reviewed exceptions. A host counts only in the files its entry names."""
    hosts: dict[str, set[str]]
    signing: set[str]
    uploads: set[str]
    used: set[tuple[str, str]]


def load_allowlist(root: Path) -> tuple[Allowlist, list[Finding]]:
    allow = Allowlist({}, set(), set(), set())
    path = root / ALLOW_FILE
    if not path.is_file():
        return allow, []

    def bad(message: str) -> tuple[Allowlist, list[Finding]]:
        return Allowlist({}, set(), set(), set()), [Finding("error", "allowlist", message, ALLOW_FILE)]

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        for section, fields in (("fly_hosts", {"host", "paths", "reason"}), ("signing_identity", {"paths", "reason"}),
                                ("upload_command", {"paths", "reason"})):
            for entry in data.pop(section, []):
                if set(entry) != fields or not entry["reason"].strip() or not entry["paths"]:
                    return bad(f"every {section} entry needs exactly {', '.join(sorted(fields))}")
                if any(re.search(r"[*?]|/$", rel) for rel in entry["paths"]):
                    return bad("name each file in full, without wildcards or folders")
                if section == "fly_hosts":
                    allow.hosts.setdefault(entry["host"].lower(), set()).update(entry["paths"])
                elif section == "signing_identity":
                    allow.signing.update(entry["paths"])
                else:
                    allow.uploads.update(entry["paths"])
    except (ValueError, AttributeError, TypeError, KeyError):
        return bad("allowlist is not valid")
    if data:
        return bad("unknown allowlist section")
    return allow, []


def check_private_references(rel: str, text: str, allow: Allowlist | None = None) -> list[Finding]:
    """Find signing identities, internal hosts and private documents. Never print the match."""
    allow = allow or Allowlist({}, set(), set(), set())
    findings: list[Finding] = []

    def add(message: str, line: int | None = None) -> None:
        findings.append(Finding("error", "private-reference", message, rel, line))

    if RELEASE_SCRIPT_RE.search(rel):
        add("release or upload script. Keep publishing tools in the private repository")
    if DESIGN_DOC_RE.search(rel):
        add("private design document")

    previous = ""
    for lineno, line in enumerate(text.splitlines(), start=1):
        # A plist or wrapped call names the field on one line and its value on the next.
        context = previous[-200:] + " " + line
        previous = line if line.strip() else previous
        signing = NOTARY_KEY_RE.search(line) or APP_PREFIX_RE.search(line) or any(
            m.end() > len(context) - len(line) for m in NOTARY_ISSUER_RE.finditer(context))
        if not signing and SIGNING_CONTEXT_RE.search(context):
            signing = any(m.group() not in PLACEHOLDER_APPLE_IDS for m in APPLE_ID_RE.finditer(line))
        if signing:
            if rel in allow.signing:
                allow.used.add(("", rel))
            else:
                add("signing or notary identity", lineno)
        for match in FLY_HOST_RE.finditer(line):
            host = match.group().lower()
            if rel in allow.hosts.get(host, ()):
                allow.used.add((host, rel))
            elif not (rel == ALLOW_FILE and host in allow.hosts):
                add("internal hostname", lineno)
        if DESIGN_DOC_RE.search(line):
            add("path to a private design document", lineno)
        if PRIVATE_REPO_RE.search(line):
            add("link to the private repository", lineno)
        if SENTRY_DSN_RE.search(line):
            add("Sentry DSN. Add it when the official app is built", lineno)
        if UPLOAD_RE.search(line):
            if rel in allow.uploads:
                allow.used.add(("upload", rel))
            else:
                add("release upload command", lineno)
    return findings


def check_unused_allowances(allow: Allowlist) -> list[Finding]:
    wanted = {(host, rel) for host, paths in allow.hosts.items() for rel in paths} | {("", rel) for rel in allow.signing}
    wanted |= {("upload", rel) for rel in allow.uploads}
    return [Finding("warn", "allowlist", "entry no longer needed. Remove it from " + ALLOW_FILE, rel)
            for _, rel in sorted(wanted - allow.used)]


def load_private_words(root: Path, path: Path | None, files: list[str]) -> tuple[list[tuple[int, re.Pattern[str]]], list[Finding]]:
    """Read names that must not appear, one per line. The list itself stays out of Git."""
    if path is None:
        return [], []
    try:
        lines = unicodedata.normalize("NFC", path.read_text(encoding="utf-8-sig")).splitlines()
        inside = path.resolve().relative_to(root.resolve()).as_posix() if path.resolve().is_relative_to(root.resolve()) else None
    except (OSError, UnicodeDecodeError):
        return [], [Finding("error", "private-word", "cannot read the private word list")]
    if inside is not None and (inside in files or _run_git(root, ["check-ignore", "-q", inside]).returncode != 0):
        return [], [Finding("error", "private-word", "keep the private word list outside the checkout or in an ignored file")]
    words = []
    for number, line in enumerate(lines, start=1):
        word = line.strip()
        if word and not word.startswith("#"):
            # "Two Words" is also two-words, two_words, twoWords and a name wrapped inside a comment.
            words.append((number, re.compile(r"[\W_]{0,24}".join(re.escape(part) for part in word.split()), re.IGNORECASE)))
    if not words:
        return [], [Finding("error", "private-word", "the private word list is empty")]
    return words, []


def _stands_alone(text: str, start: int, end: int) -> bool:
    """Whether text[start:end] is a word of its own, or one part of a camelCase name.

    Short words need real edges. Lockfile checksums hold every short mix of letters.
    """
    before, after = text[start - 1:start] if start else "", text[end:end + 1]
    parts = end - start >= 5
    left = not before.isalnum() or (parts and text[start].isupper() and (before.islower() or text[start + 1].islower()))
    right = not after.isalnum() or (parts and (after.isdigit() or (after.isupper() and text[end - 1].islower())))
    return left and right


def check_private_words(rel: str, text: str, words: list[tuple[int, re.Pattern[str]]]) -> list[Finding]:
    """Name the list entry, never the word."""
    findings: list[Finding] = []
    text, name = unicodedata.normalize("NFC", text), unicodedata.normalize("NFC", rel)
    for number, pattern in words:
        if any(_stands_alone(name, *m.span()) for m in pattern.finditer(name)):
            findings.append(Finding("error", "private-word", f"file name matches entry {number} of the private word list", rel))
        for match in pattern.finditer(text):
            if _stands_alone(text, *match.span()):
                findings.append(Finding("error", "private-word", f"matches entry {number} of the private word list",
                                        rel, text.count("\n", 0, match.start()) + 1))
    return findings


def _strip_yaml_comment(line: str) -> str:
    in_single = False
    in_double = False
    for idx, ch in enumerate(line):
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or line[idx - 1].isspace():
                return line[:idx]
    return line


def _unquote(value: str) -> str:
    val = value.strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
        return val[1:-1].strip()
    return val


def _parse_inline_list(value: str) -> list[str] | None:
    val = value.strip()
    if not (val.startswith("[") and val.endswith("]")):
        return None
    inner = val[1:-1].strip()
    if not inner:
        return []
    return [_unquote(part) for part in inner.split(",") if part.strip()]


def _is_safe_short_port(spec: str) -> bool:
    cleaned = _unquote(spec)
    return cleaned.startswith(LOOPBACK_PORT_PREFIXES)


def _is_unsafe_short_volume(spec: str) -> bool:
    cleaned = _unquote(spec)
    if ":" not in cleaned:
        return False  # Anonymous container volume
    if NAMED_VOLUME_RE.match(cleaned):
        return False  # Named volume (e.g. azaris-live-data:/var/lib/azaris)
    return True


def check_compose_binds(rel: str, text: str) -> list[Finding]:
    """Check Compose files for non-loopback ports, host networking, and host bind mounts."""
    if not COMPOSE_NAME_RE.match(PurePosixPath(rel).name):
        return []

    findings: list[Finding] = []
    top_section: str | None = None
    service_indent: int | None = None
    prop_name: str | None = None
    prop_indent: int | None = None

    # Track long-syntax list items under ports: or volumes:
    item_indent: int | None = None
    item_line: int | None = None
    item_map: dict[str, str] | None = None

    def flush_item() -> None:
        nonlocal item_indent, item_line, item_map
        if item_map is None or item_line is None:
            return
        if prop_name == "ports":
            host_ip = _unquote(item_map.get("host_ip", ""))
            if host_ip not in LOOPBACK_HOSTS:
                findings.append(
                    Finding("error", "compose-bind", "Compose port must bind to loopback (127.0.0.1, ::1, or localhost)", rel, item_line)
                )
        elif prop_name == "volumes":
            vol_type = _unquote(item_map.get("type", "")).lower()
            if vol_type == "bind":
                findings.append(
                    Finding("error", "compose-bind", "Compose host filesystem bind mount is not allowed", rel, item_line)
                )
        item_indent = None
        item_line = None
        item_map = None

    for lineno, raw_line in enumerate(text.splitlines(), start=1):
        stripped_comment = _strip_yaml_comment(raw_line).rstrip()
        if not stripped_comment.strip():
            continue
        indent = len(stripped_comment) - len(stripped_comment.lstrip(" "))
        content = stripped_comment.lstrip(" ")

        if indent == 0:
            flush_item()
            prop_name = None
            prop_indent = None
            service_indent = None
            key = content.split(":", 1)[0].strip() if ":" in content else ""
            top_section = key
            continue

        if top_section != "services":
            continue

        if service_indent is None:
            service_indent = indent
            continue

        if indent <= service_indent:
            flush_item()
            prop_name = None
            prop_indent = None
            continue

        if prop_indent is not None and indent <= prop_indent:
            flush_item()
            prop_name = None
            prop_indent = None

        if prop_name is None:
            if ":" not in content or content.startswith("-"):
                continue
            key, rest = content.split(":", 1)
            key = key.strip()
            val = rest.strip()
            if key == "network_mode":
                if _unquote(val).lower() == "host":
                    findings.append(Finding("error", "compose-bind", "Compose network_mode: host is not allowed", rel, lineno))
                continue
            if key in ("ports", "volumes"):
                inline = _parse_inline_list(val)
                if inline is not None:
                    for entry in inline:
                        if key == "ports" and not _is_safe_short_port(entry):
                            findings.append(
                                Finding("error", "compose-bind", "Compose port must bind to loopback (127.0.0.1, ::1, or localhost)", rel, lineno)
                            )
                        elif key == "volumes" and _is_unsafe_short_volume(entry):
                            findings.append(
                                Finding("error", "compose-bind", "Compose host filesystem bind mount is not allowed", rel, lineno)
                            )
                else:
                    prop_name = key
                    prop_indent = indent
            continue

        # Inside service ports: or volumes: block
        if content.startswith("- ") or content == "-":
            flush_item()
            after_dash = content[1:].strip()
            if prop_name == "ports":
                if ":" in after_dash and not after_dash.startswith(("'", '"')) and _looks_like_yaml_kv(after_dash):
                    k, v = after_dash.split(":", 1)
                    item_indent = indent
                    item_line = lineno
                    item_map = {k.strip(): v.strip()}
                elif after_dash and not _is_safe_short_port(after_dash):
                    findings.append(
                        Finding("error", "compose-bind", "Compose port must bind to loopback (127.0.0.1, ::1, or localhost)", rel, lineno)
                    )
            elif prop_name == "volumes":
                if ":" in after_dash and not after_dash.startswith(("'", '"')) and _looks_like_yaml_kv(after_dash):
                    k, v = after_dash.split(":", 1)
                    item_indent = indent
                    item_line = lineno
                    item_map = {k.strip(): v.strip()}
                elif after_dash and _is_unsafe_short_volume(after_dash):
                    findings.append(
                        Finding("error", "compose-bind", "Compose host filesystem bind mount is not allowed", rel, lineno)
                    )
        elif item_map is not None and item_indent is not None and indent > item_indent and ":" in content:
            k, v = content.split(":", 1)
            item_map[k.strip()] = v.strip()

    flush_item()
    return findings


def _looks_like_yaml_kv(text: str) -> bool:
    key, _, rest = text.partition(":")
    if not key or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_-]*", key.strip()):
        return False
    return rest == "" or rest.startswith(" ")


def check_docs_and_license(root: Path, tracked: set[str], release: bool) -> list[Finding]:
    findings: list[Finding] = []

    for doc in REQUIRED_DOCS:
        disk_path = root / doc
        if doc in tracked:
            blobs = read_sources(root, doc, is_staged=True)
            if not any(blob.strip() for blob in blobs):
                findings.append(Finding("error", "docs", "required documentation file is empty", doc))
        elif disk_path.is_file() and disk_path.read_bytes().strip():
            sev = "error" if release else "warn"
            findings.append(
                Finding(sev, "docs", "required documentation exists on disk but is untracked (stage before release)", doc)
            )
        else:
            findings.append(Finding("error", "docs", "required documentation file is missing", doc))

    tracked_licenses = [p for p in tracked if "/" not in p and p.lower() in LICENSE_NAMES]
    disk_licenses = [
        p.name
        for p in root.iterdir()
        if p.is_file() and p.name.lower() in LICENSE_NAMES and p.read_bytes().strip()
    ]

    if tracked_licenses:
        has_content = any(
            any(blob.strip() for blob in read_sources(root, lic, is_staged=True))
            for lic in tracked_licenses
        )
        if not has_content:
            sev = "error" if release else "warn"
            findings.append(Finding(sev, "license", "root license file is empty", tracked_licenses[0]))
    elif disk_licenses:
        sev = "error" if release else "warn"
        findings.append(
            Finding(sev, "license", "root license file exists on disk but is untracked (stage before release)", disk_licenses[0])
        )
    else:
        if release:
            findings.append(Finding("error", "license", "root LICENSE file is required for --release"))
        else:
            findings.append(Finding("warn", "license", "root LICENSE file not yet present (required for --release)"))

    return findings


def run_optional_gitleaks(root: Path, release: bool, gitleaks_bin: str | None = None) -> list[Finding]:
    exe = gitleaks_bin if gitleaks_bin is not None else shutil.which("gitleaks")
    if not exe:
        sev = "warn" if release else "info"
        msg = "gitleaks not installed; run gitleaks in CI or locally before publishing" if release else "gitleaks not installed; skipping optional scan"
        return [Finding(sev, "gitleaks", msg)]

    findings: list[Finding] = []
    has_head = _run_git(root, ["rev-parse", "--verify", "HEAD"]).returncode == 0
    scans: list[tuple[str, list[str]]] = [
        ("staged changes", [exe, "git", "--staged", "--redact", "--no-banner", "--exit-code", "2", "--report-format", "json", "--report-path", "-"]),
    ]
    if has_head:
        scans.append(
            ("git history", [exe, "git", "--redact", "--no-banner", "--exit-code", "2", "--report-format", "json", "--report-path", "-", "."])
        )

    for scope, cmd in scans:
        try:
            proc = subprocess.run(cmd, cwd=str(root), capture_output=True, check=False)
        except OSError:
            findings.append(Finding("warn", "gitleaks", "failed to execute installed gitleaks binary"))
            break

        if proc.returncode == 0:
            continue
        if proc.returncode == 2:
            parsed = _parse_gitleaks_json(proc.stdout)
            if parsed:
                findings.extend(parsed)
            else:
                findings.append(
                    Finding("error", "gitleaks", f"potential secret detected in {scope} (details suppressed; run gitleaks --redact locally)")
                )
        else:
            findings.append(Finding("warn", "gitleaks", f"gitleaks skipped for {scope} (unsupported version or config)"))
            break

    return findings


def _parse_gitleaks_json(raw: bytes) -> list[Finding]:
    try:
        data = json.loads(raw.decode("utf-8", "replace"))
    except (ValueError, UnicodeDecodeError):
        return []
    if not isinstance(data, list):
        return []

    findings: list[Finding] = []
    for entry in data:
        if not isinstance(entry, dict):
            continue
        rule = str(entry.get("RuleID") or "secret")
        rel_file = entry.get("File")
        line = entry.get("StartLine")
        path = str(rel_file) if isinstance(rel_file, str) and not os.path.isabs(rel_file) else None
        lineno = line if isinstance(line, int) and line > 0 else None
        findings.append(Finding("error", "gitleaks", f"rule {rule} triggered (secret redacted)", path, lineno))
    return findings


def run_preflight(
    root: Path,
    release: bool = False,
    use_gitleaks: bool = True,
    gitleaks_bin: str | None = None,
    private_words: Path | None = None,
) -> tuple[list[Finding], int]:
    listed = list_tracked_and_staged(root)
    if listed is None:
        return [Finding("error", "git", "target directory is not a git repository")], 0

    files, staged = listed
    tracked_set = set(files)
    allow, raw_findings = load_allowlist(root)
    if (root / ALLOW_FILE).is_file() and ALLOW_FILE not in tracked_set:
        raw_findings.append(Finding("error", "allowlist", "stage the allowlist so its exceptions are reviewed", ALLOW_FILE))
    words, word_findings = load_private_words(root, private_words, files)
    raw_findings.extend(word_findings)
    if release and private_words is None:
        raw_findings.append(Finding("warn", "private-word", f"no private word list. Pass --private-words or set {WORDS_ENV} before publishing"))

    for rel in files:
        private_hits = check_private_path(rel)
        raw_findings.extend(private_hits)
        if private_hits:
            # Avoid reading private files unnecessarily.
            continue

        blobs = read_sources(root, rel, is_staged=rel in staged)
        raw_findings.extend(check_build_output(rel, blobs))
        raw_findings.extend(check_private_references(rel, ""))
        raw_findings.extend(check_private_words(rel, "", words))

        for blob in blobs:
            if is_binary_blob(blob):
                if PurePosixPath(rel).suffix.lower() in TEXT_EXTENSIONS:
                    raw_findings.append(Finding("error", "unreadable", "text file cannot be read as UTF-8, so it was not checked", rel))
                continue
            text = blob.decode("utf-8", "replace")
            raw_findings.extend(check_text_content(rel, text))
            raw_findings.extend(check_compose_binds(rel, text))
            raw_findings.extend(check_private_references(rel, text, allow))
            raw_findings.extend(check_private_words(rel, text, words))

    raw_findings.extend(check_unused_allowances(allow))
    raw_findings.extend(check_docs_and_license(root, tracked_set, release=release))

    if use_gitleaks:
        raw_findings.extend(run_optional_gitleaks(root, release=release, gitleaks_bin=gitleaks_bin))

    # Deduplicate while preserving order.
    deduped = list(dict.fromkeys(raw_findings))
    return deduped, len(files)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline publication preflight checks for tracked/staged source.")
    parser.add_argument("--release", action="store_true", help="Enable strict release checks (blocks missing license and untracked docs).")
    parser.add_argument("--root", type=Path, default=ROOT, help="Repository root to check.")
    parser.add_argument("--no-gitleaks", action="store_true", help="Skip optional local gitleaks scan.")
    parser.add_argument("--private-words", type=Path, metavar="FILE", default=os.environ.get(WORDS_ENV) or None,
                        help="Untracked list of names that must not appear, one per line. "
                             f"Can also be set with {WORDS_ENV}.")
    args = parser.parse_args(argv)

    findings, checked = run_preflight(
        root=args.root.resolve(),
        release=args.release,
        use_gitleaks=not args.no_gitleaks,
        private_words=args.private_words,
    )

    for finding in findings:
        print(finding.format())

    errors = sum(1 for f in findings if f.severity == "error")
    warnings = sum(1 for f in findings if f.severity == "warn")
    mode = "release" if args.release else "dev"

    if errors:
        print(f"Preflight ({mode}) failed: {errors} error(s), {warnings} warning(s) across {checked} tracked/staged file(s).")
        return 1

    print(f"Preflight ({mode}) passed: {checked} tracked/staged file(s) checked, {warnings} warning(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
