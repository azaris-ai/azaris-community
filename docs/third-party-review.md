# Third-party license text review

This is a record of past checks, mostly from December 20, 2026 against the 0.6.3 preview. Each holds for the version it names. The [current inventory](../THIRD_PARTY_NOTICES.md) describes this one. This file records technical comparisons. License terms remain unchanged. See the open items for questions that need legal review.

## Packages kept in this repository

`scripts/preflight.py` accepts these two files with exactly these checksums and no other archive.

| File | License | SHA-256 | Compared with |
| --- | --- | --- | --- |
| `apps/web/vendor/xlsx-0.20.3.tgz` | Apache-2.0, text in the package | `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8` | `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` on December 23, 2026. Identical. SheetJS publishes this release only there, not on npm. |
| `apps/desktop/vendor/lazy-val-1.0.5-azaris.1.tgz` | Azaris Community | `83d0db038127bab33e64eb44e5fe1a37586cea4c0b7c3602344c495df97ac02d` | The folder beside it. `apps/desktop/test/lazy-val.test.cjs` repeats the comparison. |

## License texts

Each text in this project was compared with the copy its publisher serves.

| File | Compared with | Result |
| --- | --- | --- |
| `LICENSE`, Apache part (from the line `Apache License` to the end) | `https://www.apache.org/licenses/LICENSE-2.0.txt` | Identical |
| `LICENSE`, Commons Clause part | `https://commonsclause.com/`, License Condition v1.0 | Same wording. The three fields are filled in as Azaris Community, Apache License Version 2.0 and Azaris LLC. |
| `integrations/honcho/LICENSE` | Honcho `LICENSE` at revision `bd6163d9e323d41b45742aa56d9bc206e7177611` | Identical, SHA-256 `8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef` |
| `integrations/honcho/LICENSE` | `https://www.gnu.org/licenses/agpl-3.0.txt` | Same text. One sentence in the closing "How to Apply" appendix wraps at a different word. |
| `apps/web/public/composio-LICENSE.txt` | Composio `LICENSE` at revision `26158917c90e837307fa084db0065c54b7b4cf9d` | Identical |
| `apps/desktop/notices/mac/imsg-LICENSE.txt` | `LICENSE` in `openclaw/imsg` | Identical, SHA-256 `14293556b79940745123d0160c71d27ed0e9fe9b8a848093f3ed78f4853caafe`. MIT. Two files under `apps/desktop/mac` adapt its message decoding and credit it. |
| `apps/web/public/hermes-LICENSE.txt` | Hermes Agent `LICENSE` in the pinned Live image, for the thinking sound adapted from Hermes Desktop | MIT part identical. The note after it covers Google sign-in clients only |
| `apps/web/public/model-vendors/LICENSE.txt`, MIT part | `LICENSE` in `lobehub/lobe-icons` | Identical. The npm package `@lobehub/icons-static-svg` 1.107.0 declares MIT and ships no license file of its own. |

The lines above the Commons Clause in `LICENSE` are Azaris wording, not part of either published text. They were not reviewed here.

All but one of the license links in `THIRD_PARTY_NOTICES.md` loaded. The NSIS page refuses automated requests and needs a check in a browser. The pgvector, Rust and tiktoken links point at a moving branch, not at the pinned version.

## Honcho source

The archive that `sh scripts/local-memory.sh source` writes was compared file by file with the upstream archive (SHA-256 `d80514fb3acdb73437fef1342a2d99a8fe52f45300f50ab0cbff9acb5c0ff2b0`). Of 912 files, three differ and two are added. These are the five files that `integrations/honcho/README.md` lists. Nothing is removed.

Repeat the check with the following commands.

```sh
python3 scripts/check_honcho_source.py
sh scripts/local-memory.sh source > honcho-source.tar.gz
curl -fsSL https://codeload.github.com/plastic-labs/honcho/tar.gz/bd6163d9e323d41b45742aa56d9bc206e7177611 -o honcho-upstream.tar.gz
python3 scripts/check_honcho_source.py --archive honcho-source.tar.gz --upstream honcho-upstream.tar.gz
```

The first command needs no network. It fails when the license copy, the change note, the patch or the helper stop matching the pins in `scripts/local-memory.sh`.

Honcho's repository states AGPL-3.0 in its `LICENSE` and README. Its root `pyproject.toml` has no license field, and no upstream file says "or later". Parts of the upstream tree declare other licenses. `integrations/honcho/README.md` now lists them.

## Public source candidate

The `--public-repo` export keeps the 89 integration logos and the model logos that have a recorded license, with the license texts and the source of each file beside them. The 57 integration logos without one become initials. The app requests no logo from another server. A license for a file gives no right to the brand it shows, so counsel should still confirm that showing these marks is fine.

## Generic-icon source candidate

The generic-icon ZIP built from the 0.6.3 preview was unpacked and compared with the tracked files.

- 476 files, no Git data and no symbolic links.
- 145 of 147 integration icons and all 12 model icons are a rounded square with one or two letters. None holds a path, an embedded image or a link. `custom_mcp.svg` and `email.svg` are unchanged utility icons.
- `REMOTE_LOGO_BASE` is `undefined` in `apps/web/src/IntegrationIcon.tsx`, so the web app has no logo host to request.
- The two upstream icon license files are absent, and the icon notices report no third-party artwork.
- Other differences from the tracked files are limited to the regenerated notices, `ModelMark.tsx` and Windows line endings in `Start Azaris.cmd`.

