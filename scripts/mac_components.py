"""Third-party parts of the Mac app: bundled npm code, Go modules, the Swift
helper, adapted source and pinned programs.

Used by third_party.py and desktop_notices.py. Reads this checkout only, except
for the --record and packaging steps, which also read the installed packages,
the Go module cache and the Lima archive on the build machine. Never uses the
network. Anything it cannot name becomes a problem, and --check fails.

Two reviewed records sit beside this file:
  mac_bundle.json          npm packages esbuild put in the Mac bundle
  bundled_components.json  licenses read from Go modules and the Lima archive
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import platform
import posixpath
import re
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

DESKTOP = "apps/desktop/"
MAC = DESKTOP + "mac/"
NATIVE = MAC + "native/"
LOCK = DESKTOP + "package-lock.json"
LOCAL = "services/local"
BUNDLE_RECORD = "scripts/mac_bundle.json"
COMPONENTS = "scripts/bundled_components.json"
# The Mac build writes its scripts to OUT and one esbuild metafile per build()
# call to META, with absWorkingDir set to apps/desktop. META stays out of the app.
OUT = DESKTOP + "dist/mac"
META = DESKTOP + "dist/mac-meta"

NODE_BUILTINS = frozenset(
    "assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain "
    "events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl "
    "stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib".split())
# The only subpaths that are Node's own. `buffer/` and `punycode/` are npm packages.
NODE_SUBPATHS = frozenset(
    "assert/strict dns/promises fs/promises inspector/promises path/posix path/win32 readline/promises "
    "stream/consumers stream/promises stream/web timers/promises util/types".split())
# Left out of the bundle and never shipped. ws loads both add-ons in try/catch.
EXTERNALS = frozenset({"electron", "electron/main", "electron/common", "electron/renderer", "bufferutil", "utf-8-validate"})
# Static files the build copies beside its scripts. Scripts must come from esbuild.
STATIC = frozenset({".html", ".css", ".png", ".svg", ".icns", ".json", ".map"})
FRAMEWORKS = frozenset({"AppKit", "ApplicationServices", "Carbon", "Contacts", "CoreGraphics", "Darwin", "EventKit",
                        "Foundation", "SQLite3"})
# Code rewritten from another project keeps that project's terms. The markers
# still find it when someone tidies away the comment that credits the source.
ADAPTED = {
    "openclaw/imsg": {
        "license": "MIT", "holder": "Peter Steinberger", "used": "reading and sending Messages",
        "text": DESKTOP + "notices/mac/imsg-LICENSE.txt", "phrase": "Permission is hereby granted, free of charge",
        "markers": re.compile(r"\b(?:decodeAttributedBody|pre_dispatch)\b"),
    },
}

GO_LICENSE_FILE = re.compile(r"^(licen[cs]e|copying|notice|patents)([.-].*)?$", re.I)
CREDIT = re.compile(r"\b(?:adapted|ported|derived|copied|borrowed|taken|based|forked|vendored)\s+(?:directly\s+)?"
                    r"(?:from|on)\s+(?:https?://)?(?:www\.)?(?:github\.com/)?([\w.-]+/[\w-]+(?:\.[\w-]+)*)", re.I)
COPYRIGHT = re.compile(r"copyright\s*(?:\(c\)|©|&copy;|(?=\d{4}))\s*(.*)|©\s*\d{4}\s*(.*)", re.I)
OWN = re.compile(r"^(?:#!.*\n)?# SPDX-License-Identifier: Apache-2\.0\n# Copyright \d{4} Azaris LLC\..*\n(?:#.*\n)*")
TOOLS = r"(esbuild-wasm|esbuild|rollup|rolldown|vite|webpack|parcel|@parcel/core|tsup|@vercel/ncc|ncc|browserify|swc)"
# As an import, or as a program run through npx, npm exec or node_modules/.bin.
BUNDLER = re.compile(r"""(?:\bfrom|\brequire\(|\bimport\(?)\s*['"]""" + TOOLS + r"""['"/]|(?:\.bin['"]?[/,]\s*['"]?|\bnpx\b[^;\n]*?[\s'"]|"""
                     r"""\bnpm['"\s,\[]+exec\b[^;\n]*?[\s'"])""" + TOOLS + r"""(?![\w-])|\b(bun) build\b""")
BUILD_ENTRY = MAC + "scripts/build.mjs"
# Words that mean a file came with someone else's terms, even without naming the project.
LICENSED = re.compile(r"SPDX-License-Identifier:|\blicen[cs]ed under\b|\((?:the )?(?:MIT|BSD|Apache|ISC|MPL|A?L?GPL)\b|"
                      r"\b(?:MIT|BSD|Apache|ISC|MPL|A?L?GPL)(?:[- ][\d.]+)? licen[cs]e\b", re.I)
PIN = {key: re.compile(r"\bLIMA_" + key + r"""\s*=\s*['"]([^'"]+)['"]""") for key in ("VERSION", "SHA256")}
LIMA_URL = "https://github.com/lima-vm/lima/releases/download/"
# Runs the Lima pinned above. Its disk image is reviewed with the other downloads (third_party.py).
VM = DESKTOP + "vm.cjs"
VM_IMAGE_URL = "https://github.com/abiosoft/colima-core/releases/download/"
TEXT = (".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".swift", ".go", ".h", ".m", ".mm", ".c", ".cc", ".cpp", ".py", ".sh", ".css", ".html")


def _read(root: Path, rel: str) -> str:
    path = root / rel
    return path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""


def _is_test(rel: str) -> bool:
    return bool(re.search(r"(^|/)(tests?|fixtures)/|[._]test\.\w+$", rel))


def _json(root: Path, rel: str) -> dict:
    return json.loads(_read(root, rel) or "{}")


# --- npm packages inside the esbuild bundle ------------------------------------

def bundlers(root: Path, files: list[str]) -> dict[str, str]:
    """Build files under apps/desktop that call a bundler, and which one."""
    found = {}
    for rel, text in build_scripts(root, files).items():
        if rel.startswith(DESKTOP) and (match := BUNDLER.search(text)):
            found[rel] = next(filter(None, match.groups()))
    for command in _json(root, DESKTOP + "package.json").get("scripts", {}).values():
        if match := re.search(r"\b(esbuild|rollup|rolldown|webpack|parcel|tsup|ncc|browserify|swc|bun build|vite build)\b", command):
            found[DESKTOP + "package.json"] = match[1]
    # A build we cannot recognise must not count as no build.
    if not found and BUILD_ENTRY in files:
        found[BUILD_ENTRY] = "an unknown bundler"
    return found


def read_metafiles(root: Path, files: list[str]) -> tuple[dict[str, str], list[str]]:
    """Name every input of the finished build. Returns shipped packages and problems."""
    problems: list[str] = []
    shipped: dict[str, str] = {}
    metas = sorted((root / META).glob("*.json")) if (root / META).is_dir() else []
    if not metas:
        return {}, [f"No esbuild metafiles in {META}. Build the Mac app first."]
    locked = _json(root, LOCK).get("packages", {})
    sources = set(files)
    outputs: dict[str, dict] = {}

    def package_of(path: str) -> str | None:
        """Lockfile key for an npm input, or None for our own tracked source."""
        path = path.removeprefix("(disabled):")
        if re.match(r"<(define:.*|runtime)>$", path):
            return None
        if re.match(r"[A-Za-z][\w-]*:", path) or path.startswith(("/", "<")):
            problems.append(f"Unknown bundled input {path}")
            return None
        rel = posixpath.normpath(DESKTOP + path)
        if match := re.match(r"(.*\bnode_modules/(?:@[^/]+/)?[^/]+)/", rel):
            key = match[1].removeprefix(DESKTOP)
            if not match[1].startswith(DESKTOP + "node_modules/") or "version" not in locked.get(key, {}):
                problems.append(f"Bundled input {rel} is not in {LOCK}")
                return None
            return key
        if rel not in sources:
            problems.append(f"Bundled input {rel} is not tracked source")
        elif re.search(r"(^|/)(vendor|third[_-]?party|external)/", rel):
            problems.append(f"Bundled input {rel} is vendored code without a reviewed license")
        return None

    for meta in metas:
        data = json.loads(meta.read_text(encoding="utf-8"))
        packages = {path: package_of(path) for path in data["inputs"]}
        for out, info in data["outputs"].items():
            outputs[posixpath.normpath(DESKTOP + out)] = info
            for item in info.get("imports", []):
                name = item["path"]
                if not item.get("external") or name.startswith("node:") or name in NODE_BUILTINS | NODE_SUBPATHS:
                    continue
                # require.resolve() of a relative path only looks a file up. Nothing is loaded into the app.
                if name in EXTERNALS or (item.get("kind") == "require-resolve" and name.startswith(".")):
                    continue
                problems.append(f"{posixpath.normpath(DESKTOP + out)} loads {name}, which is not in the bundle")
            for path, part in info.get("inputs", {}).items():
                if path not in packages:
                    problems.append(f"Unknown bundled input {path}")
                elif packages[path] and part["bytesInOutput"]:
                    shipped[packages[path]] = locked[packages[path]]["version"]

    built = [p for p in sorted((root / OUT).rglob("*")) if p.is_file() or p.is_symlink()] if (root / OUT).is_dir() else []
    if not built:
        problems.append(f"No Mac build in {OUT}")
    ours = {_sha256(root / f) for f in files if f.startswith(DESKTOP) and Path(f).suffix in STATIC and (root / f).is_file()} if built else set()
    for path in built:
        rel = path.relative_to(root).as_posix()
        if path.is_symlink() or path.suffix not in STATIC | {".js", ".mjs", ".cjs"}:
            problems.append(f"Unknown file in the Mac build: {rel}")
        elif rel not in outputs and path.suffix in STATIC:
            if _sha256(path) not in ours:
                problems.append(f"{rel} is in the Mac build but is not a copy of a tracked file")
        elif path.suffix not in STATIC:
            if rel not in outputs:
                problems.append(f"{rel} is in the Mac build but in no esbuild metafile")
            elif outputs[rel]["bytes"] != path.stat().st_size:
                problems.append(f"{rel} does not match its esbuild metafile. Build the Mac app again.")
    return dict(sorted(shipped.items())), list(dict.fromkeys(problems))


def record_bundle(root: Path, files: list[str]) -> list[str]:
    packages, problems = read_metafiles(root, files)
    if not problems:
        (root / BUNDLE_RECORD).write_text(json.dumps({"lock": LOCK, "packages": packages}, indent=2) + "\n", encoding="utf-8")
    return problems


def check_bundle(root: Path, files: list[str]) -> list[str]:
    """Compare a finished build with the reviewed record."""
    packages, problems = read_metafiles(root, files)
    reviewed = _json(root, BUNDLE_RECORD).get("packages", {})
    if not problems and packages != reviewed:
        changed = sorted(k for k in packages.keys() | reviewed.keys() if packages.get(k) != reviewed.get(k))
        problems.append(f"The Mac bundle's npm packages changed ({', '.join(changed)}). Run python3 scripts/third_party.py "
                        "--record-bundle, then --write, and review the diff.")
    return problems


def bundled_packages(root: Path, files: list[str], desktop: list[dict]) -> tuple[list[dict], list[str]]:
    found = bundlers(root, files)
    problems = [f"{rel} uses {tool}. Only esbuild metafiles can be inventoried."
                for rel, tool in sorted(found.items()) if tool != "esbuild"]
    if not (root / BUNDLE_RECORD).is_file():
        if found:
            problems.append(f"{', '.join(sorted(found))} bundles npm code but {BUNDLE_RECORD} is missing. Build the Mac app, "
                            "then run python3 scripts/third_party.py --record-bundle.")
        return [], problems
    by_path = {p["path"]: p for p in desktop}
    packages = []
    for path, version in _json(root, BUNDLE_RECORD)["packages"].items():
        package = by_path.get(path)
        if not package or package["version"] != version:
            problems.append(f"{BUNDLE_RECORD} lists {path} {version}, which {LOCK} does not have. Record the bundle again.")
        else:
            packages.append(package)
    return sorted(packages, key=lambda p: (p["name"], p["version"])), problems


# --- Go modules ----------------------------------------------------------------

def parse_go_mod(text: str) -> dict:
    module, requires, replaces, block = None, [], [], None
    for raw in text.splitlines():
        words = raw.partition("//")[0].split()
        if not words:
            continue
        if words == [")"]:
            block = None
            continue
        if block is None:
            if len(words) == 2 and words[1] == "(":
                block = words[0]
                continue
            verb, words = words[0], words[1:]
        else:
            verb = block
        if verb == "module":
            module = words[0].strip('"')
        elif verb == "require":
            requires.append({"name": words[0].strip('"'), "version": words[1]})
        elif verb == "replace":
            replaces.append(words[0].strip('"'))
    version = re.search(r"^go\s+(\d+)\.(\d+)", text, re.M)
    return {"module": module, "requires": requires, "replaces": replaces,
            "complete": bool(version) and (int(version[1]), int(version[2])) >= (1, 17)}


def go_services(root: Path, files: list[str]) -> tuple[list[dict], list[str]]:
    record = _json(root, COMPONENTS).get("go_modules", {})
    services, problems = [], []
    for rel in files:
        if posixpath.basename(rel) == "go.work" or (posixpath.basename(rel) == "go.mod" and not rel.startswith("services/")):
            problems.append(f"{rel} is not inventoried. Keep each Go program in its own module under services/.")
        elif rel.startswith("services/") and rel.endswith(".go") and not _is_test(rel):
            # Apple's own libraries, such as bsm, come with macOS.
            for flags in re.findall(r"^\s*(?://\s*)?#cgo\s+(.*)$", _read(root, rel), re.M):
                for library in re.findall(r"(?<!\S)-l(?!bsm(?!\S))\S+|pkg-config|\S+\.(?:a|dylib|so|o)(?!\S)", flags):
                    problems.append(f"{rel} links {library}, which has no reviewed entry")
    for rel in sorted(f for f in files if re.fullmatch(r"services/(?:.+/)?go\.mod", f)):
        folder = posixpath.dirname(rel)
        info = parse_go_mod(_read(root, rel))
        modules = []
        for need in info["requires"]:
            key = need["name"] + "@" + need["version"]
            seen = record.get(key)
            if not seen:
                problems.append(f"Unreviewed Go module {key} in {rel}. Run python3 scripts/third_party.py --record-go.")
            modules.append({**need, "license": seen["license"] if seen else "UNREVIEWED"})
        if modules and not info["complete"]:
            problems.append(f"{rel} needs go 1.17 or later. Older files leave out indirect modules.")
        for name in info["replaces"]:
            problems.append(f"{rel} replaces {name}. Review the replacement source and pin it by version instead.")
        if modules and folder + "/go.sum" not in files:
            problems.append(f"{folder}/go.sum is missing, so its Go modules are not pinned")
        if any(f.startswith(folder + "/vendor/") for f in files):
            problems.append(f"{folder}/vendor holds copied Go modules. Use go.mod and go.sum instead.")
        services.append({"path": folder, "module": info["module"], "modules": modules})
    return services, problems


# Matched against the text of a license file, never guessed from a name.
LICENSES = (
    ("Apache-2.0", r"Apache License,? Version 2\.0"),
    ("MPL-2.0", r"Mozilla Public License,? version 2\.0"),
    ("MIT", r"Permission is hereby granted, free of charge, to any person obtaining a copy of this software"),
    ("Unicode-DFS-2016", r"obtaining a copy of the Unicode data files"),
    ("ISC", r"Permission to use, copy, modify, and(?:/or)? distribute this software for any purpose with or without fee"),
    ("BSD-3-Clause", r"Redistribution and use in source and binary forms.{0,900}?(?:Neither the names? of|names? of .{0,80} may not be used)"),
    ("BSD-2-Clause", r"Redistribution and use in source and binary forms(?!.{0,900}?(?:Neither the names? of|names? of .{0,80} may not be used))"),
    ("Unlicense", r"This is free and unencumbered software released into the public domain"),
    ("CC0-1.0", r"CC0 1\.0 Universal"),
)


def identify_license(text: str) -> str | None:
    flat = re.sub(r"[\s*#>]+", " ", text)
    # These need a decision, not a label. MPL-2.0 itself names the GNU licenses.
    if re.search(r"Commons Clause|All advertising materials mentioning", flat, re.I) or (
            re.search(r"GNU (?:LESSER |AFFERO |LIBRARY )?GENERAL PUBLIC LICENSE", flat, re.I) and "Mozilla Public License" not in flat):
        return None
    found = [name for name, pattern in LICENSES if re.search(pattern, flat, re.I)]
    return " AND ".join(found) or None


def module_cache() -> Path:
    return Path(os.environ.get("GOMODCACHE") or
                subprocess.check_output(["go", "env", "GOMODCACHE"], text=True).strip())


def _escape(module: str) -> str:
    return re.sub(r"[A-Z]", lambda m: "!" + m[0].lower(), module)


def module_license(cache: Path, key: str) -> dict | None:
    """Read one module's license files from the Go module cache."""
    folder = cache / _escape(key)
    texts = {p.name: p.read_text(encoding="utf-8", errors="replace").strip()
             for p in sorted(folder.iterdir()) if p.is_file() and GO_LICENSE_FILE.match(p.name)} if folder.is_dir() else {}
    texts = {name: text for name, text in texts.items() if text}
    terms = "\n".join(t for name, t in texts.items() if not re.match(r"(notice|patents)", name, re.I))
    license_id = identify_license(terms)
    if not license_id:
        return None
    digest = hashlib.sha256("\0".join(name + "\0" + text for name, text in texts.items()).encode()).hexdigest()
    return {"license": license_id, "sha256": digest, "texts": texts}


def _record(found: dict | None) -> dict | None:
    return {"license": found["license"], "sha256": found["sha256"]} if found else None


def _write_components(root: Path, record: dict) -> None:
    (root / COMPONENTS).write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def record_go(root: Path, files: list[str], cache: Path | None = None) -> list[str]:
    cache = cache or module_cache()
    record, problems = _json(root, COMPONENTS), []
    needed = {m["name"] + "@" + m["version"] for service in go_services(root, files)[0] for m in service["modules"]}
    for key in sorted(needed):
        if found := _record(module_license(cache, key)):
            record.setdefault("go_modules", {})[key] = found
        else:
            problems.append(f"No recognised license for {key} in the Go module cache. Run go mod download, then read its license.")
    _write_components(root, record)
    return problems


# --- Lima ------------------------------------------------------------------------

LIMA_PROGRAMS = ("bin/limactl", "share/lima/lima-guestagent.Linux-aarch64.gz")
LIMA_LICENSE = "share/doc/lima/LICENSE"


def lima_archive(name: str) -> Path:
    return Path(os.environ.get("AZARIS_LIMA_ARCHIVE") or Path.home() / "Library/Caches/azaris-desktop-build" / name)


def _member(archive: Path, name: str) -> bytes | None:
    with tarfile.open(archive) as tar:
        for item in tar:
            if posixpath.normpath(item.name) == name and item.isfile():
                return tar.extractfile(item).read()
    return None


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def go_build_modules(data: bytes) -> list[str]:
    """Modules compiled into a Go program, from its own build record."""
    with tempfile.TemporaryDirectory() as tmp:
        program = Path(tmp) / "program"
        program.write_bytes(data)
        out = subprocess.check_output(["go", "version", "-m", str(program)], text=True)
    modules: list[str] = []
    for line in out.splitlines():
        words = line.strip().split("\t")
        if words[0] == "dep":
            modules.append(words[1] + "@" + words[2])
        elif words[0] == "=>":
            modules[-1] = words[1] + "@" + words[2]
    return modules


def record_lima(root: Path, archive: Path, version: str, cache: Path | None = None) -> list[str]:
    """Record a Lima release from its archive. Modules missing from the cache stay unchecked."""
    cache = cache or module_cache()
    text = (_member(archive, LIMA_LICENSE) or b"").decode()
    if not identify_license(text):
        return [f"No recognised license at {LIMA_LICENSE} in the Lima archive"]
    keys: set[str] = set()
    for name in LIMA_PROGRAMS:
        data = _member(archive, name)
        if data is None:
            return [f"{name} is missing from the Lima archive"]
        keys.update(go_build_modules(gzip.decompress(data) if name.endswith(".gz") else data))
    record = _json(root, COMPONENTS)
    record["lima"] = {
        "version": version, "archive": archive.name, "sha256": _sha256(archive),
        "license": identify_license(text), "license_sha256": hashlib.sha256(text.encode()).hexdigest(),
        "go_modules": {key: _record(module_license(cache, key)) for key in sorted(keys)},
    }
    _write_components(root, record)
    return []


def build_scripts(root: Path, files: list[str]) -> dict[str, str]:
    """Build scripts without their comment lines, plus the commands in package.json."""
    found = {f: "\n".join(line for line in _read(root, f).splitlines() if not re.match(r"\s*(//|#(?!!)|\*|/\*)", line))
             for f in files if f.startswith((DESKTOP, "services/")) and not _is_test(f)
             and (f.endswith((".js", ".mjs", ".cjs", ".ts", ".mts", ".sh", ".py")) or posixpath.basename(f) == "Makefile")}
    if DESKTOP + "package.json" in files:
        found[DESKTOP + "package.json"] = "\n".join(_json(root, DESKTOP + "package.json").get("scripts", {}).values())
    return found


def pinned_programs(root: Path, files: list[str]) -> tuple[dict | None, list[str]]:
    record = _json(root, COMPONENTS).get("lima")
    lima, problems = None, []
    for rel, text in build_scripts(root, files).items():
        for url in re.findall(r"""https?://[^\s"'`)]+""", text):
            download = re.search(r"/releases/download/|\.(?:tar\.\w+|t[gx]z|zip|gz|xz|dmg|pkg|img|qcow2|framework|dylib)(?:[?#]|$)", url)
            if url.startswith(LIMA_URL) or (rel == VM and url.startswith(VM_IMAGE_URL)) or "://www.apple.com/DTDs/" in url:
                continue
            if download or rel.startswith(MAC + "scripts/"):
                problems.append(f"{rel} fetches {url}, which has no reviewed entry")
        if rel == VM or "lima-vm/lima" not in text and "LIMA_" not in text:
            continue
        pins = {key: set(pattern.findall(text)) for key, pattern in PIN.items()}
        pin = {key: " and ".join(sorted(values)) or None for key, values in pins.items()}
        if not record or (pin["VERSION"], pin["SHA256"]) != (record["version"], record["sha256"]):
            problems.append(f"{rel} pins Lima {pin['VERSION'] or 'without a version'}, SHA-256 {pin['SHA256'] or 'missing'}, "
                            f"which {COMPONENTS} has not reviewed. Run python3 scripts/third_party.py --record-lima ARCHIVE VERSION.")
        else:
            lima = {**record, "source": rel}
    return lima, problems


# --- Swift helper and adapted source ---------------------------------------------

def swift_helper(root: Path, files: list[str]) -> tuple[dict | None, list[str]]:
    native = [f for f in files if f.startswith(NATIVE)]
    problems = [f"{f} is outside {NATIVE}, so it is not inventoried or checked" for f in files
                if f.startswith((DESKTOP, "services/")) and f.endswith((".swift", ".m", ".mm")) and not f.startswith(NATIVE)]
    if not native:
        return None, problems
    sources, frameworks = [], set()
    for rel in native:
        if rel.endswith(".swift") and posixpath.basename(rel) != "Package.swift":
            sources.append(rel)
            # `import struct Foundation.Date`, `@_spi(Y) import X` and `private import X` name a module too.
            for name in re.findall(r"(?:^|;)\s*(?:(?:@\w+(?:\([^)\n]*\))?|public|package|internal|fileprivate|private)\s+)*import\s+(?:(?:struct|class|enum|protocol|func|var|let|typealias)\s+)?(\w+)",
                                   _read(root, rel), re.M):
                frameworks.add(name)
                if name not in FRAMEWORKS:
                    problems.append(f"{rel} imports {name}, which is not a reviewed Apple framework")
        elif not rel.endswith((".plist", ".entitlements", ".md")):
            problems.append(f"Unknown native input {rel}")
    return {"sources": sources, "frameworks": sorted(frameworks)}, problems


def adapted_code(root: Path, files: list[str]) -> tuple[list[dict], list[str]]:
    found: dict[str, set[str]] = {}
    problems = []
    for rel in files:
        if (not rel.startswith((DESKTOP, "services/")) or not rel.endswith(TEXT) or _is_test(rel)
                or rel.startswith((DESKTOP + "vendor/", DESKTOP + "notices/"))):
            continue
        text = _read(root, rel)
        flat = re.sub(r"\n\s*(?://+|\*|#)?[ \t]*", " ", text)
        credited = {slug.lower() for slug in CREDIT.findall(flat)}
        for slug in sorted(credited - ADAPTED.keys()):
            if not any(slug in f.lower() for f in files):
                problems.append(f"{rel} credits {slug}, which has no entry in ADAPTED in scripts/mac_components.py")
        for slug, info in ADAPTED.items():
            if slug in credited or slug in flat:
                found.setdefault(slug, set()).add(rel)
            elif info["markers"].search(text):
                found.setdefault(slug, set()).add(rel)
                problems.append(f"{rel} contains code adapted from {slug} without crediting it")
        # A file of ours under Apache 2.0 alone says so at its top.
        if LICENSED.search(OWN.sub("", text)) and not credited and not any(rel in users for users in found.values()):
            problems.append(f"{rel} mentions license terms without naming the project. Write \"Adapted from owner/name\" and add it to ADAPTED.")
        holders = [m[1] or m[2] or "" for m in COPYRIGHT.finditer(text)]
        known = [info["holder"] for slug, info in ADAPTED.items() if rel in found.get(slug, ())]
        for holder in holders:
            if not any(name in holder for name in ["Azaris", *known]):
                problems.append(f"{rel} carries another copyright notice. Add it to ADAPTED in scripts/mac_components.py.")
    out = []
    for slug, users in sorted(found.items()):
        info = ADAPTED[slug]
        text = _read(root, info["text"])
        if info["text"] not in files or info["phrase"] not in re.sub(r"\s+", " ", text) or info["holder"] not in text:
            problems.append(f"Code adapted from {slug} needs its {info['license']} license text, copied from the project, in {info['text']}")
        out.append({"name": slug, "files": sorted(users), **{k: info[k] for k in ("license", "holder", "used", "text")}})
    return out, problems


# --- Together ----------------------------------------------------------------------

def inventory(root: Path, files: list[str], desktop: list[dict]) -> dict:
    result: dict = {"problems": []}
    for key, (value, problems) in {
        "npm": bundled_packages(root, files, desktop), "go_services": go_services(root, files),
        "swift": swift_helper(root, files), "adapted": adapted_code(root, files), "lima": pinned_programs(root, files),
    }.items():
        result[key] = value
        result["problems"] += problems
    result["bundles"] = sorted(bundlers(root, files))
    return result


def gaps(mac: dict) -> list[str]:
    out = [f"Bundled npm package `{p['name']}@{p['version']}` declares no license in `{p['lock']}`."
           for p in mac["npm"] if p["license"] == "UNDECLARED"]
    if lima := mac["lima"]:
        unchecked = [key for key, seen in lima["go_modules"].items() if not seen]
        if unchecked:
            out.append(f"{len(unchecked)} Go modules inside Lima {lima['version']} have no license on record. Put them in the Go "
                       "module cache and run `python3 scripts/third_party.py --record-lima ARCHIVE VERSION`. An official Mac build "
                       "stops until then.")
    return out


def _source(module: dict) -> str:
    # MPL-2.0 asks us to say where the source is.
    return (f"  - Source for {module['name']} {module['version']}, unchanged: "
            f"https://proxy.golang.org/{_escape(module['name'])}/@v/{module['version']}.zip")


def render(mac: dict, grouped) -> list[str]:
    """The Mac-only part of THIRD_PARTY_NOTICES.md. Empty until Mac code arrives."""
    lines = []
    if mac["npm"]:
        lines += [f"- **npm packages bundled by esbuild** (`{BUNDLE_RECORD}`, taken from the build's metafiles):",
                  *("  " + g for g in grouped({(p["name"], p["version"], p["license"]): p for p in mac["npm"]}.values()))]
    if swift := mac["swift"]:
        lines.append(f"- **Swift helper** (`{NATIVE.rstrip('/')}`): {len(swift['sources'])} source files covered by the Community "
                     f"license, except adapted code below. Uses only Apple frameworks: {', '.join(swift['frameworks'])}.")
    for a in mac["adapted"]:
        lines.append(f"- **Adapted from [{a['name']}](https://github.com/{a['name']})** ({a['license']}, {a['holder']}), for {a['used']}: "
                     f"{', '.join('`' + f + '`' for f in a['files'])}. License text in `{a['text']}` ships with the app.")
    for service in mac["go_services"]:
        if service["path"] == LOCAL:
            continue
        lines += [f"- **Go program** (`{service['path']}`) and its modules:" if service["modules"]
                  else f"- **Go program** (`{service['path']}`): no module dependencies.",
                  *("  " + g for g in grouped(service["modules"]))]
        for m in service["modules"]:
            if "MPL-2.0" in m["license"]:
                lines.append(_source(m))
    if lima := mac["lima"]:
        modules = [{"name": k.rpartition("@")[0], "version": k.rpartition("@")[2],
                    "license": seen["license"] if seen else "License not on record"} for k, seen in lima["go_modules"].items()]
        lines += [f"- **Lima {lima['version']}** ({lima['license']}), pinned in `{lima['source']}` by SHA-256 `{lima['sha256']}`. "
                  "The app ships `limactl`, the Linux guest agent and the VM templates. Go modules compiled into them:",
                  *("  " + g for g in grouped(modules))]
        lines += [_source(m) for m in modules if "MPL-2.0" in m["license"]]
        lines.append("- **Downloaded during hosting setup, not in the app**: the Ubuntu VM image and the agent images.")
    return ["### Mac app only", "", *lines, ""] if lines else []


def build_machine() -> tuple[str, str]:
    """This machine's system and chip. Python running under Rosetta calls Apple silicon x86_64."""
    system, machine = sys.platform, platform.machine()
    if system == "darwin" and machine != "arm64":
        chip = subprocess.run(["/usr/sbin/sysctl", "-n", "hw.optional.arm64"], capture_output=True, text=True)
        machine = "arm64" if chip.stdout.strip() == "1" else machine
    return system, machine


def program_texts(root: Path, mac: dict, hosting: bool, cache: Path | None = None) -> tuple[dict[str, str], list[str]]:
    """License texts for bundled Go programs. Returns files to write and what is missing.

    Every installer carries services/local. Only hosting builds carry the rest.
    """
    out, missing = {}, []
    wanted: dict[str, dict | None] = {}
    record = _json(root, COMPONENTS)
    for service in (s for s in mac["go_services"] if hosting or s["path"] == LOCAL):
        wanted.update({k: record.get("go_modules", {}).get(k) for k in (m["name"] + "@" + m["version"] for m in service["modules"])})
    if hosting and (lima := mac["lima"]):
        wanted.update(lima["go_modules"])
        archive = lima_archive(lima["archive"])
        text = b""
        if not archive.is_file() or _sha256(archive) != lima["sha256"]:
            missing.append(f"Lima {lima['version']} archive with the pinned SHA-256 (set AZARIS_LIMA_ARCHIVE)")
        else:
            text = _member(archive, LIMA_LICENSE) or b""
            if hashlib.sha256(text).hexdigest() != lima["license_sha256"]:
                missing.append(f"reviewed license text in the Lima {lima['version']} archive")
        if text:
            out["Lima-LICENSE.txt"] = text.decode()
    parts = []
    if wanted:
        cache = cache or module_cache()
    for key, seen in sorted(wanted.items()):
        found = module_license(cache, key)
        if not seen or not found or found["sha256"] != seen["sha256"]:
            missing.append(f"Go module {key}")
        for name, text in (found or {"texts": {}})["texts"].items():
            parts.append(f"{'=' * 72}\n{key} ({found['license']}): {name}\n{'=' * 72}\n{text}\n")
    if parts:
        out["Go-module-licenses.txt"] = "\n".join(parts)
    return out, missing
