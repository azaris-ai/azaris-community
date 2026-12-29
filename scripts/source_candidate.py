#!/usr/bin/env python3
"""Build a local review archive from HEAD without Git metadata or unlicensed logos."""
import argparse
import io
import json
import re
import stat
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

if __package__:
    from . import provider_notices as logos, third_party
else:
    import provider_notices as logos
    import third_party

ROOT = Path(__file__).resolve().parents[1]
INTEGRATION_ICON_PATH = "apps/web/src/IntegrationIcon.tsx"
MODEL_MARK_PATH = "apps/web/src/ModelMark.tsx"
REMOTE_LOGO_ENABLED_LINE = "export const REMOTE_LOGO_BASE: string | undefined = 'https://logos.composio.dev/api/'"
REMOTE_LOGO_DISABLED_LINE = "export const REMOTE_LOGO_BASE: string | undefined = undefined"
GENERIC_ICONS_DISABLED_LINE = "export const GENERIC_ICONS = false"
GENERIC_ICONS_ENABLED_LINE = "export const GENERIC_ICONS = true"
GENERIC_MODEL_MARKS_DISABLED_LINE = "export const GENERIC_MODEL_MARKS = false"
GENERIC_MODEL_MARKS_ENABLED_LINE = "export const GENERIC_MODEL_MARKS = true"
GENERIC_MODEL_LICENSE_NOTE = (
    "First-party generic model marks generated for Azaris Community; covered by the repository LICENSE.\n"
    "No third-party brand artwork is included in this build.\n"
)

PROVIDER_MONOGRAMS = {
    "googleads": "GA",
    "googlecalendar": "GC",
    "googledocs": "GD",
    "googledrive": "DR",
    "googleforms": "GF",
    "googlemeet": "GM",
    "googlesheets": "GS",
}

MODEL_MONOGRAMS = {
    "claude": "CL",
    "deepseek": "DS",
    "gemini": "GE",
    "minimax": "MM",
    "mistral": "MI",
    "moonshot": "MO",
    "ollama": "OL",
    "openai": "OA",
    "openrouter": "OR",
    "qwen": "QW",
    "xai": "XA",
    "zai": "ZA",
}


def generic_provider_icon(filename):
    if not re.fullmatch(r"[a-z0-9]+(?:_[a-z0-9]+)*\.svg", filename):
        raise ValueError("Unexpected provider filename")
    stem = filename[:-4]
    words = stem.split("_")
    label = PROVIDER_MONOGRAMS.get(
        stem,
        (words[0][:2] if len(words) == 1 else words[0][0] + words[1][0]).upper(),
    )
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" data-azaris-generic="true">\n'
        '  <rect x="0.75" y="0.75" width="38.5" height="38.5" rx="9.25" '
        'fill="#eef2f7" stroke="#d0d9e6" stroke-width="1.5"/>\n'
        '  <text x="20" y="25" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" '
        f'font-size="14" font-weight="600" letter-spacing="0.02em" fill="#2c3a4f">{label}</text>\n</svg>\n'
    ).encode()


def generic_model_icon(filename):
    if not re.fullmatch(r"[a-z0-9]+(?:[-_][a-z0-9]+)*\.svg", filename):
        raise ValueError("Unexpected model mark filename")
    stem = filename[:-4].removesuffix("-color")
    words = [part for part in re.split(r"[-_]", stem) if part]
    label = MODEL_MONOGRAMS.get(
        stem,
        (words[0][:2] if len(words) == 1 else words[0][0] + words[1][0]).upper(),
    )
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" data-azaris-generic="true">\n'
        '  <rect x="0.75" y="0.75" width="22.5" height="22.5" rx="6" '
        'fill="#eef2f7" stroke="#d0d9e6" stroke-width="1.5"/>\n'
        '  <text x="12" y="15.7" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" '
        f'font-size="10.5" font-weight="700" fill="#2c3a4f">{label}</text>\n</svg>\n'
    ).encode()


def _replace_exact(path, old, new):
    if not path.is_file():
        raise ValueError(f"Expected file missing: {path.name}")
    text = path.read_text(encoding="utf-8")
    if (old == new or old not in text) and text.count(new) == 1:
        return  # Already exported.
    if text.count(old) != 1 or new in text:
        raise ValueError(f"Expected exactly one occurrence of {old!r} in {path.name}")
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


