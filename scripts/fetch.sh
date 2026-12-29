#!/bin/sh
# Downloads for the image builds. A download that hangs is stopped and asked
# for again, so that one bad connection can't hold a build. What has arrived is
# kept between tries, and the last one leaves a slow line plenty of time.
#
#   fetch.sh retry <command>...
#   fetch.sh packages <Debian package>...
set -eu

limits='120 300 600 3600'
retry() {
    for limit in $limits; do
        timeout -k 10 "$limit" "$@" && return 0
        echo "That didn't finish. Trying again." >&2
        sleep 2
    done
    return 1
}

# A slow download can be silent for long. The app takes silence for a hang.
(while sleep 300; do echo "Still downloading."; done) &
trap "kill $! 2> /dev/null || true" EXIT

what=$1
shift
case $what in
    retry) retry "$@" ;;
    packages)
        export DEBIAN_FRONTEND=noninteractive
        # These are small, and a line to Debian that hangs is no rare thing.
        limits='30 120 600 3600'
        quick="-o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o Acquire::Retries=2"
        retry apt-get update $quick -o APT::Update::Error-Mode=any
        retry apt-get install -y --no-install-recommends --download-only $quick "$@"
        # Everything is here now, and this must not be cut off halfway.
        apt-get install -y --no-install-recommends --no-download "$@"
        rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb ;;
    *) exit 2 ;;
esac
