"""Collect actual license texts from the desktop build inputs."""
from __future__ import annotations

from pathlib import Path
import shutil
import sys

import mac_components
from third_party import NOTICES, ROOT, collect_texts, inventory, render, tracked


def bundle(destination: Path, go_root: Path, official: bool, target: tuple[str, str] | None = None) -> None:
    system, machine = target or mac_components.build_machine()
    inv = inventory()
    problems = list(inv["mac"]["problems"])
    # The Mac build runs before this step. Compare what it bundled with the reviewed list.
    if system == "darwin" and (inv["mac"]["bundles"] or (ROOT / mac_components.OUT).exists()):
        problems += mac_components.check_bundle(ROOT, tracked(ROOT))
    if problems:
        sys.exit("\n".join(problems))
    if (ROOT / NOTICES).read_text(encoding="utf-8") != render(inv):
        sys.exit("Refresh the third-party inventory before packaging.")
    electron = ROOT / "apps/desktop/node_modules/electron/dist"
    if (electron / "version").read_text().strip().lstrip("v") != inv["electron"]["version"]:
        sys.exit("Electron notices do not match the locked version.")
    if official and inv["assets"]["provider_logos"]:
        evidence = inv["assets"]["provider_evidence"]
        if not evidence or evidence["unlicensed_third_party_count"]:
            sys.exit("Unresolved provider artwork. Build from a reviewed source candidate with replacements.")
    text, missing = collect_texts(ROOT, inv)
    # Agents run on Apple silicon only, so only that app carries the hosting programs.
    extra, absent = mac_components.program_texts(ROOT, inv["mac"], hosting=(system, machine) == ("darwin", "arm64"))
    missing += absent
    if missing:
        warning = "Missing installed license texts for " + ", ".join(missing)
        if official:
            sys.exit(warning)
        print("Private preview only.", warning, file=sys.stderr)
        text = warning + "\n\n" + text
    go_license = go_root / "LICENSE"
    # Homebrew puts the toolchain in libexec and its notice one level up.
    if not go_license.is_file() and go_root.name == "libexec":
        go_license = go_root.parent / "LICENSE"
    if not go_license.is_file() or "The Go Authors" not in go_license.read_text(encoding="utf-8"):
        sys.exit("Cannot find the Go license for this toolchain.")
    destination.mkdir()
    for src, name in [(ROOT / NOTICES, NOTICES), (go_license, "Go-LICENSE.txt"),
                      (electron / "LICENSE", "Electron-LICENSE.txt"),
                      (electron / "LICENSES.chromium.html", "LICENSES.chromium.html")]:
        shutil.copyfile(src, destination / name)
    if inv["root_license"]:
        shutil.copyfile(ROOT / inv["root_license"], destination / "Azaris-LICENSE.txt")
        shutil.copyfile(ROOT / "TRADEMARKS.md", destination / "TRADEMARKS.md")
        for name in ("LICENSE", "README.md"):
            shutil.copyfile(ROOT / "integrations/honcho" / name, destination / ("Honcho-" + name))
    for name, content in {"npm-licenses.txt": text, **extra}.items():
        (destination / name).write_text(content, encoding="utf-8")


if __name__ == "__main__":
    bundle(Path(sys.argv[1]), Path(sys.argv[2]), "--official" in sys.argv[3:])
