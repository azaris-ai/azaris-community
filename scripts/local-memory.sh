#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Azaris LLC. The Commons Clause does not apply to this file, which
# builds and runs Honcho (AGPL).
# Build pinned Honcho with both tokenizer caches available offline.
set -eu
cd "$(dirname "$0")/.."
umask 077
revision=bd6163d9e323d41b45742aa56d9bc206e7177611
image=azaris-local-honcho:bd6163d9e323-selection4
prepare_honcho() {
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    curl -fsSL "https://codeload.github.com/plastic-labs/honcho/tar.gz/$revision" -o "$tmp/src.tar.gz"
    digest=$(openssl dgst -sha256 -r "$tmp/src.tar.gz")
    [ "${digest%% *}" = d80514fb3acdb73437fef1342a2d99a8fe52f45300f50ab0cbff9acb5c0ff2b0 ] || exit 1
    tar -xzf "$tmp/src.tar.gz" --strip-components=1 -C "$tmp"
    rm "$tmp/src.tar.gz"
    cmp "$tmp/LICENSE" integrations/honcho/LICENSE
    # The verified Honcho source uses these two multi-platform base images.
    python_base=python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7
    uv_base=ghcr.io/astral-sh/uv:0.9.24@sha256:816fdce3387ed2142e37d2e56e1b1b97ccc1ea87731ba199dc8a25c04e4997c5
    sed -e "s|^FROM python:3.13-slim-bookworm$|FROM $python_base|" \
        -e "s|^COPY --from=ghcr.io/astral-sh/uv:0.9.24 |COPY --from=$uv_base |" \
        "$tmp/Dockerfile" > "$tmp/Dockerfile.pinned"
    grep -Fx "FROM $python_base" "$tmp/Dockerfile.pinned" >/dev/null
    grep -F "COPY --from=$uv_base " "$tmp/Dockerfile.pinned" >/dev/null
    mv "$tmp/Dockerfile.pinned" "$tmp/Dockerfile"
    patch -d "$tmp" -p1 < integrations/honcho/selection.patch >&2
    cp integrations/honcho/local_selection.py "$tmp/src/deriver/"
    cp integrations/honcho/README.md "$tmp/AZARIS-CHANGES.md"
    cat >> "$tmp/Dockerfile" <<'DOCKER'

ENV TIKTOKEN_CACHE_DIR=/app/tiktoken-cache
RUN python -c "import tiktoken; [tiktoken.get_encoding(e) for e in ('cl100k_base','o200k_base')]"
DOCKER
}

# Export exactly the modified build inputs, without starting Docker, loading
# local settings, or accessing any workspace or credentials.
if [ "${1:-}" = source ]; then
    prepare_honcho
    # Do not include upstream's documentation analytics key. The service
    # build ignores this directory.
    sed '/"apiKey":/d' "$tmp/docs/docs.json" > "$tmp/docs/docs.json.clean"
    mv "$tmp/docs/docs.json.clean" "$tmp/docs/docs.json"
    COPYFILE_DISABLE=1 tar -czf - -C "$tmp" .
    exit
fi
case ${DOCKER_HOST:-} in
    ''|unix://*|npipe://*) ;;
    *) echo "Select a local Docker engine." >&2; exit 1 ;;
esac
case $(docker context inspect --format '{{(index .Endpoints "docker").Host}}') in
    unix://*|npipe://*) ;;
    *) echo "Select a local Docker context." >&2; exit 1 ;;
esac
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES COMPOSE_REMOVE_ORPHANS LOCAL_DB_PASSWORD LOCAL_HONCHO_SECRET
state_dir=${AZARIS_LOCAL_STATE_DIR:-.local}
mkdir -p "$state_dir"
credentials="$state_dir/memory.env"
if [ ! -e "$credentials" ]; then
    db=$(openssl rand -hex 32)
    jwt=$(openssl rand -hex 32)
    (set -C; printf 'LOCAL_DB_PASSWORD=%s\nLOCAL_HONCHO_SECRET=%s\n' "$db" "$jwt" >"$credentials")
fi
compose() {
    if [ "$native" = yes ]; then
        docker compose --env-file "$credentials" -f compose.local.yaml -f compose.local-mac.yaml "$@"
    else
        docker compose --env-file "$credentials" -f compose.local.yaml "$@"
    fi
}
# Refuse other weights than the tested ones: a remote alias, a model retagged
# here, or one the registry has replaced since.
tested() {
    awk '
        $1=="llama3.2:3b" && $2=="a80c4f17acd5" {chat=1}
        $1=="nomic-embed-text:latest" && $2=="0a109f422b47" {embed=1}
        END {exit !(chat && embed)}
    '
}
native=no
if [ "${1:-}" = stop ]; then
    compose down
    exit
fi
if ! docker image inspect "$image" >/dev/null 2>&1; then
    prepare_honcho
    docker build -t "$image" "$tmp"
fi
if [ "${1:-}" = mac ]; then
    native=yes
    export OLLAMA_HOST=http://127.0.0.1:11434
    ollama list >/dev/null || { echo "Start Ollama on this Mac first." >&2; exit 1; }
    for model in llama3.2:3b nomic-embed-text; do
        ollama show "$model" >/dev/null 2>&1 || ollama pull "$model"
    done
    ollama list | tested || { echo "Local Ollama model IDs differ from the tested weights. Use make local." >&2; exit 1; }
elif ! compose exec -T ollama ollama show llama3.2:3b >/dev/null 2>&1 ||
   ! compose exec -T ollama ollama show nomic-embed-text >/dev/null 2>&1; then
    compose run --rm --no-deps download
fi
if [ "$native" = no ]; then
    # Before anything uses them.
    compose up -d --wait ollama
    compose exec -T ollama ollama list | tested || {
        compose stop ollama
        echo "The downloaded models are not the tested ones, so Local stays off." >&2
        exit 1
    }
fi
compose up --build -d --wait
echo "Azaris Local is running."
sh scripts/open.sh local
