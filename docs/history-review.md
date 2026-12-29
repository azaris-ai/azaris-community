# Private history review

Run this on a trusted, full checkout before changing repository visibility. Keep the review off stream. Run it again if the candidate commit or the refs change.

```sh
python3 -B scripts/review_history.py
python3 -B -m unittest scripts/test_review_history.py
```

The first command prints counts only. Exit 0 means the scan completed. It does **not** approve release. Exit 2 means the scan or report failed. A shallow clone, missing objects, unstable refs and refs that point to something other than a commit or a tag directly on a commit require investigation.

## Inspect evidence privately

On macOS or Linux, choose a trusted local directory outside any checkout. This example creates a new private directory in the system temporary directory. Never attach the report to a PR or CI job.

```sh
review_dir=$(mktemp -d)
python3 -B scripts/review_history.py --private-report "$review_dir/history.json"
```

Use a new absolute file path. The parent directory must belong to you and deny all group and other access. The tool creates a mode 0600 file and refuses to overwrite anything. The report contains commit and object IDs, ref names, and file paths. Those can be sensitive even though the report omits raw author details, file contents and message bodies. Delete your temporary copy after review. Keep any sign-off and necessary agreements in a separate access-controlled record.

1. Compare `head` and `refs` with the proposed publication, including branches and tags on the host. Investigate commits marked `reachable_from_head: false`. A file removed from the latest tree can still be exposed by earlier commits. Review `absent_from_head` and `unread`, including submodules, binary blobs and blobs larger than 4 MiB.
2. Review `findings`. Each entry identifies an object or commit, a scope and a rule. A line number counts from the start of the file or the message body. Inspect the indicated object privately with `git cat-file -p <object-id>`, substituting the validated hexadecimal ID. The report shows one example path and commit per distinct blob. Test addresses, service hostnames and public contacts can match. Check whether each is safe to expose. Use reserved example addresses for new fixtures when the provider allows it.
3. Look up raw attribution on the relevant commits or annotated tags privately. The report assigns temporary aliases to exact recorded name and address pairs. These can refer to the same person under different aliases or to several people sharing credentials. Check tagger and committer details, timestamps, authors, coauthor lines, unparsed trailers and message text for personal information. A GitHub noreply address can still identify a person.
4. For each original contribution, record the affected commit IDs, applicable rights or permission, source of that evidence, reviewer and unresolved questions. Compare `agreement_blob` with the [agreement](../CONTRIBUTING.md) in effect at submission. The field shows only whether a file of that name existed and its version. Verify actual acceptance, authority from employers where needed, and rights to use the work in paid Cloud separately. A sign-off, alias or agreement file alone establishes none of these. Check imports and third-party code independently.
5. Run the [release checklist](release.md), including the full-history secret scan. If sensitive material is found, follow the [security policy](../SECURITY.md). Resolve outstanding permissions and privacy findings before changing visibility.

## Coverage

Git reads only locally available objects reachable from HEAD and local refs, including remote-tracking refs. The command never fetches, edits history or checks out files. It does not cover uncommitted changes, dangling objects, reflogs, remote-only refs, hosted PR discussions, artifacts, release attachments, external Git LFS content or submodule histories. It does not query agreements held outside Git.

Text matching covers common credential and host-path patterns from preflight, likely non-example email addresses and selected private host suffixes. Binary detection is heuristic. File contents, author labels, free-form prose and names still need human review. Use this report alongside Gitleaks and the [third-party inventory](../THIRD_PARTY_NOTICES.md).
