# Local memory changes for Honcho

This is about Local mode. Live runs the same Honcho revision [as published](../../docs/long-term-memory.md#source), without these changes.

The files in this directory are separate from the Azaris Community license. The Commons Clause does not apply here.

- [Honcho](https://github.com/plastic-labs/honcho/tree/bd6163d9e323d41b45742aa56d9bc206e7177611) ships under the [GNU Affero General Public License version 3](LICENSE). This directory includes the license from that revision.
- On December 17, 2026, Azaris modified the derivation step to select sentences from user messages. `selection.patch` contains the changes to Honcho's `src/deriver/deriver.py` and is distributed under the upstream AGPLv3 terms. The accompanying `local_selection.py` is AGPL-3.0-or-later as marked. That choice covers this one file. Upstream Honcho is under version 3.
- The desktop runtime contains the patch and helper source. `scripts/local-memory.sh` fetches the pinned upstream archive, checks its digest and applies both changes locally. The base Honcho source is a separate download.

Copyright in Honcho stays with its authors. Copyright 2026 Azaris LLC in the changes. Both come without a warranty.

## If other people use it over a network

Local is made for one person on their own computer. If you let others use it, section 13 of the AGPL asks you to offer them the source of the modified Honcho, free of charge and where they can see it. **Settings → Account** links here. Each [Community release](https://github.com/azaris-ai/azaris-community/releases) has that source as `honcho-source.tar.gz`. If you change Honcho further, offer your own version. If you pass on a built image, publish the source that belongs to it beside it.

## Files changed from upstream

Every other file matches upstream revision `bd6163d9e323d41b45742aa56d9bc206e7177611`.

| File | Change | Date |
| --- | --- | --- |
| `src/deriver/deriver.py` | Modified by `selection.patch` | December 17, 2026 |
| `src/deriver/local_selection.py` | Added | December 17, 2026 |
| `Dockerfile` | Modified: base images pinned by digest, tokenizer caches preloaded | December 20, 2026 |
| `docs/docs.json` | Modified in the exported archive only: analytics key line removed | December 20, 2026 |
| `AZARIS-CHANGES.md` | Added to the image and the exported archive: a copy of this note | December 20, 2026 |

The upstream archive is `https://codeload.github.com/plastic-labs/honcho/tar.gz/bd6163d9e323d41b45742aa56d9bc206e7177611` with SHA-256 `d80514fb3acdb73437fef1342a2d99a8fe52f45300f50ab0cbff9acb5c0ff2b0`.

The AGPLv3 file covers the Honcho service. The upstream tree also carries parts that declare other licenses in their own metadata: `sdks/python` and `sdks/typescript` (Apache-2.0), `honcho-cli` (MIT), `docs` (ISC), `examples/langgraph/typescript` (MIT) and `examples/crewai/python` (AGPL-3.0-or-later, with its own license file). Azaris does not build those parts. They stay in the exported archive as upstream published them, apart from the line removed from `docs/docs.json`.

## Inspect the modified source

On December 20, 2026, Azaris pinned the Python and uv images in the upstream Dockerfile. The build also preloads the two tokenizer caches so Local can run offline. The upstream license stays in the source tree.

From the Community project root, run the following command with an internet connection and the same command-line tools used to set up Local.

```sh
sh scripts/local-memory.sh source > honcho-source.tar.gz
```

Check that the command succeeded before using the archive. It verifies the upstream download and license, applies the same changes used to build Local and adds this note as `AZARIS-CHANGES.md`. The exported copy omits the upstream documentation site’s analytics key. The command does not start Docker or read workspace data. Extract into a new empty folder. To build the modified service, run `docker build -t azaris-local-honcho:bd6163d9e323-selection4 .` there. The image build fetches its dependencies. Use Community's Compose files to run the service with its database and model.

To confirm that an exported archive contains only the changes listed above, download the upstream archive and run the following command.

```sh
python3 scripts/check_honcho_source.py --archive honcho-source.tar.gz --upstream honcho-upstream.tar.gz
```
