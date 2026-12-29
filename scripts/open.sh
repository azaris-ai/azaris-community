#!/bin/sh
# Open the workspace that is running in your browser, signed in:
#
#   sh scripts/open.sh [live|app|local]
#
# live is `make live`, app is the one the desktop app runs, local is `make
# local`. Without a name it takes the first that runs. The link is printed too.
# On a server, over SSH or with BROWSER=none, it is only printed.
set -eu

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

command -v docker >/dev/null || fail "Install Docker Desktop, or another Docker engine with Compose, then try again."

running() {
    case $1 in
        live) docker ps -q --filter publish=3210 ;;
        app) docker ps -q --filter publish=3212 ;;
        # Another container publishes Local's port.
        local)
            for project in azaris-community-local azaris-community-desktop-local; do
                docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=desktop
            done ;;
        *) fail "Choose live, app or local." ;;
    esac
}

# `make live` asks first: both use port 3213.
if [ "${1:-}" = check ]; then
    [ -z "$(running app)" ] || fail "The workspace of the Azaris app is running, and only one Live workspace can run at a time.
To use that one in your browser, run make open.
To start this one instead, first choose Azaris > Stop Azaris on This Computer in the app."
    exit
fi

docker ps -q >/dev/null 2>&1 || fail "Start Docker, then try again."
id=
for name in ${1:-live app local}; do
    id=$(running "$name")
    id=${id%%[!0-9a-f]*} # the first
    [ -z "$id" ] || break
done
[ -n "$id" ] || fail "Azaris isn't running. Start it with make live, or open the desktop app."

case $name in
    live) port=3210 ;;
    app) port=3212 ;;
    local) port=3211 ;;
esac
url=http://127.0.0.1:$port/
# A link can be made before the server answers, and the browser asks only once.
# An image without curl (126, 127) is taken to be ready.
answers() { docker exec "$id" curl -qso /dev/null --max-time 5 "${url}api/hello" 2>/dev/null || [ $? -ge 126 ]; }
once=
# Replay has no sign-in.
if [ -z "$(docker ps -q --filter "id=$id" --filter label=com.docker.compose.service=replay)" ]; then
    tries=0
    until answers && link=$(docker exec "$id" azaris open-link 2>/dev/null); do
        tries=$((tries + 1))
        if [ "$tries" -ge 60 ]; then
            answers || fail "Azaris is starting but doesn't answer yet. Run make open again in a moment."
            docker exec "$id" azaris open-link >/dev/null || true # says why
            fail "Azaris could not make a sign-in link."
        fi
        sleep 1
    done
    code=${link##*/enter#}
    case $code in
        "$link"|''|*[!A-Za-z0-9_-]*) fail "The program on port $port isn't Azaris." ;;
    esac
    url=${url}enter#$code
    once=" It works once, within two minutes."
fi

browser() {
    [ "${BROWSER:-}" != none ] && [ -z "${SSH_CONNECTION:-}" ] || return 1
    case $(uname -s) in
        Darwin) open "$url" ;;
        Linux)
            [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null || return 1
            xdg-open "$url" & ;; # it can last as long as the browser
        MINGW*|MSYS*) MSYS2_ARG_CONV_EXCL='*' cmd.exe /d /c start "" "$url" ;;
        *) return 1 ;;
    esac >/dev/null 2>&1
}
if browser; then
    printf 'Azaris is opening in your browser. If it does not, open this link.%s\n%s\n' "$once" "$url"
else
    printf 'Open this link in your browser.%s\n%s\n' "$once" "$url"
fi
