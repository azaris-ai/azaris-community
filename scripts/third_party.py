#!/usr/bin/env python3
"""Offline third-party inventory for Azaris Community.

Reads lockfiles, go.mod, Dockerfiles, Compose files, build scripts and tracked
assets. Never uses the network. Licenses come only from evidence in this
checkout (lockfile metadata, license files, SPDX headers, repo docs). Anything
else is reported as unrecorded, for maintainer review.

  python3 scripts/third_party.py --write        regenerate THIRD_PARTY_NOTICES.md
  python3 scripts/third_party.py --check        fail if stale or unreviewed
  python3 scripts/third_party.py --json         full inventory, dev tools included
  python3 scripts/third_party.py --texts FILE   collect license texts of shipped
                                                npm packages from installed
                                                node_modules (after npm ci)

Mac app inputs (see scripts/mac_components.py). Each reads the build machine:
  python3 scripts/third_party.py --record-bundle          npm packages in the Mac build
  python3 scripts/third_party.py --check-bundle           fail if that build differs
  python3 scripts/third_party.py --record-go              licenses in the Go module cache
  python3 scripts/third_party.py --record-lima ARCHIVE VERSION
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

if __package__:
    from . import mac_components, provider_notices
else:
    import mac_components
    import provider_notices

ROOT = Path(__file__).resolve().parents[1]
NOTICES = "THIRD_PARTY_NOTICES.md"
WEB_LOCK = "apps/web/package-lock.json"
DESKTOP_LOCK = "apps/desktop/package-lock.json"
# Build and test tools only. The extension bundles nothing but its own code.
EXTENSION_LOCK = "apps/chrome-extension/package-lock.json"
CLAUDE_LOCK = "integrations/claude/package-lock.json"  # installed by Dockerfile.live
DESKTOP_PACKAGE = "apps/desktop/package.json"
GO_MOD = "services/local/go.mod"
DOCKERFILES = ("Dockerfile", "Dockerfile.live", "Dockerfile.memory")
COMPOSE = ("compose.yaml", "compose.live.yaml", "compose.local.yaml", "compose.local-mac.yaml")
SCRIPTS = ("scripts/local-memory.sh",)
DESKTOP_VM = "apps/desktop/vm.cjs"
PROVIDER_LOGOS = "apps/web/src/providers"
MODEL_MARKS = "apps/web/public/model-vendors"
VOICE_MODELS = "services/local/voice_models.go"
PINNED_MODELS = (VOICE_MODELS, "Dockerfile.memory")
MEMORY_PACKAGES = "services/memory/requirements.txt"
SHEETJS = "apps/web/vendor/xlsx-0.20.3.tgz"
TOOLKIT_INDEX = "apps/web/src/composio-toolkits.txt"
APP_TOOLS = "services/local/apps_composio_tools.txt"
SKIP_DIRS = {".git", "node_modules", "dist", "__pycache__", ".local", "coverage"}
LICENSE_FILE = re.compile(r"^(licen[cs]e|copying|notice)([.-].*)?$", re.I)

# Reviewed descriptions of what each downloaded component is for. A component
# found in the build files but missing here is flagged until someone adds it.
# "license" is set only when this checkout itself records the license.
ROLES: dict[str, dict[str, str]] = {
    "python": {"role": "Base image for the separate Honcho builds"},
    "ghcr.io/astral-sh/uv": {"role": "Honcho dependency installer"},
    "node": {"role": "Web build stage only; not in the final images"},
    "golang": {"role": "Go build stage only; its standard library is compiled into the server binary"},
    "rust": {"role": "Build stage for the Buzz CLI only"},
    "ghcr.io/azaris-ai/hermes": {"role": "Published by Azaris LLC. Base of the Live images: Hermes agent runtime v1.1.1 and its Python environment, with Azaris' changes"},
    "abiosoft/colima-core": {"role": "The desktop app's Linux VM on a Mac without Docker: Ubuntu 24.04 with Docker Engine, Compose and Buildx"},
    "nousresearch/hermes-agent": {"role": "Base of the Local image: Hermes agent runtime and its Python environment"},
    "pgvector/pgvector": {"role": "Database of the memory service, in Live and Local"},
    "ollama/ollama": {"role": "Local workspace model server"},
    "alpine/socat": {"role": "Local workspace loopback and Ollama forwarders"},
    "NousResearch/hermes-official-plugins": {"role": "Claude subscription provider plugin copied into the Live image"},
    "block/buzz": {"role": "Source of the Buzz CLI compiled into the Live image"},
    "plastic-labs/honcho": {"role": "Memory service: as published in Live, patched with integrations/honcho/* in Local"},
    "openai/codex": {"role": "Codex app-server in the Live image: reads what is left of a ChatGPT plan"},
    "@anthropic-ai/claude-code": {"role": "Claude CLI installed into the Live image"},
    "llama3.2:3b": {"role": "Local chat model pulled by Ollama"},
    "nomic-embed-text": {"role": "Local embedding model pulled by Ollama"},
    "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8": {"role": "Speech to text: NVIDIA Parakeet TDT 0.6B v3, converted to int8 ONNX. Live downloads it when someone turns voice on"},
    "csukuangfj/kokoro-multi-lang-v1_0": {"role": "Text to speech: Kokoro 82M with eSpeak NG pronunciation data. Live downloads it when someone turns voice on"},
    "onnx-community/gte-multilingual-base": {"role": "Searches the long-term memory in Live, inside the memory image"},
    "numpy": {"role": "Runs the memory's search model, inside the memory image"},
    "onnxruntime": {"role": "Runs the memory's search model, inside the memory image"},
    "tokenizers": {"role": "Runs the memory's search model, inside the memory image"},
    "tiktoken": {"role": "Tokenizer encodings cached into the Honcho images"},
    "logos.composio.dev": {"role": "Live mode loads logos for toolkits without a bundled logo"},
}

# Link evidence for the component. A base image contains other packages
# under their own terms, regardless of the license of the named project.
EVIDENCE = {
    "node": "[Node and bundled notices](https://github.com/nodejs/node/blob/v22.x/LICENSE)",
    "golang": "[Go BSD](https://github.com/golang/go/blob/go1.26.10/LICENSE)",
    "rust": "[Rust licenses](https://github.com/rust-lang/rust/blob/master/COPYRIGHT)",
    "python": "[Python licenses](https://docs.python.org/3.13/license.html)",
    "ghcr.io/astral-sh/uv": "[uv licenses](https://github.com/astral-sh/uv/tree/0.9.24)",
    "pgvector/pgvector": "[PostgreSQL license](https://github.com/pgvector/pgvector/blob/master/LICENSE)",
    "ollama/ollama": "[MIT](https://github.com/ollama/ollama/blob/v0.13.5/LICENSE)",
    "abiosoft/colima-core": "[Build scripts MIT](https://github.com/abiosoft/colima-core/blob/main/LICENSE); [Ubuntu packages under their own licenses](https://ubuntu.com/legal/intellectual-property-policy); [Docker Engine Apache 2.0](https://github.com/moby/moby/blob/master/LICENSE)",
    "alpine/socat": "[GPL-2.0 with an OpenSSL exception](http://www.dest-unreach.org/socat/doc/README)",
    "ghcr.io/azaris-ai/hermes": "[MIT](https://github.com/NousResearch/hermes-agent/blob/v1.1.1/LICENSE), with a notice on Google sign-in for forks. [Sources of the GPL and LGPL parts](docs/hermes-image.md)",
    "nousresearch/hermes-agent": "[MIT](https://github.com/NousResearch/hermes-agent/blob/v0.23.5/LICENSE)",
    "NousResearch/hermes-official-plugins": "[MIT](https://github.com/NousResearch/hermes-official-plugins/blob/4ddf7c2c7ed6d4664e7c17b24f17c20e94225116/claude-subscription-directsdk/LICENSE)",
    "block/buzz": "[Apache 2.0](https://github.com/block/buzz/blob/81fab771919b78fa860319968e050f4c89a688c8/LICENSE)",
    "plastic-labs/honcho": "[AGPLv3](https://github.com/plastic-labs/honcho/blob/bd6163d9e323d41b45742aa56d9bc206e7177611/LICENSE)",
    "openai/codex": "[Apache 2.0](https://github.com/openai/codex/blob/rust-v0.180.0/LICENSE), with its [notice](https://github.com/openai/codex/blob/rust-v0.180.0/NOTICE)",
    "@anthropic-ai/claude-code": "Proprietary, [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance). Each user installs it. Not for a prebuilt image",
    "llama3.2:3b": "[Llama 3.2 Community License and use policy](https://ollama.com/library/llama3.2:3b)",
    "nomic-embed-text": "[Apache 2.0](https://ollama.com/library/nomic-embed-text:latest)",
    "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8": "[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), credit [NVIDIA](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)",
    "csukuangfj/kokoro-multi-lang-v1_0": "[Kokoro Apache 2.0](https://huggingface.co/hexgrad/Kokoro-82M); [eSpeak NG data GPL-3.0](https://github.com/espeak-ng/espeak-ng/blob/master/COPYING)",
    "onnx-community/gte-multilingual-base": "[Apache 2.0](https://huggingface.co/Alibaba-NLP/gte-multilingual-base)",
    "numpy": "[BSD 3-Clause and bundled terms](https://github.com/numpy/numpy/blob/main/LICENSE.txt)",
    "onnxruntime": "[MIT](https://github.com/microsoft/onnxruntime/blob/main/LICENSE)",
    "tokenizers": "[Apache 2.0](https://github.com/huggingface/tokenizers/blob/main/LICENSE)",
    "tiktoken": "[Library MIT](https://github.com/openai/tiktoken/blob/main/LICENSE), check data separately",
    "logos.composio.dev": "Third-party marks, permission not established",
}

# Review items that cannot be derived from files. Each is shown while its file
# exists and, if a marker is given, until that file contains the marker (the
# fix). Keep them specific; delete one once a maintainer resolves it.
REVIEW: list[tuple[str, str | None, str]] = [
    ("integrations/honcho/selection.patch", None,
     "`integrations/honcho/selection.patch` modifies Honcho source, and `local_selection.py` beside it imports "
     "Honcho internals. Both ship with separate AGPL terms in `integrations/honcho/LICENSE`. Review source "
     "availability obligations before distributing or hosting a modified Honcho service."),
    ("apps/desktop/prepare.mjs", "desktop_notices.py",
     "The desktop build adds neither this file nor the Electron, Chromium and Go license texts to the installer."),
    ("apps/desktop/packaging.cjs", None,
     "Check the [NSIS installer and plugin terms](https://nsis.sourceforge.io/License) against the final Windows build."),
    ("Dockerfile.live", None,
     "Check individual OS packages (Live adds `tesseract-ocr`, `nftables` and others), Buzz Cargo dependencies, tokenizer data and model terms before redistributing "
     "any runtime image or weights. The linked project licenses cover the named components only."),
    ("services/local/voice_models.go", None,
     "Voice downloads eSpeak NG pronunciation data (GPL-3.0) at run time, and the Hermes image's `sherpa_onnx` package "
     "links the eSpeak NG library. `docs/hermes-image.md` lists the sources. Keep the NVIDIA "
     "Parakeet credit (CC BY 4.0) that Agent settings shows under Voice."),
    ("integrations/channel_chat.py", None,
     "Python integrations import `cryptography`, `discord`, `mcp`, `slack_sdk` and `pydantic` from the Hermes "
     "image; this repo does not ship them."),
]
ROOT_LICENSES = {"license", "license.md", "license.txt", "copying"}

STAGE_FROM = re.compile(r"^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?", re.I | re.M)
ARG_DEFAULT = re.compile(r"^ARG\s+(\w+)=(\S+)", re.M)
ARCHIVE = re.compile(r"https://codeload\.github\.com/([\w.-]+)/([\w.-]+)/tar\.gz/(\$\{?\w+\}?|[0-9a-f]{40})")
RELEASE = re.compile(r"https://github\.com/([\w.-]+/[\w.-]+)/releases/download/([\w.-]+)/")
PINNED_MODEL = re.compile(r"https://huggingface\.co/([\w.-]+/[\w.-]+)/resolve/([0-9a-f]{40})")
SHA256 = re.compile(r"(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])")
COMPOSE_IMAGE = re.compile(r"^\s*(?:image|[A-Z_]+_IMAGE):\s*(?:&\w+\s+)?([^\s*&#][^\s#]*)", re.M)


def read(root: Path, rel: str) -> str:
    p = root / rel
    return p.read_text(encoding="utf-8") if p.is_file() else ""


def tracked(root: Path) -> list[str]:
    try:
        out = subprocess.run(["git", "ls-files", "-z"], cwd=root, capture_output=True, check=True)
        files = [f for f in out.stdout.decode().split("\0") if f]
        if files:
            return files
    except (OSError, subprocess.CalledProcessError):
        pass
    found = []
    for base, dirs, names in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        found += [(Path(base) / n).relative_to(root).as_posix() for n in names]
    return sorted(found)


def split_image(ref: str) -> tuple[str, str]:
    ref = ref.partition("@")[0]
    name, _, tag = ref.rpartition(":") if ":" in ref.split("/")[-1] else (ref, "", "")
    return name, tag


# --- npm ---------------------------------------------------------------------

def npm_packages(root: Path, lock: str) -> list[dict]:
    text = read(root, lock)
    if not text:
        return []
    pkgs = []
    for path, meta in json.loads(text).get("packages", {}).items():
        if not path or meta.get("link") or not path.startswith("node_modules/") and "/node_modules/" not in path:
            continue
        name = meta.get("name") or path.rsplit("node_modules/", 1)[1]
        lic = meta.get("license")
        if isinstance(lic, dict):
            lic = lic.get("type")
        pkgs.append({"name": name, "version": meta.get("version", "?"), "license": lic or "UNDECLARED",
                     "dev": bool(meta.get("dev")), "path": path, "lock": lock})
    return sorted(pkgs, key=lambda p: (p["name"], p["version"]))


def web_runtime(pkgs: list[dict]) -> list[dict]:
    # Type packages are erased by the compiler and never reach the bundle.
    return [p for p in pkgs if not p["dev"] and not p["name"].startswith("@types/")]


# --- Go ----------------------------------------------------------------------

def go_info(root: Path) -> dict:
    text = read(root, GO_MOD)
    reqs = re.findall(r"^\s*(?:require\s+)?([\w.-]+\.[\w./-]+)\s+(v\S+)", text, re.M)
    minimum = re.search(r"^go\s+(\S+)", text, re.M)
    toolchains = set()
    for f in DOCKERFILES:
        toolchains |= {m for m in re.findall(r"golang:([\w.-]+)", read(root, f))}
    return {"modules": [{"name": n, "version": v} for n, v in reqs if n != "module"],
            "minimum": minimum[1] if minimum else None, "docker_toolchains": sorted(toolchains)}


# --- Downloaded components ---------------------------------------------------

def _add(found: dict, key: str, kind: str, ref: str, pin: str, source: str) -> None:
    entry = found.setdefault(key, {"name": key, "kind": kind, "refs": set(), "pins": set(), "sources": set()})
    entry["refs"].add(ref)
    if pin:
        entry["pins"].add(pin)
    entry["sources"].add(source)


def add_image(found, ref, source):
    name, _ = split_image(ref)
    pin = ref.partition("@")[2]
    _add(found, name, "container image", ref.partition("@")[0],
         pin if re.fullmatch(r"sha256:[a-f0-9]{64}", pin) else "unpinned digest", source)


def downloads(root: Path) -> list[dict]:
    found: dict[str, dict] = {}
    for f in DOCKERFILES:
        text = read(root, f)
        args = dict(ARG_DEFAULT.findall(text))
        stages = set()
        for ref, stage in STAGE_FROM.findall(text):
            ref = re.sub(r"\$\{?(\w+)\}?", lambda m: args.get(m[1], m[0]), ref)
            if ref != "scratch" and ref not in stages and "$" not in ref:
                add_image(found, ref, f)
            if stage:
                stages.add(stage)
    packages = json.loads(read(root, CLAUDE_LOCK) or "{}").get("packages", {})
    for name in packages.get("", {}).get("dependencies", {}):
        version = packages["node_modules/" + name]["version"]
        _add(found, name, "npm package", name + "@" + version, "version " + version, CLAUDE_LOCK)
    for f in COMPOSE:
        for ref in COMPOSE_IMAGE.findall(read(root, f)):
            if ref.startswith("azaris-") or ref.endswith(":local"):
                continue
            add_image(found, ref, f)
        for line in re.findall(r"for model in ([^;]+);", read(root, f)):
            for model in line.split():
                _add(found, model, "model weights", model, "Ollama tag", f)
    for f in DOCKERFILES + SCRIPTS:
        text = read(root, f)
        shell_vars = dict(re.findall(r"^[ \t]*(\w+)=(\S+)$", text, re.M))
        for variable in ("python_base", "uv_base"):
            if variable in shell_vars:
                add_image(found, shell_vars[variable], f)
        for m in ARCHIVE.finditer(text):
            rev = m[3]
            if rev.startswith("$"):
                rev = shell_vars.get(rev.strip("${}"), rev)
            # A Dockerfile ADD has its digest before the address, on the same line.
            line = text[text.rfind("\n", 0, m.start()) + 1: m.start()]
            window = line if "--checksum=" in line else text[max(0, m.start() - 200): m.end() + 600]
            digest = SHA256.search(window.replace(rev, ""))
            pin = "commit " + rev[:12] + (", sha256 " + digest[0][:12] + "…" if digest else ", no checksum")
            _add(found, m[1] + "/" + m[2], "source archive", m[1] + "/" + m[2] + "@" + rev[:12], pin, f)
        for repo, tag in RELEASE.findall(text):
            _add(found, repo, "release program", repo + "@" + tag, "release " + tag + (", sha256 per processor" if "sha256sum -c" in text else ", no checksum"), f)
        for model, digest in re.findall(r'\$1=="([\w.:-]+)" && \$2=="([0-9a-f]{12})"', text):
            _add(found, model.removesuffix(":latest"), "model weights", model, "Mac mode checks ID " + digest, f)
        for enc in re.findall(r"get_encoding\(e\) for e in \(([^)]*)\)", text):
            _add(found, "tiktoken", "tokenizer data", ", ".join(re.findall(r"'(\w+)'", enc)), "", f)
    vm = read(root, DESKTOP_VM)
    for repo, tag in RELEASE.findall(vm):
        digest = re.search(r"imageSHA256 = '([0-9a-f]{64})'", vm)
        _add(found, repo, "VM disk image", repo + "@" + tag, "release " + tag + (", sha256 " + digest[1][:12] + "…" if digest else ", no checksum"), DESKTOP_VM)
    for f in PINNED_MODELS:
        for repo, rev in PINNED_MODEL.findall(read(root, f)):
            _add(found, repo, "model weights", repo + "@" + rev[:12], "commit " + rev[:12] + ", sha256 per file", f)
    for name, version in re.findall(r"^([\w.-]+)==([\w.]+)", read(root, MEMORY_PACKAGES), re.M):
        _add(found, name, "Python package", name + "==" + version, "sha256 per file", MEMORY_PACKAGES)
    for f in tracked(root):
        if f.startswith(("apps/web/src/", "apps/web/shared/")) and f.endswith((".ts", ".tsx")) and ".test." not in f:
            if "https://logos.composio.dev/" in read(root, f):
                _add(found, "logos.composio.dev", "runtime fetch", "https://logos.composio.dev/api/<slug>", "", f)
    out = []
    for key, e in sorted(found.items(), key=lambda kv: (kv[1]["kind"], kv[0].lower())):
        role = ROLES.get(key, {})
        out.append({"name": key, "kind": e["kind"], "refs": sorted(e["refs"]), "pins": sorted(e["pins"]),
                    "sources": sorted(e["sources"]), "role": role.get("role"),
                    "license": EVIDENCE.get(key, "not recorded in this checkout")})
    return out


# --- Assets and in-tree third-party code ---------------------------------------

def assets(root: Path, files: list[str]) -> dict:
    logos = sorted(f for f in files if f.startswith(PROVIDER_LOGOS + "/") and f.endswith(".svg"))
    marks = sorted(f for f in files if f.startswith(MODEL_MARKS + "/") and f.endswith(".svg"))
    mark_note = read(root, MODEL_MARKS + "/LICENSE.txt").splitlines()
    generic_models = bool(mark_note and mark_note[0].startswith("First-party generic model marks"))
    if generic_models:
        # Compare every file with the generator. A changed notice by itself
        # must never cause a vendor logo to be classified as original work.
        if __package__:
            from .source_candidate import generic_model_icon
        else:
            from source_candidate import generic_model_icon
        if not marks or any((root / f).read_bytes() != generic_model_icon(Path(f).name) for f in marks):
            raise ValueError("Generic model icons differ from the reviewed source generator")
    fonts = [f for f in files if f.lower().endswith((".woff", ".woff2", ".ttf", ".otf"))]
    font_notices = [f for f in files if re.search(r"(^|/)[\w-]*font[\w-]*licen[cs]e|(^|/)(inter|orbitron|jetbrains-mono)-licen[cs]e", f, re.I)]
    titles = {}
    for f in font_notices:
        m = re.search(r"licensed under the ([^.\n]+?),?\s*Version (\d+(?:\.\d+)*)", read(root, f))
        titles[f] = f"{m[1]} {m[2]}" if m else None
    spdx = {}
    for f in files:
        if f.endswith((".py", ".go", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".sh", ".patch")):
            m = re.search(r"SPDX-License-Identifier:\s*([^\s*]+)", read(root, f)[:2000])
            if m:
                spdx[f] = m[1]
    toolkits = [l for l in read(root, TOOLKIT_INDEX).splitlines() if l.strip()]
    app_tools = [l.split("\t")[2].split() for l in read(root, APP_TOOLS).splitlines() if l.count("\t") == 2]

    def digest(rel):
        return hashlib.sha256(read(root, rel).encode()).hexdigest()

    catalog_verified = (digest(TOOLKIT_INDEX) == "e7b248dafcc29bc00b6c2819358ad9705cd92f5572181f1f476c53cb3a0578af" and
                        digest(APP_TOOLS) == "3933f1ef8bce09fd7bc5291bae30bacfb215441f7627c523453f10d5cb9b4618" and
                        digest("apps/web/public/composio-LICENSE.txt") == "558da505ef85e06792d746b50b03845a7af36ac75eb2eb94d388cda598c6e9f9")
    evidence = provider_notices.summary(root) if (root / provider_notices.MANIFEST_PATH).is_file() else None
    return {"thinking_sound": "apps/web/public/hermes-LICENSE.txt" in files,
            "provider_evidence": evidence, "toolkit_verified": catalog_verified, "provider_logos": logos, "model_marks": marks,
            "generic_models": generic_models, "model_marks_note": mark_note[0] if mark_note else None,
            "fonts": fonts, "font_notices": font_notices, "font_notice_titles": titles, "spdx": spdx, "toolkit_ids": len(toolkits),
            "tool_apps": len(app_tools), "tool_names": sum(map(len, app_tools))}


# --- Inventory and gaps ------------------------------------------------------

def inventory(root: Path = ROOT) -> dict:
    files = tracked(root)
    web = npm_packages(root, WEB_LOCK)
    desktop = npm_packages(root, DESKTOP_LOCK)
    extension = npm_packages(root, EXTENSION_LOCK)
    desktop_pkg = json.loads(read(root, DESKTOP_PACKAGE) or "{}")
    electron = next((p for p in desktop if p["path"] == "node_modules/electron"), None)
    mac = mac_components.inventory(root, files, desktop)
    bundled = {p["path"] for p in mac["npm"]}
    inv = {
        "desktop_version": desktop_pkg.get("version"),
        "electron": electron,
        "desktop_runtime": [p for p in desktop if not p["dev"]],
        "web_runtime": web_runtime(web),
        "sheetjs": hashlib.sha256((root / SHEETJS).read_bytes()).hexdigest() if (root / SHEETJS).is_file() else None,
        "web_types_only": [p for p in web if not p["dev"] and p["name"].startswith("@types/")],
        "dev": [p for p in web + desktop + extension if p["dev"] and p is not electron
                and not (p["lock"] == DESKTOP_LOCK and p["path"] in bundled)],
        "extension_runtime": [p for p in extension if not p["dev"]],
        "mac": mac,
        "go": go_info(root),
        "downloads": downloads(root),
        "assets": assets(root, files),
    }
    inv["notices_bundled"] = "desktop_notices.py" in read(root, "apps/desktop/prepare.mjs")
    inv["root_license"] = next((f for f in files if "/" not in f and f.lower() in ROOT_LICENSES), None)
    inv["gaps"] = gaps(inv) + [text for path, marker, text in REVIEW
                               if (root / path).is_file() and not (marker and marker in read(root, path))]
    return inv


def gaps(inv: dict) -> list[str]:
    out = []
    a = inv["assets"]
    if not inv.get("root_license"):
        out.append("No root license exists yet, so this file cannot state the terms of Azaris Community's own code.")
    for f, lic in sorted(a["spdx"].items()):
        out.append(f"`{f}` declares `SPDX-License-Identifier: {lic}`. "
                   "Preserve the separately licensed source and its notices.")
    for p in inv["desktop_runtime"] + inv["web_runtime"]:
        if p["license"] == "UNDECLARED":
            out.append(f"Shipped npm package `{p['name']}@{p['version']}` declares no license in `{p['lock']}`.")
    for d in inv["downloads"]:
        if not d["role"]:
            out.append(f"Downloaded component `{d['name']}` ({', '.join(d['sources'])}) has no reviewed entry in "
                       "`ROLES` in `scripts/third_party.py`.")
    for p in inv["extension_runtime"]:
        out.append(f"The Chrome extension depends on `{p['name']}@{p['version']}` at run time, but ships no notices.")
    out += mac_components.gaps(inv["mac"])
    if evidence := a["provider_evidence"]:
        if missing := evidence["unlicensed_third_party_count"]:
            out.append(f"{missing} integration icons lack recorded redistribution terms. Use the source candidate "
                       "with generic replacements or secure rights before publication.")
        if evidence["third_party_brand_count"]:
            out.append(f"Review trademark use for the {evidence['third_party_brand_count']} provider brand marks. "
                       "Matching an upstream SVG does not establish brand permission.")
    elif a["provider_logos"]:
        out.append(f"{len(a['provider_logos'])} integration logos have no attribution manifest.")
    if a["model_marks"] and not a["model_marks_note"]:
        out.append(f"Model marks in `{MODEL_MARKS}/` have no license note.")
    elif a["model_marks"] and not a["generic_models"]:
        out.append(f"`{MODEL_MARKS}/LICENSE.txt` records LobeHub's MIT notice for the icon files. The marks depict "
                   "other companies' brands; nothing records permission to use them as trademarks.")
    if a["font_notices"] and not a["fonts"]:
        out.append(f"`{a['font_notices'][0]}` ships a font license, but no font file is in the repo. CSS asks for "
                   "Inter and falls back to installed fonts. Bundle the font or drop the notice.")
    for f in a["fonts"]:
        if not a["font_notices"]:
            out.append(f"Font `{f}` has no license file beside it.")
    if not inv["go"]["modules"] and not inv["go"]["docker_toolchains"]:
        out.append("No Go toolchain pin found in the Dockerfiles.")
    if a["toolkit_ids"] and not a["toolkit_verified"]:
        out.append(f"Verify {a['toolkit_ids']} toolkit identifiers and their Composio license against the reviewed source.")
    return out


# --- Rendering ---------------------------------------------------------------

def grouped(pkgs: list[dict]) -> list[str]:
    by_license: dict[str, list[str]] = defaultdict(list)
    for p in pkgs:
        by_license[p["license"]].append(f"{p['name']} {p['version']}")
    return [f"- **{lic}** ({len(names)}): " + ", ".join(names)
            for lic, names in sorted(by_license.items(), key=lambda kv: (-len(kv[1]), kv[0]))]


def counts(pkgs: list[dict]) -> str:
    c: dict[str, int] = defaultdict(int)
    for p in pkgs:
        c[p["license"]] += 1
    return ", ".join(f"{lic} {n}" for lic, n in sorted(c.items(), key=lambda kv: (-kv[1], kv[0])))


def render(inv: dict) -> str:
    a, go, e = inv["assets"], inv["go"], inv["electron"]
    L = [
        "# Third-party notices",
        "",
        "Generated by `python3 scripts/third_party.py --write` from this checkout's lockfiles, build files and "
        "assets. Do not edit by hand: change the sources or the reviewed data in the script. `--check` fails when "
        "this file is stale or a new download has no review entry.",
        "",
        "Licenses below are what each package or file declares. They are not a legal review. Package metadata gives "
        "identifiers only; collect full license and copyright texts for a release with "
        "`python3 scripts/third_party.py --texts <file>` after `npm ci` in `apps/web` and `apps/desktop`.",
        "",
        f"## 1. Shipped in Azaris Community Desktop {inv['desktop_version']} and the web build",
        "",
        "### Desktop runtime",
        "",
    ]
    if e:
        L.append(f"- **Electron {e['version']}** ({e['license']}), the application runtime, including Chromium and "
                 "Node.js. Listed as a devDependency because electron-builder repackages it.")
    L += [f"- **Production npm packages in `app.asar`** (`{DESKTOP_LOCK}`):", *("  " + g for g in grouped(inv["desktop_runtime"]))]
    local = [m for s in inv["mac"]["go_services"] if s["path"] == mac_components.LOCAL for m in s["modules"]]
    mods = ", ".join(f"{m['name']} {m['version']} ({m['license']})" for m in local) or "none; standard library only"
    L += [
        f"- **Go server binary** (`services/local`): module dependencies: {mods}. go.mod minimum {go['minimum']}; "
        f"Docker builds use golang {', '.join(go['docker_toolchains']) or 'unpinned'}.",
        *(["- **Notices**: `scripts/desktop_notices.py` bundles this file, the Electron, Chromium and Go license "
            "texts and the installed npm license texts (`--texts`) into the installer."]
          if inv["notices_bundled"] else []),
        "- **macOS frameworks**: Squirrel.Mac, Mantle and ReactiveObjC notices from the [Electron source pins](https://github.com/electron/electron/blob/v44.13.3/DEPS) ship under `notices/mac/`. Desktop Replay uses Go 1.26.10.",
        "- **Updater**: `apps/desktop/vendor/lazy-val` is an Azaris implementation covered by the Community license.",
        "- **Runtime folder**: tracked source and build files Docker needs for Local and Live, including "
        "`apps/web/package-lock.json` and `integrations/honcho/*`. Docker builds Local and Live from it, downloading components in section 2.",
        "",
        *mac_components.render(inv["mac"], grouped),
        "### Web build (Replay, Live and Desktop)",
        "",
        f"npm packages bundled by Vite from `{WEB_LOCK}`. Tree-shaking can leave a listed package with little or no "
        f"code in the bundle. Excludes {len(inv['web_types_only'])} type-only `@types/*` packages.",
        "",
        *grouped(inv["web_runtime"]),
        "- Azaris uses `jszip` under its MIT option.",
        *(f"- **Spreadsheet previews**: SheetJS Community Edition ships as `{SHEETJS}`, the publisher's own package, because npm has only older "
          f"releases. Apache-2.0, text inside. SHA-256 `{digest}`." for digest in [inv["sheetjs"]] if digest),
        "",
        "### Assets",
        "",
    ]
    if a["toolkit_verified"]:
        L.append(f"- {a['toolkit_ids']} identifiers from the [Composio directory](https://github.com/ComposioHQ/composio/blob/26158917c90e837307fa084db0065c54b7b4cf9d/docs/public/data/toolkits-list.json). The names of {a['tool_names']:,} tools of {a['tool_apps']:,} apps in `{APP_TOOLS}` come from `toolkits.json` beside it, and so do most app descriptions in `services/local/apps_directory.json`. MIT notice in `apps/web/public/composio-LICENSE.txt`.")
    if a["thinking_sound"]:
        L.append("- The thinking sound in Speak (`apps/web/src/app/voice/blips.ts`) is adapted from Hermes Desktop, copyright 2025 Nous Research. MIT notice in `apps/web/public/hermes-LICENSE.txt`.")
    if a["generic_models"]:
        L.append(f"- {len(a['model_marks'])} generic model icons in `{MODEL_MARKS}/` use the Community license.")
    elif a["model_marks"]:
        L.append(f"- {len(a['model_marks'])} model marks in `{MODEL_MARKS}/`: "
                 f"{a['model_marks_note'] or 'no source note'} License text in `LICENSE.txt` ships beside them.")
    if evidence := a["provider_evidence"]:
        L.append(f"- {evidence['total']} [provider icons]({provider_notices.NOTICES_PATH}) with "
                 f"{evidence['licensed_count']} attributable upstream files, {evidence['first_party_count']} "
                 f"generic icons and {evidence['unlicensed_third_party_count']} without recorded terms.")
    elif a["provider_logos"]:
        L.append(f"- {len(a['provider_logos'])} provider icons have no source manifest.")
    for f in a["font_notices"]:
        family = Path(f).name.split("-")[0].lower()
        count = len([x for x in a["fonts"] if Path(x).name.lower().startswith(family)])
        L.append(f"- `{f}`: {a['font_notice_titles'].get(f) or 'font license'} text. "
                 f"{count} font {'file is' if count == 1 else 'files are'} bundled.")
    L.append("- `apps/web/public/azaris.svg` (app logo and desktop icon): no third-party origin recorded.")
    for f, lic in sorted(a["spdx"].items()):
        L.append(f"- `{f}`: SPDX `{lic}`.")
    L += [
        "",
        "## 2. Downloaded separately",
        "",
        "Not in the installer or this repo. The desktop app, Docker, Ollama or the browser fetch these on the user's machine, under "
        "their own terms, when someone builds or runs Local or Live. Azaris LLC publishes the Hermes image for Live. "
        "The others come from their own publishers. The Commons Clause applies to none of them.",
        "",
        "| Component | Kind | Pinned as | Used for | License evidence | Defined in |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for d in inv["downloads"]:
        refs = "<br>".join(d["refs"])
        pins = "; ".join(d["pins"]) or "unpinned"
        L.append(f"| {refs} | {d['kind']} | {pins} | {d['role'] or '**not reviewed**'} | {d['license']} | "
                 f"{', '.join('`' + s + '`' for s in d['sources'])} |")
    L += [
        "",
        "## 3. Development and build only",
        "",
        f"Not distributed. {len(inv['dev'])} npm packages from the lockfiles ({counts(inv['dev'])}), including "
        "Vite, TypeScript, Vitest, jsdom, electron-builder and @resvg/resvg-js (renders the app icon at build time). "
        "Also the Go, Node.js and Python toolchains, Docker build stages and the GitHub Actions in "
        "`.github/workflows/`. `python3 scripts/third_party.py --json` lists every package.",
        "",
        "## 4. Open items for maintainer review",
        "",
        *(f"- {g}" for g in inv["gaps"]),
        "",
    ]
    return "\n".join(L)


def collect_texts(root: Path, inv: dict) -> tuple[str, list[str]]:
    parts, missing = [], []
    pkgs = ([inv["electron"]] if inv["electron"] else []) + inv["desktop_runtime"] + inv["web_runtime"] + inv["mac"]["npm"]
    seen = set()
    for p in pkgs:
        if (p["lock"], p["path"]) in seen:
            continue
        seen.add((p["lock"], p["path"]))
        base = root / Path(p["lock"]).parent / p["path"]
        manifest = base / "package.json"
        installed = json.loads(manifest.read_text(encoding="utf-8")) if manifest.is_file() else {}
        if (installed.get("name"), installed.get("version")) != (p["name"], p["version"]):
            missing.append(f"{p['name']}@{p['version']}")
            continue
        texts = sorted(f for f in base.iterdir() if f.is_file() and LICENSE_FILE.match(f.name)
                       and f.read_bytes().strip())
        if not texts:  # a few old packages keep the whole license in the README
            texts = [f for f in base.glob("README*") if "Permission is hereby granted" in f.read_text(encoding="utf-8", errors="replace")]
        if not texts:
            missing.append(f"{p['name']}@{p['version']}")
            continue
        for f in texts:
            parts.append(f"{'=' * 72}\n{p['name']} {p['version']} ({p['license']}): {f.name}\n{'=' * 72}\n"
                         + f.read_text(encoding="utf-8", errors="replace").strip() + "\n")
    return "\n".join(parts), missing


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", type=Path, default=ROOT)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--write", action="store_true")
    g.add_argument("--check", action="store_true")
    g.add_argument("--json", action="store_true")
    g.add_argument("--texts", type=Path, metavar="FILE")
    g.add_argument("--record-bundle", action="store_true")
    g.add_argument("--check-bundle", action="store_true")
    g.add_argument("--record-go", action="store_true")
    g.add_argument("--record-lima", nargs=2, metavar=("ARCHIVE", "VERSION"))
    args = ap.parse_args(argv)
    root = args.root.resolve()
    if args.record_bundle or args.check_bundle or args.record_go or args.record_lima:
        if args.record_lima:
            found = mac_components.record_lima(root, Path(args.record_lima[0]), args.record_lima[1])
        else:
            step = (mac_components.record_bundle if args.record_bundle else
                    mac_components.check_bundle if args.check_bundle else mac_components.record_go)
            found = step(root, tracked(root))
        for problem in found:
            print(problem, file=sys.stderr)
        return 1 if found else 0
    inv = inventory(root)
    target = root / NOTICES
    if args.json:
        json.dump(inv, sys.stdout, indent=2)
        print()
        return 0
    if args.texts:
        text, missing = collect_texts(root, inv)
        args.texts.write_text(text, encoding="utf-8")
        for m in missing:
            print(f"no license file installed for {m}", file=sys.stderr)
        return 1 if missing else 0
    doc = render(inv)
    if args.write:
        target.write_text(doc, encoding="utf-8")
        return 0
    problems = []
    if not target.is_file() or target.read_text(encoding="utf-8") != doc:
        problems.append(f"{NOTICES} is stale: run python3 scripts/third_party.py --write")
    problems += inv["mac"]["problems"]
    problems += [f"unreviewed download: {d['name']}" for d in inv["downloads"] if not d["role"]]
    problems += [f"missing or invalid container digest: {d['name']}" for d in inv["downloads"]
                 if "unpinned digest" in d["pins"] and root == ROOT]
    if root == ROOT:
        problems.extend(provider_notices.verify(root))
    if root == ROOT and f"Electron {inv['electron']['version']} DEPS" not in read(root, "apps/desktop/notices/mac/README.md"):
        problems.append("Review macOS framework notices for the locked Electron version.")
    if root == ROOT and not inv["assets"]["toolkit_verified"]:
        problems.append("Composio identifiers or license changed. Verify upstream evidence before updating.")
    for p in problems:
        print(p, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
