#!/bin/sh
# Replay only. The Live project and its volume are never touched.
set -eu
cd "$(dirname "$0")" || exit 1
url=http://127.0.0.1:3210

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

command -v curl >/dev/null || fail "Install curl to check the local app."
command -v docker >/dev/null || fail "Install Docker Desktop with Compose, then try again."
case ${DOCKER_HOST:-} in
    ''|unix://*|npipe://*) ;;
    *) fail "Choose a local Docker engine to run Replay." ;;
esac
endpoint=$(docker context inspect --format '{{(index .Endpoints "docker").Host}}' 2>/dev/null) ||
    fail "Check your Docker context and try again."
case "$endpoint" in
    unix://*|npipe://*) ;;
    *) fail "Choose a local Docker context to run Replay." ;;
esac
docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 ||
    fail "Start Docker Desktop or the local Docker engine and try again."
docker compose version >/dev/null 2>&1 || fail "Install Docker Compose v2 and try again."

# Use this checkout's explicit replay configuration, even from a developer shell.
unset COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PROJECT_NAME COMPOSE_REMOVE_ORPHANS
export COMPOSE_DISABLE_ENV_FILE=1
compose() { docker compose -f compose.yaml "$@"; }

# Go's status encoder writes sorted keys, then a newline. Fail closed on
# redirects, Live, or any unexpected response. Never print another app's data.
probe() {
    response=$(curl -q --silent --noproxy '*' --connect-timeout 1 --max-time 2 \
        --max-filesize 1024 --write-out '%{http_code}' "$url/api/status") || return "$?"
    [ "$response" = '{"configured":false,"connected":true,"managed":false,"mode":"replay"}
200' ] || fail "Port 3210 is serving something other than the expected Replay workspace. Stop it before launching Replay."
}

probe_result=0
probe || probe_result=$?
if [ "$probe_result" -eq 7 ]; then
    printf '%s\n' "Starting Azaris Replay. The first build may take several minutes."
    compose up --build --detach --no-deps --no-recreate replay ||
        fail "Replay could not start. Check the Docker build output and port 3210."
    attempts=0
    until probe; do
        attempts=$((attempts + 1))
        [ "$attempts" -lt 30 ] || fail "Replay did not become ready. Check docker compose logs replay."
        sleep 1
    done
elif [ "$probe_result" -ne 0 ]; then
    fail "Could not verify port 3210. Check for another service before trying again."
fi

[ "$(compose port replay 3210 2>/dev/null)" = "127.0.0.1:3210" ] ||
    fail "This checkout's Replay container is not serving port 3210. No browser was opened."
printf 'Azaris Replay is ready at %s\n' "$url"
case "$(uname -s)" in
    Darwin) open "$url" ;;
    Linux) xdg-open "$url" ;;
    MINGW*|MSYS*) MSYS2_ARG_CONV_EXCL='*' cmd.exe /d /c start "" "$url" ;;
    *) exit 0 ;;
esac || printf 'Open %s in your browser.\n' "$url"
