"""Reproduce the offline directory from a reviewed Composio source revision."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
REVISION = "26158917c90e837307fa084db0065c54b7b4cf9d"
SOURCE = f"https://raw.githubusercontent.com/ComposioHQ/composio/{REVISION}/"
DATA = "docs/public/data/toolkits-list.json"
DATA_HASH = "20cbd07e6969ad08d2797a3fa39f5ec0a728f5e241f0a9887618ee1491a7ac5b"
TOOLS = "docs/public/data/toolkits.json"
TOOLS_HASH = "a84bc41511ce1b9eaf62f0a28bf5774f3ec22a2ac3c63d863cac16d843c7f0da"
LICENSE_HASH = "558da505ef85e06792d746b50b03845a7af36ac75eb2eb94d388cda598c6e9f9"
CATALOG = ROOT / "apps/web/src/composio-toolkits.txt"
APP_TOOLS = ROOT / "services/local/apps_composio_tools.txt"
NOTICE = ROOT / "apps/web/public/composio-LICENSE.txt"


def fetch(path, expected, limit=4_000_000):
    with urlopen(SOURCE + path, timeout=60) as response:
        data = response.read(limit + 1)
    if len(data) > limit or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Unexpected Composio {path}. Review the revision and hashes.")
    return data


def directory(data):
    slugs = sorted({row["slug"] for row in json.loads(data)
                    if re.fullmatch(r"[a-z0-9_]{1,96}", row["slug"])} - {"composio", "github"})
    if not {"gmail", "slack", "notion", "googlecalendar"}.issubset(slugs):
        raise ValueError("Unexpected Composio directory")
    return ("\n".join(slugs) + "\n").encode()


def app_tools(data):
    """One line per app, with tabs between: its name at Composio, what people
    call it, and its tools without the first name in front. Left out are names
    the approval rules can't read, and Composio's own tools."""
    lines = []
    for row in json.loads(data):
        kit = row["slug"].lower()
        prefix = kit.upper() + "_"
        names = sorted({tool["slug"][len(prefix):] for tool in row["tools"]
                        if tool["slug"].startswith(prefix) and not prefix.startswith("COMPOSIO_")
                        and re.fullmatch(r"[A-Z0-9]+(_[A-Z0-9]+)+", tool["slug"])})
        if re.fullmatch(r"[a-z0-9_]{1,96}", kit) and names:
            lines.append("\t".join([kit, " ".join(row["name"].split()), " ".join(names)]))
    if len(lines) < 2000:
        raise ValueError("Unexpected Composio tools")
    return ("\n".join(sorted(lines)) + "\n").encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Compare against upstream without writing")
    args = parser.parse_args()
    catalog = directory(fetch(DATA, DATA_HASH))
    license_text = fetch("LICENSE", LICENSE_HASH)
    tools = app_tools(fetch(TOOLS, TOOLS_HASH, 80_000_000))
    for path, data in ((CATALOG, catalog), (APP_TOOLS, tools), (NOTICE, license_text)):
        if args.check:
            if path.read_bytes() != data:
                raise SystemExit(f"Stale {path.name}")
        else:
            path.write_bytes(data)
    print(f"Verified {len(catalog.splitlines())} toolkit identifiers, the tools of {len(tools.splitlines())} apps and the upstream license")


if __name__ == "__main__":
    main()