def substitute(root, *, generic_icons=False, modes=None):
    problems = logos.verify(root)
    if problems:
        raise ValueError("\n".join(problems))
    manifest = logos.load_manifest(root)
    removed = set()
    for entry in manifest["files"]:
        if generic_icons:
            if entry["status"] == "first-party-generic" and not entry.get("depicts_third_party_brand"):
                continue
        elif entry["status"] in ("licensed-upstream", "first-party-generic"):
            continue
        name = entry["file"]
        removed.add(entry["sha256"])
        raw = generic_provider_icon(name)
        (root / logos.PROVIDERS_DIR / name).write_bytes(raw)
        entry.clear()
        entry.update(
            file=name,
            bytes=len(raw),
            sha256=logos.sha256_bytes(raw),
            status="first-party-generic",
            match="first-party",
            license="Repository LICENSE",
            depicts_third_party_brand=False,
            trademark_cleared=False,
            note=(
                "Generic initials for the generic-icons distribution build."
                if generic_icons
                else "Generic initials for the distribution build."
            ),
        )
    if generic_icons:
        manifest["upstreams"] = {}
        lic_dir = root / logos.NOTICES_DIR / "licenses"
        if lic_dir.is_dir():
            for lic_file in sorted(lic_dir.iterdir()):
                if lic_file.is_file():
                    rel = lic_file.relative_to(root).as_posix()
                    lic_file.unlink()
                    if modes is not None:
                        modes.pop(rel, None)
            if not any(lic_dir.iterdir()):
                lic_dir.rmdir()
    (root / logos.MANIFEST_PATH).write_bytes((json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode())
    (root / logos.NOTICES_PATH).write_bytes(logos.render_notices(root, manifest).encode())
    info = logos.summary(root)
    if logos.verify(root) or info["unlicensed_third_party_count"]:
        raise ValueError("Review archive failed the provider notice check")
    if generic_icons and (info["third_party_brand_count"] or info["licensed_count"]):
        raise ValueError("Generic-icons archive still reports third-party provider brand artwork")
    return removed


def substitute_model_marks(root):
    model_dir = root / third_party.MODEL_MARKS
    svgs = sorted(p for p in model_dir.iterdir() if p.is_file() and p.suffix == ".svg") if model_dir.is_dir() else []
    if not svgs:
        raise ValueError(f"No model vendor SVGs found in {third_party.MODEL_MARKS}")
    removed = set()
    for svg_path in svgs:
        original = svg_path.read_bytes()
        icon = generic_model_icon(svg_path.name)
        if original != icon:
            removed.add(logos.sha256_bytes(original))
            svg_path.write_bytes(icon)
    (model_dir / "LICENSE.txt").write_text(GENERIC_MODEL_LICENSE_NOTE, encoding="utf-8")
    return removed


def disable_remote_logos(root, *, all_generic=False):
    """No logo comes from another server. all_generic also tells the app that every bundled icon is initials."""
    integration_icon = root / INTEGRATION_ICON_PATH
    _replace_exact(integration_icon, REMOTE_LOGO_ENABLED_LINE, REMOTE_LOGO_DISABLED_LINE)
    if all_generic:
        _replace_exact(integration_icon, GENERIC_ICONS_DISABLED_LINE, GENERIC_ICONS_ENABLED_LINE)
        _replace_exact(root / MODEL_MARK_PATH, GENERIC_MODEL_MARKS_DISABLED_LINE, GENERIC_MODEL_MARKS_ENABLED_LINE)
    for folder in ("apps/web/src", "apps/web/shared"):
        for path in sorted((root / folder).rglob("*")):
            if not path.is_file() or path.suffix not in (".ts", ".tsx") or ".test." in path.name:
                continue
            if "logos.composio.dev" in path.read_text(encoding="utf-8", errors="replace"):
                raise ValueError(f"Remote logo URL remains in {path.relative_to(root).as_posix()}")


def apply_generic_icons(root, modes=None):
    removed = substitute(root, generic_icons=True, modes=modes) | substitute_model_marks(root)
    disable_remote_logos(root, all_generic=True)
    return removed


def apply_public_icons(root):
    """Logos with a recorded license stay, and the license ships with them. Initials replace the rest."""
    if "MIT License" not in (root / third_party.MODEL_MARKS / "LICENSE.txt").read_text(encoding="utf-8"):
        raise ValueError(f"The license of the model marks is missing from {third_party.MODEL_MARKS}")
    removed = substitute(root)
    disable_remote_logos(root)
    return removed


def unpack(source, root):
    modes = {}
    seen = set()
    with ZipFile(source) as archive:
        for item in archive.infolist():
            if item.is_dir():
                continue
            name = item.filename
            if (any(p.casefold() in ("", ".", "..", ".git") for p in name.split("/"))
                    or "\\" in name or ":" in name or name.casefold() in seen
                    or stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG)):
                raise ValueError("Archive must contain unique regular source files only")
            seen.add(name.casefold())
            modes[name] = 0o755 if (item.external_attr >> 16) & 0o111 else 0o644
            archive.extract(item, root)
    return modes


