#!/usr/bin/env python3
"""Check the Honcho license copy, change note and exported source archive.

    python3 scripts/check_honcho_source.py
    python3 scripts/check_honcho_source.py --archive honcho-source.tar.gz
    python3 scripts/check_honcho_source.py --archive honcho-source.tar.gz --upstream honcho-upstream.tar.gz

With no arguments it reads only this checkout. Archives are read in memory
and never extracted. Nothing here uses the network.
"""
import argparse
import hashlib
import re
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HONCHO = "integrations/honcho"
SCRIPT = "scripts/local-memory.sh"
# SHA-256 of LICENSE at the pinned upstream revision, compared on 2026-12-20
# with raw.githubusercontent.com/plastic-labs/honcho/<revision>/LICENSE.
LICENSE_SHA256 = "8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef"
MODIFIED = {"Dockerfile", "docs/docs.json", "src/deriver/deriver.py"}
ADDED = {"AZARIS-CHANGES.md", "src/deriver/local_selection.py"}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def pins(script):
    """The upstream pins that scripts/local-memory.sh builds from."""
    found = {}
    for key, pattern in [
        ("revision", r"^revision=([0-9a-f]{40})$"),
        ("image", r"^image=(\S+)$"),
        ("digest", r'"\$\{digest%% \*\}" = ([0-9a-f]{64}) '),
        ("python_base", r"^\s*python_base=(\S+@sha256:[0-9a-f]{64})$"),
        ("uv_base", r"^\s*uv_base=(\S+@sha256:[0-9a-f]{64})$"),
    ]:
        match = re.search(pattern, script, re.M)
        if not match:
            raise SystemExit(f"{SCRIPT}: cannot find {key}")
        found[key] = match.group(1)
    return found


def check_repo(root):
    """Problems in the checkout's Honcho license copy, note, patch and helper."""
    problems = []
    pin = pins((root / SCRIPT).read_text(encoding="utf-8"))
    license_bytes = (root / HONCHO / "LICENSE").read_bytes()
    if sha256(license_bytes) != LICENSE_SHA256:
        problems.append(f"{HONCHO}/LICENSE differs from the upstream license at the pinned revision")
    if b"GNU AFFERO GENERAL PUBLIC LICENSE" not in license_bytes or b"Version 3, 19 November 2007" not in license_bytes:
        problems.append(f"{HONCHO}/LICENSE is not the AGPL version 3 text")

    readme = (root / HONCHO / "README.md").read_text(encoding="utf-8")
    for label, text in [("upstream revision", pin["revision"]), ("upstream archive digest", pin["digest"]),
                        ("image tag", pin["image"])]:
        if text not in readme:
            problems.append(f"{HONCHO}/README.md does not state the {label} {text}")
    for path in sorted(MODIFIED | ADDED):
        if f"`{path}`" not in readme:
            problems.append(f"{HONCHO}/README.md does not list the changed file {path}")

    patch = (root / HONCHO / "selection.patch").read_text(encoding="utf-8")
    touched = set(re.findall(r"^\+\+\+ b/(\S+)", patch, re.M)) | set(re.findall(r"^--- a/(\S+)", patch, re.M))
    if touched != {"src/deriver/deriver.py"}:
        problems.append(f"{HONCHO}/selection.patch touches {sorted(touched)}, expected only src/deriver/deriver.py")

    helper = (root / HONCHO / "local_selection.py").read_text(encoding="utf-8")
    if helper.splitlines()[:1] != ["# SPDX-License-Identifier: AGPL-3.0-or-later"]:
        problems.append(f"{HONCHO}/local_selection.py does not start with its SPDX line")
    return problems


def members(path):
    """Regular files in a tar archive as {relative path: bytes}, plus problems."""
    files, problems = {}, []
    with tarfile.open(path) as tar:
        for info in tar:
            name = info.name
            while name.startswith("./"):
                name = name[2:]
            if name in ("", "."):
                continue
            if name.startswith("/") or ".." in name.split("/"):
                problems.append(f"{path}: unsafe member path {info.name}")
            elif info.isfile():
                files[name] = tar.extractfile(info).read()
            elif info.issym() or info.islnk():
                files[name] = b"link:" + info.linkname.encode()
            elif not info.isdir():
                problems.append(f"{path}: unexpected member type for {info.name}")
    return files, problems


def check_archive(root, archive, upstream=None):
    """Problems in an archive written by `scripts/local-memory.sh source`."""
    pin = pins((root / SCRIPT).read_text(encoding="utf-8"))
    files, problems = members(archive)

    def same(member, repo_path):
        if files.get(member) != (root / repo_path).read_bytes():
            problems.append(f"{member} in the archive differs from {repo_path}")

    same("LICENSE", f"{HONCHO}/LICENSE")
    same("AZARIS-CHANGES.md", f"{HONCHO}/README.md")
    same("src/deriver/local_selection.py", f"{HONCHO}/local_selection.py")

    dockerfile = files.get("Dockerfile", b"").decode("utf-8", "replace")
    if f"FROM {pin['python_base']}\n" not in dockerfile or f"COPY --from={pin['uv_base']} " not in dockerfile:
        problems.append("Dockerfile in the archive does not use the pinned base images")
    if "TIKTOKEN_CACHE_DIR" not in dockerfile:
        problems.append("Dockerfile in the archive does not preload the tokenizer caches")
    if b"from .local_selection import" not in files.get("src/deriver/deriver.py", b""):
        problems.append("src/deriver/deriver.py in the archive is not patched")
    if b'"apiKey"' in files.get("docs/docs.json", b""):
        problems.append("docs/docs.json in the archive still has the analytics key")

    if upstream:
        if sha256(Path(upstream).read_bytes()) != pin["digest"]:
            problems.append(f"{upstream} does not match the pinned upstream digest")
            return problems
        original, upstream_problems = members(upstream)
        problems += upstream_problems
        original.pop("pax_global_header", None)
        # GitHub archives hold everything under one top-level directory.
        original = {name.split("/", 1)[1]: data for name, data in original.items() if "/" in name}
        added = set(files) - set(original)
        removed = set(original) - set(files)
        modified = {name for name in set(files) & set(original) if files[name] != original[name]}
        for label, got, want in [("added", added, ADDED), ("removed", removed, set()), ("modified", modified, MODIFIED)]:
            if got != want:
                problems.append(f"files {label} relative to upstream: {sorted(got)}, expected {sorted(want)}")
    return problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--archive", help="archive written by `sh scripts/local-memory.sh source`")
    parser.add_argument("--upstream", help="unmodified upstream archive at the pinned revision")
    args = parser.parse_args(argv)
    if args.upstream and not args.archive:
        parser.error("--upstream needs --archive")
    problems = check_repo(ROOT)
    if args.archive:
        problems += check_archive(ROOT, args.archive, args.upstream)
    for problem in problems:
        print(problem, file=sys.stderr)
    if not problems:
        print("Honcho source checks passed.")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
