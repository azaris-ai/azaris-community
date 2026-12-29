#!/usr/bin/env python3
"""Has every author of a pull request accepted the contributor agreement?

Runs on GitHub (.github/workflows/contributor-agreement.yml) and reports as the
check "Contributor agreement". Each author posts the statement in CONTRIBUTING.md
as a comment from their own account. Members of the project are left out.
"""
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MEMBERS = {"OWNER", "MEMBER"}


def words(text: str) -> str:
    return " ".join(re.sub(r"^\s*>\s?", "", text, flags=re.M).split()).lower()


def statement(root: Path = ROOT) -> str:
    text = (root / "CONTRIBUTING.md").read_text(encoding="utf-8")
    found = re.findall(r"^> (I agree to the .+)$", text, re.M)
    if len(found) != 1:
        raise SystemExit("CONTRIBUTING.md must quote the statement once.")
    return found[0]


def missing(pull: dict, commits: list, comments: list, asked: str) -> list[str]:
    """Who still has to agree. A commit without a GitHub account counts by its name."""
    opener = (pull.get("user") or {}).get("login")
    authors = {opener} | {(c.get("author") or {}).get("login") or "commit author " + c["commit"]["author"]["name"] for c in commits}
    agreed = {c["user"]["login"] for c in comments if c.get("user") and words(asked) in words(c.get("body") or "")}
    if pull.get("author_association") in MEMBERS:
        agreed.add(opener)
    agreed |= {c["user"]["login"] for c in comments if c.get("user") and c.get("author_association") in MEMBERS}
    return sorted(a for a in authors - agreed if a)


def call(path: str, data: dict | None = None):
    request = urllib.request.Request("https://api.github.com" + path, data=None if data is None else json.dumps(data).encode(), headers={
        "Authorization": "Bearer " + os.environ["GITHUB_TOKEN"], "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=30) as answer:
        return json.load(answer)


def every(path: str) -> list:
    out, page = [], 1
    while chunk := call(f"{path}?per_page=100&page={page}"):
        out += chunk
        page += 1
    return out


def main() -> int:
    repo, number = os.environ["GITHUB_REPOSITORY"], int(os.environ["PULL_REQUEST"])
    pull = call(f"/repos/{repo}/pulls/{number}")
    commits = every(f"/repos/{repo}/pulls/{number}/commits")
    left = missing(pull, commits, every(f"/repos/{repo}/issues/{number}/comments"), statement())
    # GitHub lists 250 commits at most.
    if pull["commits"] > len(commits):
        left.append("the authors of the commits GitHub doesn't list")
    call(f"/repos/{repo}/statuses/{pull['head']['sha']}", {
        "state": "failure" if left else "success", "context": "Contributor agreement",
        "description": ("Still to agree: " + ", ".join(left) if left else "Every author has agreed.")[:140],
        "target_url": f"https://github.com/{repo}/blob/main/CONTRIBUTING.md#recording-agreement"})
    print("Still to agree: " + ", ".join(left) if left else "Every author has agreed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