def retarget_go_modules(root, old, new):
    """Rename every Go module under services/, and each import of one."""
    services = root / "services"
    for module in sorted(services.rglob("go.mod")):
        folder = module.parent.relative_to(root).as_posix()
        first = module.read_text(encoding="utf-8").splitlines()[0]
        if first not in ("module " + old + folder, "module " + new + folder):
            raise ValueError(f"Review the Go module path in {folder}/go.mod before exporting")
    # Imports, and -X flags in the Mac build scripts, spell the module path in full.
    for base, kinds in ((services, {".go", ".mod"}), (root / "apps/desktop/mac", {".mjs", ".cjs", ".js", ".ts", ".sh"})):
        for path in sorted(base.rglob("*")) if base.is_dir() else ():
            if path.is_file() and path.suffix in kinds:
                raw = path.read_bytes()
                changed = raw.replace((old + "services/").encode(), (new + "services/").encode())
                if changed != raw:
                    path.write_bytes(changed)
    for base in (services, root / "apps/desktop"):
        for path in sorted(base.rglob("*")) if base.is_dir() else ():
            if path.is_file() and old != new and (old + "services/").encode() in path.read_bytes():
                raise ValueError(f"{path.relative_to(root).as_posix()} still names the old Go module path")


def prepare_public_source(root, repo):
    """Retarget an extracted tree only. No remote lookup or publication."""
    slug = r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}"
    if not re.fullmatch(slug, repo) or repo.lower().endswith(".git"):
        raise ValueError("Expected a GitHub OWNER/REPO without a URL or .git suffix")
    module = root / "services/local/go.mod"
    first = module.read_text(encoding="utf-8").splitlines()[0]
    match = re.fullmatch(r"module github[.]com/(" + slug + ")/services/local", first)
    if not match:
        raise ValueError("Review the local Go module path before exporting")
    old, new = ("github.com/" + name + "/" for name in (match[1], repo))
    retarget_go_modules(root, old, new)
    for path, suffix in (
        (".github/pull_request_template.md", "blob/main/CONTRIBUTING.md"),
        (".github/ISSUE_TEMPLATE/config.yml", "blob/main/SECURITY.md"),
        ("apps/web/src/frame/issueDraft.ts", "issues/new"),
        ("apps/web/src/screens/channels/Channels.test.tsx", "issues/new"),
        ("apps/web/src/screens/settings/index.tsx", "blob/main/THIRD_PARTY_NOTICES.md"),
        ("apps/web/src/screens/settings/index.tsx", "tree/main/integrations/honcho"),
        ("integrations/honcho/README.md", "releases"),
        ("README.md", "releases/latest"),
    ):
        _replace_exact(root / path, old + suffix, new + suffix)
    _replace_exact(root / "README.md", "This repository is a private preview.",
                   "New here? Start with the [user guide](#user-guide).")
    readme_text = (root / "README.md").read_text(encoding="utf-8")
    if "private preview" in readme_text.casefold():
        raise ValueError("Exported README.md still contains private preview wording")
    for private_doc in ("docs/history-review.md", "docs/third-party-review.md", "docs/release.md"):
        if private_doc in readme_text:
            raise ValueError(f"Exported README.md points to private review doc: {private_doc}")
    _replace_exact(root / "docs/release.md", "Community is a private preview.",
                   "Source and desktop installers have separate release reviews.")
    for path in root.rglob("*"):
        if old != new and path.suffix in {".md", ".ts", ".tsx", ".cjs", ".mjs", ".yml", ".yaml", ".json", ".html"} and path.is_file():
            if old in path.read_text(encoding="utf-8", errors="replace"):
                raise ValueError(f"{path.relative_to(root)} still links to the private repository")


