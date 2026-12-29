#!/usr/bin/env python3
"""Read Git history offline. Print only counts, never names, messages or paths."""
from __future__ import annotations

import argparse
from collections import Counter
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
import sys

if __package__:
    from .preflight import TEST_PATH_RE, check_private_path, check_text_content, is_binary_blob
else:
    from preflight import TEST_PATH_RE, check_private_path, check_text_content, is_binary_blob

ROOT = Path(__file__).resolve().parents[1]
MAX_BLOB = 4 * 1024 * 1024
EMAIL = re.compile(r"(?<![\w.+-])[\w.+-]{1,64}@([\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,})\b", re.ASCII)
HOST = re.compile(r"(?<![\w.-])(?:[\w-]+\.)+(?:internal|lan|corp|local)(?![\w.-])", re.ASCII)
TRAILER = re.compile(r"^(Co-authored-by|Signed-off-by):\s*(.*)$", re.I)
IDENT = re.compile(r"(.*?)\s*<([^<>]*)>(?: \d+ [+-]\d+)?$")


def git(root, *args, stdin=None):
    # No transports, lazy fetches, notes, mailmaps or replacement objects.
    env = {**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": "", "GIT_OPTIONAL_LOCKS": "0"}
    return subprocess.check_output(["git", "--no-replace-objects", "-C", str(root), *args],
                                   stderr=subprocess.DEVNULL, env=env, input=stdin)


def mailbox(address):
    domain = address.rpartition("@")[2].lower()
    if domain == "users.noreply.github.com":
        return "github-noreply"
    suffix = ".".join(domain.split(".")[-2:])
    if suffix in {"example.com", "example.org", "example.net", "localhost"} or domain.endswith(
            (".test", ".invalid", ".example", ".localhost")):
        return "example"
    return "other" if "@" in address else "missing"


def flags(text, path=""):
    # Store line numbers, never snippets. Reuse preflight's machine path rules.
    # The path lets tests use made-up home folders, as in preflight.
    for match in check_text_content(path, text):
        yield match.check, match.line
    for number, line in enumerate(text.splitlines(), 1):
        if any(mailbox(m.group()) == "other" for m in EMAIL.finditer(line)):
            yield "email", number
        if any(m.group() not in {"ollama.internal", "host.docker.internal"} for m in HOST.finditer(line)):
            yield "private-host", number


def read_blobs(root, keys):
    # Limit the total batch request by the object sizes from Git. No filters or textconv.
    payload = git(root, "cat-file", "--batch", stdin="".join(key + "\n" for key in keys).encode())
    reader = BytesIO(payload)
    for key in keys:
        oid, typ, size = reader.readline().split()
        if oid.decode() != key or typ != b"blob":
            raise ValueError("Unexpected object")
        yield key, reader.read(int(size))
        if reader.read(1) != b"\n":
            raise ValueError("Missing delimiter")


def batches(root, blobs, head_blobs, unread):
    batch = {}
    total = 0
    for key, (oid, path, size) in blobs.items():
        location = {"oid": oid, "path": path, "object": key, "in_head_tree": key in head_blobs}
        if size < 0 or size > MAX_BLOB:
            unread.append({**location, "reason": "submodule" if size < 0 else "oversized"})
            continue
        if total + size > 2 * MAX_BLOB or len(batch) >= 500:
            yield batch
            batch = {}
            total = 0
        batch[key] = location
        total += size
    if batch:
        yield batch


def scan(root):
    if git(root, "rev-parse", "--is-shallow-repository").strip() != b"false":
        raise ValueError("Shallow checkout")
    head = git(root, "rev-parse", "--verify", "HEAD^{commit}").strip().decode()
    refs = git(root, "for-each-ref", "--format=%(objectname) %(objecttype) %(refname)").splitlines()
    report = {"head": head, "refs": [], "commits": [], "identities": {}, "findings": [],
              "absent_from_head": [], "unread": []}
    findings = report["findings"]
    people = {}

    def identity(value, role):
        parsed = IDENT.fullmatch(value)
        if not parsed:
            return None
        key = parsed[1], parsed[2]
        alias = people.setdefault(key, f"person-{len(people) + 1}")
        info = report["identities"].setdefault(alias, {"email_kind": mailbox(parsed[2]), "roles": Counter()})
        info["roles"][role] += 1
        return alias

    def metadata(oid, kind):
        headers, _, body = git(root, "cat-file", kind, oid).decode(errors="replace").partition("\n\n")
        item = {"oid": oid}
        for line in headers.splitlines():
            key, _, value = line.partition(" ")
            if key in ("author", "committer", "tagger"):
                item[key] = identity(value, key)
                if not item[key]:
                    findings.append({"oid": oid, "scope": kind, "rule": "unparsed-identity"})
            if kind == "tag" and key == "type" and value != "commit":
                raise ValueError("Tag target requires manual review")
        lines = body.splitlines()
        for number, line in enumerate(lines, 1):
            match = TRAILER.match(line)
            if match:
                role = match[1].lower()
                who = identity(match[2], role)
                if who:
                    item.setdefault(role, []).append(who)
                    lines[number - 1] = ""
                else:
                    findings.append({"oid": oid, "scope": kind, "rule": "unparsed-trailer", "line": number})
        for rule, number in flags("\n".join(lines)):
            findings.append({"oid": oid, "scope": kind, "rule": rule, "line": number})
        return item

    for row in refs:
        oid, kind, name = row.decode(errors="replace").split(" ", 2)
        if kind not in ("commit", "tag"):
            raise ValueError("Non-commit ref requires manual review")
        item = metadata(oid, kind) if kind == "tag" else {"oid": oid}
        report["refs"].append({**item, "name": name})
        for rule, _ in flags(name):
            findings.append({"oid": oid, "scope": "ref", "rule": rule})

    current = set(git(root, "rev-list", head).splitlines())
    blobs = {}
    paths = {}
    for rev in git(root, "rev-list", "--all", head).splitlines():
        oid = rev.decode()
        item = metadata(oid, "commit")
        item["reachable_from_head"] = rev in current
        entries = {}
        for entry in git(root, "ls-tree", "-lrz", oid).split(b"\0"):
            if not entry:
                continue
            details, raw = entry.split(b"\t", 1)
            _, _, key, size = details.decode().split()
            path = raw.decode(errors="surrogateescape")
            entries[path] = key
            if path not in paths:
                paths[path] = oid
                for hit in check_private_path(path):
                    findings.append({"oid": oid, "scope": "path", "path": path, "rule": hit.check})
                for rule, _ in flags(path):
                    findings.append({"oid": oid, "scope": "path", "path": path, "rule": rule})
            # One blob can sit at several paths. Judge it by a path without the test allowances.
            if key not in blobs or (TEST_PATH_RE.search(blobs[key][1]) and not TEST_PATH_RE.search(path)):
                blobs[key] = (oid, path, -1 if size == "-" else int(size))
        item["agreement_blob"] = entries.get("CONTRIBUTING.md")
        report["commits"].append(item)
        if oid == head:
            at_head = entries
    report["absent_from_head"] = [{"path": path, "oid": oid} for path, oid in paths.items() if path not in at_head]
    head_blobs = set(at_head.values())
    report["objects"] = len(blobs)
    report["objects_outside_head_tree"] = len(set(blobs) - head_blobs)
    for batch in batches(root, blobs, head_blobs, report["unread"]):
        for key, data in read_blobs(root, batch):
            if is_binary_blob(data):
                report["unread"].append({**batch[key], "reason": "binary"})
                continue
            for rule, number in flags(data.decode(errors="replace"), batch[key]["path"]):
                findings.append({**batch[key], "scope": "blob", "rule": rule, "line": number})
    if refs != git(root, "for-each-ref", "--format=%(objectname) %(objecttype) %(refname)").splitlines() or (
            head != git(root, "rev-parse", "--verify", "HEAD^{commit}").strip().decode()):
        raise ValueError("Refs changed")
    return report


def write_private(report, path):
    if os.name != "posix" or not path.is_absolute():
        raise ValueError("Use an absolute path on POSIX")
    parent = path.parent.resolve(strict=True)
    info = parent.stat()
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Insecure directory")
    for directory in (parent, *parent.parents):
        if (directory / ".git").exists() or ((directory / "HEAD").exists() and (directory / "objects").exists()):
            raise ValueError("Inside Git repository")
    fd = os.open(parent / path.name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2)
        stream.write("\n")


def main(argv=None, root=ROOT):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-report", type=Path, help="New JSON file in a private directory outside Git")
    args = parser.parse_args(argv)
    try:
        audit = scan(root)
    except (OSError, ValueError, subprocess.CalledProcessError):
        print("Incomplete history review. Check for a full clone, stable refs and commit targets.", file=sys.stderr)
        return 2
    if args.private_report:
        try:
            write_private(audit, args.private_report)
        except (OSError, ValueError):
            print("Report refused. Use a new absolute path outside Git in a private directory.", file=sys.stderr)
            return 2
    commits = audit["commits"]
    people = list(audit["identities"].values())
    print(f"{len(audit['refs'])} refs, {len(commits)} commits, "
          f"{sum(not c['reachable_from_head'] for c in commits)} commits outside HEAD history.")
    print(f"{len(people)} distinct recorded identities. "
          f"{sum(p['email_kind'] == 'other' for p in people)} with non-example, non-GitHub-noreply email.")
    print("Recorded identities by role", dict(Counter(role for p in people for role in p["roles"])))
    print(f"{sum(not c['agreement_blob'] for c in commits)} commits without CONTRIBUTING.md in their tree.")
    print(f"{audit['objects_outside_head_tree']} of {audit['objects']} objects and "
          f"{len(audit['absent_from_head'])} paths absent from HEAD. {len(audit['unread'])} objects skipped.")
    print("Review matches by category", dict(Counter(f['rule'] for f in audit["findings"])))
    print("Manual privacy and contributor rights review required. Counts do not establish permission.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
