#!/usr/bin/env python3
"""Type-check, lint and test the Mac app source, and compile its Swift helper.

Also vets and tests services/azarisd, the Mac hosting program. Does nothing until
one of those folders exists. Once apps/desktop/mac does, a missing config or
tool fails the check instead of skipping it. Needs macOS, Xcode's command-line
tools and npm --prefix apps/desktop ci. Starts no app and signs nothing.
"""
from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TARGETS = ("arm64-apple-macos12.0", "x86_64-apple-macos12.0")


def steps(root: Path, tmp: Path) -> tuple[list[tuple[Path, list[str]]], list[str]]:
    """Commands to run, each with its folder, and what is missing."""
    desktop = root / "apps/desktop"
    mac = desktop / "mac"
    run: list[tuple[Path, list[str]]] = []
    missing: list[str] = []

    def tool(name: str, *args: str) -> None:
        path = desktop / "node_modules/.bin" / name
        if not path.exists():
            missing.append(f"{name} is not installed. Run npm --prefix apps/desktop ci.")
        run.append((mac, [str(path), *args]))

    if (root / "services/azarisd/go.mod").is_file():
        go = [(root / "services/azarisd", ["go", "vet", "./..."]), (root / "services/azarisd", ["go", "test", "./..."])]
    else:
        go = []
    if not mac.is_dir():
        return go, [] if go else ["services/azarisd/go.mod is missing"]
    has_source = (mac / "src").is_dir()
    helpers = sorted({p.parent for p in (mac / "native").rglob("*.swift")})
    if not has_source and not helpers:
        missing.append("apps/desktop/mac has neither src nor a Swift helper")
    if has_source:
        configs = sorted(mac.glob("tsconfig*.json"))
        for name, found in (("tsconfig.json", configs), ("eslint.config.mjs", list(mac.glob("eslint.config.*"))),
                            ("vitest.config.mts", list(mac.glob("vitest.config.*")))):
            if not found:
                missing.append(f"apps/desktop/mac/{name} is missing")
        for config in configs:
            tool("tsc", "-p", config.name, "--noEmit")
        tool("eslint", ".")
        tool("vitest", "run")
    for number, helper in enumerate(helpers):
        sources = [str(p) for p in sorted(helper.glob("*.swift"))]
        for target in TARGETS:
            run.append((mac, ["swiftc", "-O", "-target", target, "-o", str(tmp / f"helper-{number}-{target}"), *sources]))
    plists = sorted(str(p) for p in (mac / "resources").rglob("*.plist"))
    if plists:
        run.append((mac, ["plutil", "-lint", *plists]))
    if (mac / "scripts/build.mjs").is_file():
        run.append((desktop, ["node", "mac/scripts/build.mjs"]))
        run.append((root, [sys.executable, "-B", "scripts/third_party.py", "--check-bundle"]))
    elif has_source:
        print("apps/desktop/mac/scripts/build.mjs is not here yet, so no build or bundle check runs.")
    return run + go, missing


def main(root: Path = ROOT, platform: str = sys.platform, call=subprocess.call) -> int:
    if not any((root / folder).is_dir() for folder in ("apps/desktop/mac", "services/azarisd")):
        print("No Mac source in this checkout. Nothing to check.")
        return 0
    if platform != "darwin":
        print("The Mac source needs a Mac to check.", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory() as tmp:
        run, missing = steps(root, Path(tmp))
        if missing:
            print("\n".join(missing), file=sys.stderr)
            return 1
        for folder, command in run:
            print("+", Path(command[0]).name, *(a if len(a) < 60 else Path(a).name for a in command[1:]), flush=True)
            if call(command, cwd=folder):
                return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
