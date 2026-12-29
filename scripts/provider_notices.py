#!/usr/bin/env python3
"""Offline provenance verification and notice generator for provider SVG logos.

Verifies apps/web/src/providers/*.svg against the per-file evidence manifest in
apps/web/public/provider-notices/manifest.json and renders the human-readable
attribution document apps/web/public/provider-notices/NOTICES.md. Never uses
the network.

  python3 scripts/provider_notices.py --check         verify manifest, hashes, licenses and NOTICES.md
  python3 scripts/provider_notices.py --write         regenerate NOTICES.md from manifest.json
  python3 scripts/provider_notices.py --json          print machine-readable summary JSON
  python3 scripts/provider_notices.py --json --full   include per-file manifest entries in JSON
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROVIDERS_DIR = "apps/web/src/providers"
NOTICES_DIR = "apps/web/public/provider-notices"
MANIFEST_PATH = f"{NOTICES_DIR}/manifest.json"
NOTICES_PATH = f"{NOTICES_DIR}/NOTICES.md"

VALID_STATUSES = (
    "licensed-upstream",
    "vendor-source-no-license",
    "first-party-generic",
    "unresolved",
)
VALID_MATCHES = (
    "exact-sha256",
    "exact-content",
    "exact-paths",
    "first-party",
    "none",
)
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
PATH_D_RE = re.compile(r'\bd="([^"]+)"')
FORBIDDEN_PATTERNS = (
    re.compile(r"/Users/[^\s\"']+"),
    re.compile(r"/home/[^\s\"']+"),
    re.compile(r"[A-Za-z]:\\Users\\[^\s\"']+"),
    re.compile(r"file://"),
)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def norm_paths(svg_bytes: bytes) -> list[str]:
    text = svg_bytes.decode("utf-8", errors="replace")
    return [re.sub(r"\s+", " ", d.strip()) for d in PATH_D_RE.findall(text)]


def paths_sha256(svg_bytes: bytes) -> str:
    return sha256_bytes("\n".join(norm_paths(svg_bytes)).encode("utf-8"))


def provider_svgs(root: Path = ROOT) -> list[str]:
    """Return sorted SVG filenames in apps/web/src/providers/."""
    try:
        out = subprocess.run(
            ["git", "ls-files", "-z", "--", PROVIDERS_DIR],
            cwd=root,
            capture_output=True,
            check=True,
        )
        tracked = [
            Path(f).name
            for f in out.stdout.decode("utf-8").split("\0")
            if f.startswith(PROVIDERS_DIR + "/") and f.endswith(".svg") and (root / f).is_file()
        ]
        if tracked:
            return sorted(tracked)
    except (OSError, subprocess.CalledProcessError):
        pass
    base = root / PROVIDERS_DIR
    if not base.is_dir():
        return []
    return sorted(p.name for p in base.iterdir() if p.is_file() and p.suffix == ".svg")


def load_manifest(root: Path = ROOT) -> dict:
    path = root / MANIFEST_PATH
    return json.loads(path.read_text(encoding="utf-8"))


def _resolve_notice_file(root: Path, rel: str) -> Path | None:
    if not rel or rel.startswith("/") or ".." in Path(rel).parts:
        return None
    base = (root / NOTICES_DIR).resolve()
    target = (base / rel).resolve()
    try:
        target.relative_to(base)
    except ValueError:
        return None
    return target


def summary(root: Path = ROOT, manifest: dict | None = None) -> dict:
    """Return a compact machine-readable summary for third_party.py and CI."""
    data = manifest if manifest is not None else load_manifest(root)
    files = data.get("files", [])
    upstreams = data.get("upstreams", {})

    by_status = {s: 0 for s in VALID_STATUSES}
    by_upstream: Counter[str] = Counter()
    by_match: Counter[str] = Counter()
    by_unresolved_kind: Counter[str] = Counter()
    license_files: set[str] = set()

    third_party_brand_count = 0
    trademark_cleared_count = 0

    for entry in files:
        status = entry.get("status")
        if status in by_status:
            by_status[status] += 1
        if entry.get("upstream"):
            by_upstream[entry["upstream"]] += 1
        if entry.get("match"):
            by_match[entry["match"]] += 1
        if status == "unresolved" and entry.get("kind"):
            by_unresolved_kind[entry["kind"]] += 1
        if entry.get("depicts_third_party_brand"):
            third_party_brand_count += 1
        if entry.get("trademark_cleared"):
            trademark_cleared_count += 1
        if entry.get("license_file"):
            license_files.add(f"{NOTICES_DIR}/{entry['license_file']}")

    upstream_summaries = []
    for key in sorted(upstreams):
        meta = upstreams[key]
        if meta.get("license_file"):
            license_files.add(f"{NOTICES_DIR}/{meta['license_file']}")
        item = {
            "id": key,
            "name": meta.get("name"),
            "repository": meta.get("repository"),
            "license": meta.get("license"),
            "count": by_upstream.get(key, 0),
            "trademark_cleared": bool(meta.get("trademark_cleared")),
        }
        if meta.get("license_file"):
            item["license_file"] = f"{NOTICES_DIR}/{meta['license_file']}"
        upstream_summaries.append(item)

    licensed = by_status["licensed-upstream"]
    vendor_unlicensed = by_status["vendor-source-no-license"]
    first_party = by_status["first-party-generic"]
    unresolved = by_status["unresolved"]

    return {
        "schema_version": data.get("schema_version"),
        "asset_dir": data.get("asset_dir", PROVIDERS_DIR),
        "notices_dir": NOTICES_DIR,
        "manifest_path": MANIFEST_PATH,
        "notices_path": NOTICES_PATH,
        "verified_at": data.get("verified_at"),
        "total": len(files),
        "by_status": by_status,
        "by_upstream": dict(sorted(by_upstream.items())),
        "by_match": dict(sorted(by_match.items())),
        "by_unresolved_kind": dict(sorted(by_unresolved_kind.items())),
        "licensed_count": licensed,
        "vendor_unlicensed_count": vendor_unlicensed,
        "first_party_count": first_party,
        "unresolved_count": unresolved,
        "unlicensed_third_party_count": vendor_unlicensed + unresolved,
        "third_party_brand_count": third_party_brand_count,
        "trademark_cleared_count": trademark_cleared_count,
        "license_files": sorted(license_files),
        "upstreams": upstream_summaries,
    }


def render_notices(root: Path = ROOT, manifest: dict | None = None) -> str:
    """Render deterministic, human-readable attribution from manifest.json."""
    data = manifest if manifest is not None else load_manifest(root)
    info = summary(root, data)
    files = data.get("files", [])
    upstreams = data.get("upstreams", {})

    lines: list[str] = [
        "# Provider logo notices",
        "",
        "Generated by `python3 scripts/provider_notices.py --write` from "
        "`apps/web/public/provider-notices/manifest.json` and the SVG assets in "
        f"`{info['asset_dir']}/`. Do not edit by hand.",
        "",
        "## Trademark and rights notice",
        "",
        data.get("trademark_notice", ""),
        "",
        f"Of {info['total']} bundled SVGs, {info['third_party_brand_count']} depict third-party brands "
        f"({info['trademark_cleared_count']} have recorded trademark clearance) and "
        f"{info['first_party_count']} are first-party generic UI icons. "
        f"{info['unlicensed_third_party_count']} third-party brand assets have no recorded redistribution "
        "license and remain open for maintainer review.",
        "",
        "## Summary",
        "",
        "| Status | Count | Description |",
        "| --- | ---: | --- |",
        f"| Licensed or public-domain upstream | {info['licensed_count']} | "
        "Matched to an attributable public upstream distribution with a declared license or public-domain record |",
        f"| Verified vendor SVG (no license) | {info['vendor_unlicensed_count']} | "
        "Matched to the brand owner's public website SVG; no open-source license or trademark permission recorded |",
        f"| First-party generic UI icon | {info['first_party_count']} | "
        "Generic interface glyph authored for Azaris Community; no third-party brand depicted |",
        f"| Unresolved | {info['unresolved_count']} | "
        "No verified upstream distribution or license recorded; retained for offline UI pending maintainer review |",
        f"| **Total** | **{info['total']}** | All SVGs in `{info['asset_dir']}/` |",
        "",
        f"## 1. Attributable upstream distributions ({info['licensed_count']})",
        "",
    ]

    # Group licensed-upstream entries by upstream id
    by_up: dict[str, list[dict]] = {}
    for entry in files:
        if entry.get("status") == "licensed-upstream":
            by_up.setdefault(entry.get("upstream", "unknown"), []).append(entry)

    for up_id in sorted(by_up):
        group = by_up[up_id]
        meta = upstreams.get(up_id, {})
        name = meta.get("name", up_id)
        repo = meta.get("repository", "")
        lic = meta.get("license", "unspecified")
        lic_file = meta.get("license_file")
        lines.append(f"### {name} ({len(group)} files — {lic})")
        lines.append("")
        if repo:
            lines.append(f"- **Upstream**: {repo}")
        if meta.get("cdn"):
            lines.append(f"- **CDN**: `{meta['cdn']}`")
        if meta.get("package"):
            lines.append(f"- **Package**: `{meta['package']}`")
        if meta.get("commits"):
            commits = ", ".join(f"`{c}`" for c in meta["commits"])
            lines.append(f"- **Verified commits**: {commits}")
        if meta.get("copyright"):
            lines.append(f"- **Copyright**: {meta['copyright']}")
        if lic_file:
            lines.append(f"- **License text**: [`{lic_file}`]({lic_file})")
        if meta.get("notes"):
            lines.append(f"- **Scope**: {meta['notes']}")

        match_counts = Counter(e.get("match") for e in group)
        match_desc = ", ".join(f"{k}: {v}" for k, v in sorted(match_counts.items()))
        lines.append(f"- **Match breakdown**: {match_desc}")
        lines.append("")

        if up_id == "composio-logo-cdn":
            exact_sha = [e["file"] for e in group if e.get("match") == "exact-sha256"]
            modified = [e for e in group if e.get("match") != "exact-sha256"]
            quiver = [e["file"] for e in group if "QuiverAI" in (e.get("note") or "")]
            if exact_sha:
                lines.append(
                    f"Exact byte-for-byte SHA-256 matches ({len(exact_sha)}): "
                    + ", ".join(f"`{fn}`" for fn in exact_sha)
                    + "."
                )
                lines.append("")
            if modified:
                lines.append(f"Exact content or `<path d>` geometry matches ({len(modified)}):")
                lines.append("")
                for e in modified:
                    ref_short = str(e.get("ref", ""))[:12]
                    lines.append(
                        f"- `{e['file']}` <- `{e.get('upstream_path')}` @ `{ref_short}` "
                        f"(`{e['match']}`): {e.get('note', '')}"
                    )
                lines.append("")
            if quiver:
                lines.append(
                    f"Note: {len(quiver)} of the exact upstream files in `ComposioHQ/logo-cdn` "
                    "carry an upstream `SVG created with Arrow, by QuiverAI (https://quiver.ai)` comment: "
                    + ", ".join(f"`{fn}`" for fn in quiver)
                    + "."
                )
                lines.append("")
        elif up_id == "simple-icons":
            for e in group:
                lines.append(
                    f"- `{e['file']}` <- `{e.get('upstream_path')}` (`{e.get('ref')}`, `{e['match']}`)"
                )
            lines.append("")
        else:
            for e in group:
                lines.append(
                    f"- `{e['file']}` <- {e.get('upstream_url', '')} (`{e['match']}`): {e.get('note', '')}"
                )
            lines.append("")

    # Section 2: Verified vendor SVGs with no license
    vendor = [e for e in files if e.get("status") == "vendor-source-no-license"]
    lines += [
        f"## 2. Verified vendor website SVGs — no recorded license ({len(vendor)})",
        "",
        "Each file below matches an SVG served from the brand owner's public website, either byte-for-byte "
        "or by identical `<path d>` vector geometry. No open-source redistribution license or trademark "
        "permission is recorded for these assets; maintainer review is required.",
        "",
        "| File | Match | Verified upstream URL |",
        "| --- | --- | --- |",
    ]
    for e in vendor:
        lines.append(f"| `{e['file']}` | `{e['match']}` | {e.get('upstream_url', '')} |")
    lines.append("")

    # Section 3: First-party generic UI icons
    first_party = [e for e in files if e.get("status") == "first-party-generic"]
    lines += [
        f"## 3. First-party generic UI icons ({len(first_party)})",
        "",
        "Generic interface glyphs authored for Azaris Community (covered by the repository `LICENSE`); "
        "they do not depict third-party brands.",
        "",
    ]
    for e in first_party:
        lines.append(f"- `{e['file']}`: {e.get('note', '')}")
    lines.append("")

    # Section 4: Honestly unresolved
    unresolved = [e for e in files if e.get("status") == "unresolved"]
    lines += [
        f"## 4. Unresolved brand assets ({len(unresolved)})",
        "",
        "No verifiable licensed upstream distribution was found for these assets. They are recorded as "
        "unresolved without invented licenses or implied trademark clearance, and remain open for "
        "maintainer review.",
        "",
    ]
    kind_labels = [
        ("embedded-raster-commented", "Embedded raster icons with in-file origin notes"),
        ("embedded-raster", "Embedded raster icons without origin notes"),
        ("unverified-vector", "Unverified or local vector brand marks"),
    ]
    seen_unresolved: set[str] = set()
    for kind, heading in kind_labels:
        group = [e for e in unresolved if e.get("kind") == kind]
        if not group:
            continue
        lines.append(f"### {heading} ({len(group)})")
        lines.append("")
        for e in group:
            seen_unresolved.add(e["file"])
            lines.append(f"- `{e['file']}`: {e.get('note', '')}")
        lines.append("")
    other_unresolved = [e for e in unresolved if e["file"] not in seen_unresolved]
    if other_unresolved:
        lines.append(f"### Other unresolved ({len(other_unresolved)})")
        lines.append("")
        for e in other_unresolved:
            lines.append(f"- `{e['file']}`: {e.get('note', '')}")
        lines.append("")

    lines += [
        "## Offline verification",
        "",
        "Run `python3 scripts/provider_notices.py --check` to verify offline that every SVG in "
        f"`{info['asset_dir']}/` is recorded in `manifest.json`, every SHA-256 hash and extracted "
        "vector path digest matches, all referenced upstream license texts are present, no private "
        "paths appear, and this document is up to date.",
        "",
    ]
    return "\n".join(lines)


def _check_privacy(path: Path, rel: str) -> list[str]:
    problems = []
    text = path.read_text(encoding="utf-8", errors="replace")
    for pat in FORBIDDEN_PATTERNS:
        m = pat.search(text)
        if m:
            problems.append(f"{rel}: contains forbidden local/machine path pattern ({m.group(0)!r})")
    return problems


def verify_manifest(root: Path = ROOT) -> tuple[dict | None, list[str]]:
    """Validate manifest.json against apps/web/src/providers/*.svg and license files (offline)."""
    problems: list[str] = []
    manifest_file = root / MANIFEST_PATH
    if not manifest_file.is_file():
        return None, [f"missing manifest: {MANIFEST_PATH}"]
    try:
        data = json.loads(manifest_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return None, [f"invalid JSON in {MANIFEST_PATH}: {exc}"]

    if not isinstance(data, dict):
        return None, [f"{MANIFEST_PATH}: top-level value must be a JSON object"]
    if data.get("schema_version") != 1:
        problems.append(f"{MANIFEST_PATH}: unsupported schema_version {data.get('schema_version')!r}")
    if not isinstance(data.get("trademark_notice"), str) or not data["trademark_notice"].strip():
        problems.append(f"{MANIFEST_PATH}: missing trademark_notice")
    upstreams = data.get("upstreams")
    if not isinstance(upstreams, dict):
        problems.append(f"{MANIFEST_PATH}: upstreams must be a JSON object")
        upstreams = {}
    entries = data.get("files")
    if not isinstance(entries, list):
        problems.append(f"{MANIFEST_PATH}: files must be a JSON list")
        return data, problems

    actual_svgs = provider_svgs(root)
    actual_set = set(actual_svgs)
    seen: list[str] = []
    referenced_licenses: set[Path] = set()

    for up_id, meta in upstreams.items():
        if not isinstance(meta, dict):
            problems.append(f"upstream {up_id!r}: metadata must be an object")
            continue
        if meta.get("trademark_cleared") is not False:
            problems.append(f"upstream {up_id!r}: trademark_cleared must be false")
        lf = meta.get("license_file")
        if lf:
            resolved = _resolve_notice_file(root, lf)
            if not resolved or not resolved.is_file() or not resolved.read_bytes().strip():
                problems.append(f"upstream {up_id!r}: missing or empty license_file {lf!r}")
            else:
                referenced_licenses.add(resolved)

    for idx, entry in enumerate(entries):
        if not isinstance(entry, dict):
            problems.append(f"files[{idx}]: entry must be an object")
            continue
        fn = entry.get("file")
        if not isinstance(fn, str) or not fn.endswith(".svg") or "/" in fn:
            problems.append(f"files[{idx}]: invalid file name {fn!r}")
            continue
        seen.append(fn)

        if fn not in actual_set:
            problems.append(f"{fn}: listed in manifest but missing from {PROVIDERS_DIR}/")
            continue

        svg_path = root / PROVIDERS_DIR / fn
        raw = svg_path.read_bytes()
        actual_sha = sha256_bytes(raw)
        if entry.get("bytes") != len(raw):
            problems.append(f"{fn}: byte length mismatch (manifest {entry.get('bytes')} != disk {len(raw)})")
        if entry.get("sha256") != actual_sha:
            problems.append(f"{fn}: sha256 mismatch (manifest {entry.get('sha256')} != disk {actual_sha})")

        status = entry.get("status")
        match = entry.get("match")
        if status not in VALID_STATUSES:
            problems.append(f"{fn}: invalid status {status!r}")
        if match not in VALID_MATCHES:
            problems.append(f"{fn}: invalid match {match!r}")
        if entry.get("trademark_cleared") is not False:
            problems.append(f"{fn}: trademark_cleared must be false (no implied trademark clearance)")
        if not isinstance(entry.get("depicts_third_party_brand"), bool):
            problems.append(f"{fn}: depicts_third_party_brand must be boolean")

        if match == "exact-sha256":
            if entry.get("upstream_sha256") != actual_sha:
                problems.append(f"{fn}: exact-sha256 entry must have upstream_sha256 == sha256")
        elif match == "exact-paths":
            expected_ps = entry.get("paths_sha256")
            actual_ps = paths_sha256(raw)
            if not isinstance(expected_ps, str) or not HEX64_RE.match(expected_ps):
                problems.append(f"{fn}: exact-paths entry must record 64-hex paths_sha256")
            elif expected_ps != actual_ps:
                problems.append(f"{fn}: paths_sha256 mismatch (manifest {expected_ps} != disk {actual_ps})")

        if status == "licensed-upstream":
            up_id = entry.get("upstream")
            if up_id not in upstreams:
                problems.append(f"{fn}: unknown upstream {up_id!r}")
            if match not in ("exact-sha256", "exact-content", "exact-paths"):
                problems.append(f"{fn}: licensed-upstream requires verified match, got {match!r}")
            uh = entry.get("upstream_sha256")
            if not isinstance(uh, str) or not HEX64_RE.match(uh):
                problems.append(f"{fn}: licensed-upstream requires 64-hex upstream_sha256")
            if not isinstance(entry.get("license"), str) or not entry["license"].strip():
                problems.append(f"{fn}: licensed-upstream requires non-empty license")
            up_meta = upstreams.get(up_id, {}) if isinstance(upstreams.get(up_id), dict) else {}
            expected_lf = up_meta.get("license_file")
            lf = entry.get("license_file")
            if expected_lf and lf != expected_lf:
                problems.append(f"{fn}: license_file {lf!r} does not match upstream {expected_lf!r}")
            if lf:
                resolved = _resolve_notice_file(root, lf)
                if not resolved or not resolved.is_file() or not resolved.read_bytes().strip():
                    problems.append(f"{fn}: missing or empty license_file {lf!r}")
                else:
                    referenced_licenses.add(resolved)
        elif status == "vendor-source-no-license":
            if entry.get("license") is not None:
                problems.append(f"{fn}: vendor-source-no-license must have license=null")
            if match not in ("exact-sha256", "exact-content", "exact-paths"):
                problems.append(f"{fn}: vendor-source-no-license requires verified match, got {match!r}")
            url = entry.get("upstream_url")
            if not isinstance(url, str) or not url.startswith("https://"):
                problems.append(f"{fn}: vendor-source-no-license requires https upstream_url")
            uh = entry.get("upstream_sha256")
            if not isinstance(uh, str) or not HEX64_RE.match(uh):
                problems.append(f"{fn}: vendor-source-no-license requires 64-hex upstream_sha256")
            if entry.get("license_file"):
                problems.append(f"{fn}: vendor-source-no-license must not set license_file")
        elif status == "first-party-generic":
            if match != "first-party":
                problems.append(f"{fn}: first-party-generic must have match='first-party'")
            if entry.get("depicts_third_party_brand") is not False:
                problems.append(f"{fn}: first-party-generic must have depicts_third_party_brand=false")
        elif status == "unresolved":
            if match != "none":
                problems.append(f"{fn}: unresolved entry must have match='none'")
            if entry.get("license") is not None:
                problems.append(f"{fn}: unresolved entry must not invent a license (must be null)")
            if entry.get("license_file"):
                problems.append(f"{fn}: unresolved entry must not reference license_file")
            if not isinstance(entry.get("note"), str) or not entry["note"].strip():
                problems.append(f"{fn}: unresolved entry must include an explanatory note")

    if len(seen) != len(set(seen)):
        dups = sorted(k for k, v in Counter(seen).items() if v > 1)
        problems.append(f"{MANIFEST_PATH}: duplicate file entries: {', '.join(dups)}")
    if seen != sorted(seen):
        problems.append(f"{MANIFEST_PATH}: file entries must be sorted alphabetically")
    missing_svgs = sorted(actual_set - set(seen))
    for fn in missing_svgs:
        problems.append(f"{fn}: present in {PROVIDERS_DIR}/ but missing from {MANIFEST_PATH}")

    lic_dir = root / NOTICES_DIR / "licenses"
    if lic_dir.is_dir():
        for p in sorted(lic_dir.iterdir()):
            if p.is_file():
                if p.resolve() not in referenced_licenses:
                    problems.append(f"unreferenced license file: {NOTICES_DIR}/licenses/{p.name}")
                problems += _check_privacy(p, f"{NOTICES_DIR}/licenses/{p.name}")

    problems += _check_privacy(manifest_file, MANIFEST_PATH)
    return data, problems


def verify(root: Path = ROOT) -> list[str]:
    """Run all offline checks including NOTICES.md freshness."""
    data, problems = verify_manifest(root)
    if data is None:
        return problems
    notices_file = root / NOTICES_PATH
    expected = render_notices(root, data)
    if not notices_file.is_file() or notices_file.read_text(encoding="utf-8") != expected:
        problems.append(f"{NOTICES_PATH} is stale: run python3 scripts/provider_notices.py --write")
    elif notices_file.is_file():
        problems += _check_privacy(notices_file, NOTICES_PATH)
    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", type=Path, default=ROOT)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--check", action="store_true", help="verify manifest, SVG hashes, licenses and NOTICES.md offline")
    g.add_argument("--write", action="store_true", help="regenerate NOTICES.md from manifest.json")
    g.add_argument("--json", action="store_true", help="emit machine-readable summary JSON")
    ap.add_argument("--full", action="store_true", help="with --json, include per-file manifest entries")
    args = ap.parse_args(argv)
    root = args.root.resolve()

    if args.json:
        data, problems = verify_manifest(root)
        if problems:
            for p in problems:
                print(p, file=sys.stderr)
            return 1
        out = summary(root, data)
        if args.full and data is not None:
            out["files"] = data.get("files", [])
        json.dump(out, sys.stdout, indent=2)
        print()
        return 0

    if args.write:
        data, problems = verify_manifest(root)
        if problems or data is None:
            for p in problems:
                print(p, file=sys.stderr)
            return 1
        target = root / NOTICES_PATH
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(render_notices(root, data), encoding="utf-8")
        return 0

    problems = verify(root)
    for p in problems:
        print(p, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