def build(destination, *, generic_icons=False, public_repo=None):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=ROOT)

    if git("status", "--porcelain"):
        raise ValueError("Commit or set aside pending changes before making a review archive")
    tree = git("rev-parse", "HEAD^{tree}").decode().strip()
    if b"160000 " in git("ls-tree", "-r", tree):
        raise ValueError("Submodules require separate review")
    # The installer workflow adds the unpacked tree to a new repository, so an
    # ignored file would vanish from the build even though it is tracked here.
    if git("-c", "core.excludesFile=/dev/null", "ls-files", "-z", "--cached", "--ignored", "--exclude-standard"):
        raise ValueError("A tracked file matches .gitignore. Rename it or change the rule before exporting")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        modes = unpack(io.BytesIO(git("archive", "--format=zip", tree)), root)
        if set(modes) != {name for name in git("ls-tree", "-rz", "--name-only", tree).decode().split("\0") if name}:
            raise ValueError("The archive leaves out tracked files. Check export-ignore in .gitattributes")
        if public_repo is not None:
            prepare_public_source(root, public_repo)
        model_replaced = 0
        if generic_icons:
            replaced = logos.summary(root)["third_party_brand_count"]
            model_dir = root / third_party.MODEL_MARKS
            before = {p: p.read_bytes() for p in model_dir.glob("*.svg")}
            removed = apply_generic_icons(root, modes=modes)
            model_replaced = sum(p.read_bytes() != raw for p, raw in before.items())
        else:
            replaced = logos.summary(root)["unlicensed_third_party_count"]
            removed = substitute(root) if public_repo is None else apply_public_icons(root)
        inv = third_party.inventory(root)
        if inv["mac"]["problems"]:
            raise ValueError("\n".join(inv["mac"]["problems"]))
        no_downloads = generic_icons or public_repo is not None
        if no_downloads and any(d["name"] == "logos.composio.dev" for d in inv["downloads"]):
            raise ValueError("The archive still references remote logo downloads")
        (root / third_party.NOTICES).write_bytes(third_party.render(inv).encode())
        # Fixed dates, modes and order. Do not retain the Git ZIP comment.
        result = io.BytesIO()
        with ZipFile(result, "w") as archive:
            for name, mode in sorted(modes.items()):
                raw = (root / name).read_bytes()
                if logos.sha256_bytes(raw) in removed:
                    raise ValueError("Removed artwork is duplicated in the source tree")
                info = ZipInfo("azaris-community/" + name)
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | mode) << 16
                archive.writestr(info, raw, compress_type=ZIP_DEFLATED)
        with destination.open("xb") as output:
            output.write(result.getbuffer())
        if generic_icons:
            print(
                f"Review only (generic icons). {len(modes)} files, {replaced} provider logo replacements, "
                f"{model_replaced} model mark replacements, remote logos disabled."
            )
        else:
            kept = logos.summary(root)["licensed_count"]
            print(f"Review only. {len(modes)} files, {replaced} provider logo replacements, {kept} licensed logos kept"
                  + (", remote logos disabled." if no_downloads else "."))
        print("SHA-256", logos.sha256_bytes(result.getvalue()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="New ZIP path outside the source tree")
    parser.add_argument(
        "--generic-icons",
        action="store_true",
        help="Replace all third-party provider and model brand artwork with neutral generic glyphs and disable Live remote logo loading",
    )
    parser.add_argument("--public-repo", metavar="OWNER/REPO",
                        help="Prepare a source ZIP with public project links for review. Logos with a recorded license stay, initials replace the rest. Never pushes.")
    args = parser.parse_args()
    try:
        build(args.destination, generic_icons=args.generic_icons, public_repo=args.public_repo)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