## Mac app inputs

`scripts/third_party.py --check` also covers the Mac app source under `apps/desktop/mac` and every Go module under `services/`. It lists a part only once its source is in the checkout, and fails on anything it cannot name. None of the steps below uses the network.

| Input | Where the list comes from | What fails |
| --- | --- | --- |
| npm code inside the Mac scripts | esbuild metafiles, recorded in `scripts/mac_bundle.json` | An input outside the lockfile or tracked source, a module left outside the bundle, a script esbuild did not write, a page or image that is not a copy of a tracked file, another bundler |
| Go modules | Every `go.mod` under `services/` | A version with no entry in `scripts/bundled_components.json`, a `replace` line, a missing `go.sum`, a `vendor` folder, a Go version before 1.17, a linked library that macOS does not include, a `go.work` or a `go.mod` outside `services/` |
| Lima | The version and SHA-256 in the build script that downloads it | Any other version or checksum, two pins in one script, and any other download in `apps/desktop/mac/scripts`, the `package.json` scripts or a build script under `services/` |
| Swift helper | Files under `apps/desktop/mac/native` | An import outside the reviewed Apple frameworks, a package manifest, a prebuilt library, Swift or Objective-C files anywhere else |
| Adapted code | Credits in source comments, plus names that identify the adapted code | A project missing from `ADAPTED` in `scripts/mac_components.py`, a removed credit, license terms with no project named, a missing license text |

The Mac build follows three rules for this to work. `make check-mac` tests them:

- It sets esbuild's `absWorkingDir` to `apps/desktop` and writes its output to `apps/desktop/dist/mac`.
- It saves the metafile of each `build()` call as a JSON file in `apps/desktop/dist/mac-meta`. That folder is not packaged.
- `prepare.mjs` builds the Mac scripts before it runs `scripts/desktop_notices.py`. That step compares the finished build with the reviewed list and stops on any difference.

`apps/chrome-extension` contains no npm code. Its lockfile holds build and test tools only, and the inventory lists a gap if that changes.

After changing a dependency, build the Mac scripts with `node apps/desktop/mac/scripts/build.mjs`, then run:

```sh
python3 scripts/third_party.py --record-bundle
python3 scripts/third_party.py --record-go
python3 scripts/third_party.py --record-lima lima-2.2.0-Darwin-arm64.tar.gz 2.2.0
python3 scripts/third_party.py --write
```

Run only the lines for parts you changed. `--record-go` and `--record-lima` read license files from the Go module cache and store the license they recognize with a checksum of the text. An official Apple silicon build stops if a text is missing or has changed.

Checked on December 22, 2026 from packages on the build machine:

| Part | Evidence | Result |
| --- | --- | --- |
| `github.com/coder/websocket` 1.8.14 | License file in the module | ISC |
| `github.com/google/uuid` 1.6.0 | License file in the module | BSD-3-Clause |
| `github.com/hashicorp/yamux` 0.1.2 | License file in the module | MPL-2.0. The notices link to its unchanged source. |
| Lima 2.2.0 | License file in the pinned archive | Apache-2.0. The archive has no `NOTICE` file. |
| Go modules inside Lima 2.2.0 | Build records in `limactl` and the Linux guest agent, license files in the Go module cache | 94 modules, all with a recorded license: MIT, BSD-2-Clause, BSD-3-Clause and Apache-2.0, plus one with Unicode data terms and one under MPL-2.0. The notices link to the MPL-2.0 module's unchanged source. |

The first three modules are the direct and only dependencies of `services/azarisd`, the Mac hosting daemon. `apps/desktop/mac/scripts/build-host.mjs` pins Lima, builds the daemon and downloads the modules listed in `scripts/bundled_components.json`, so their license texts are in the module cache before the app is packaged. To record a new Lima version, first download its modules the same way.

## Private reference checks

`scripts/preflight.py` refuses Apple team and notary identifiers, release upload scripts and commands, paths to private design documents, internal hostnames, links to the private repository and Sentry DSNs. It checks the copy in Git as well as the one on disk, so a fix counts only once it is staged. Archives, and text files that are not UTF-8, are refused because their contents cannot be checked. If the app must contact a listed host or check a signing identity, name each file and the reason in `scripts/preflight_allow.json`:

```json
{
  "fly_hosts": [{"host": "tunnel.example.com", "paths": ["services/example/tunnel.go"], "reason": "Tunnel for hosted agents"}],
  "signing_identity": [{"paths": ["services/example/peer.go"], "reason": "Accepts calls from the signed app only"}]
}
```

No script can recognize a customer's name. Keep a list of such names, one per line, outside the checkout. Pass it with `--private-words FILE` or set `AZARIS_PRIVATE_WORDS`. `Two Words` also matches `two-words`, `two_words` and `twoWords`. Names of five letters or more are found inside longer camelCase names too. Results show the line of the list that matched, not the name.

## Open items

- The `pdfjs-dist` 6.3.289 legacy build contains `core-js`, whose license text is not in that package. The Mac notices now carry it (`apps/desktop/notices/mac/core-js-LICENSE.txt`).
- Review copyright attribution for `integrations/honcho/local_selection.py`, trademark use, the AGPL network provisions, and model and tokenizer data terms with counsel.
- Keep a copy of the exported Honcho source beside each release. Its generation depends on the pinned GitHub revision. Rebuild the companion archive and installers after editing the Honcho note.
