// Package hostruntime is azarisd's side of the agent runtime on a hosting
// Mac: one Lima VM, one container per agent,
// each run by a guest systemd unit from that agent's current boot bundle, and
// an HTTP client for each agent's API over the Unix socket Lima forwards it to.
package hostruntime

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostbundle"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hosttunnel"
)

// Guest layout, on the VM's data disk (symlinked at /mnt/azaris):
//
//	/mnt/azaris/agents/<id>/boot/<rev>/  boot bundles (hostbundle layout)
//	/mnt/azaris/agents/<id>/boot/current → the bundle the agent boots from
//	/mnt/azaris/agents/<id>/slot         the agent's slot (its API port, its Mac socket)
//	/mnt/azaris/agents/<id>/data/        the agent home, mounted at the bundle's home mount
//	                                     (a former hosted profile's lives in its main
//	                                     agent's: <main>/data/profiles/<name>)
//	/mnt/azaris/trash/<id>-<time>/       homes of removed agents (kept, never deleted by us)
const (
	GuestRoot   = "/mnt/azaris"
	guestAgents = GuestRoot + "/agents"
	guestTrash  = GuestRoot + "/trash"
	guestLib    = "/usr/local/lib/azaris"
	guestStart  = guestLib + "/start.sh"
	guestFence  = guestLib + "/fence.sh"

	guestNerdctl = "/usr/local/bin/nerdctl"
	unitTmpl     = "azaris-agent@.service"
	// legacyUnit ran the one agent of an early test build. Setup removes it.
	legacyUnit = "azaris-host.service"
)

// agentIDRe is an agent id as it may appear in guest paths, unit names and
// container names: a lowercase UUID.
var agentIDRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// CheckAgentID refuses anything but a lowercase UUID.
func CheckAgentID(id string) error {
	if !agentIDRe.MatchString(id) {
		return fmt.Errorf("bad agent id %q", id)
	}
	return nil
}

func unitFor(id string) string { return "azaris-agent@" + id + ".service" }

// ContainerName is the agent's container in the VM.
func ContainerName(id string) string { return "azaris-" + id }

// startScript runs one agent's container from its current bundle. It is
// fixed (installed by azarisd, not shipped in bundles) so a bundle can only
// carry data: the image digest, env, staged files and the boot script that
// runs inside the container.
//
// Each agent has its own container on the default bridge network, so their
// ports never collide; only the API leaves, published on the VM's loopback
// at the agent's slot port, which the template forwards to the Mac.
//
// Inside the container: source env.sh, lay the staged files out at their
// guest paths, then run the boot script with /bin/sh. The bundle is bound
// read-only and copied, never bound at /tmp/azaris (the boot appends to files
// there).
var startScript = `#!/bin/sh
# Installed by azarisd. Runs one Azaris agent from its current boot bundle.
set -eu
ID="${1:-}"
case "$ID" in
  ""|*[!0123456789abcdef-]*) echo "azaris: bad agent id" >&2; exit 2 ;;
esac
A=` + guestAgents + `/$ID
# Lima mounts the data disk from its own boot scripts, after systemd starts
# units, so wait for it rather than letting systemd skip the agent.
i=0
while [ ! -f "$A/boot/current/manifest.json" ] || [ ! -f "$A/slot" ]; do
  i=$((i + 1))
  [ "$i" -lt 120 ] || { echo "azaris: no boot bundle for $ID (data disk not mounted?)" >&2; exit 1; }
  sleep 1
done
B=$(readlink -f "$A/boot/current")
IMAGE=$(head -n1 "$B/image")
SLOT=$(head -n1 "$A/slot")
case "$SLOT" in
  ""|*[!0123456789]*) echo "azaris: bad slot for $ID" >&2; exit 2 ;;
esac
HOME_MOUNT=$(sed -n 's/.*"home_mount": *"\([^"]*\)".*/\1/p' "$B/manifest.json")
[ -n "$HOME_MOUNT" ] || HOME_MOUNT=/opt/data
API_PORT=$(sed -n 's/.*"api_port": *\([0-9][0-9]*\).*/\1/p' "$B/manifest.json")
[ -n "$API_PORT" ] || API_PORT=8642
# A former hosted profile runs in profile mode over its main agent's home:
# its own folder there is its home, and the main agent's home sits beside
# it for the auth store they share.
HOME_OF=$(sed -n 's/.*"home_of": *"\([^"]*\)".*/\1/p' "$B/manifest.json")
PROFILE=$(sed -n 's/.*"profile": *"\([^"]*\)".*/\1/p' "$B/manifest.json")
if [ -n "$HOME_OF" ]; then
  case "$HOME_OF" in *[!0123456789abcdef-]*) echo "azaris: bad home_of for $ID" >&2; exit 2 ;; esac
  case "$PROFILE" in ""|*[!0123456789abcdefghijklmnopqrstuvwxyz]*) echo "azaris: bad profile for $ID" >&2; exit 2 ;; esac
  SHARED=` + guestAgents + `/$HOME_OF/data
  i=0
  while [ ! -d "$SHARED/profiles/$PROFILE" ]; do
    i=$((i + 1))
    [ "$i" -lt 120 ] || { echo "azaris: $ID's folder isn't in $HOME_OF's home" >&2; exit 1; }
    sleep 1
  done
  MOUNTS="-v $SHARED/profiles/$PROFILE:$HOME_MOUNT -v $SHARED:` + hostbundle.SharedHomeMount + `"
else
  mkdir -p "$A/data"
  MOUNTS="-v $A/data:$HOME_MOUNT"
fi
case "$HOME_MOUNT" in *[!A-Za-z0-9/_.-]*) echo "azaris: bad home mount for $ID" >&2; exit 2 ;; esac
# An agent that could reach the owner's services on the Mac doesn't start.
` + guestFence + ` || { echo "azaris: not starting $ID: the Mac isn't walled off from agents" >&2; exit 1; }
/usr/local/bin/nerdctl rm -f "azaris-$ID" >/dev/null 2>&1 || true
# A runaway job meets this container's limit before it fills the VM: the
# kernel kills the biggest process inside it, and the VM, its other containers
# and the ports to the Mac stay up. No swap past it: thrashing takes the ports
# down. The VM keeps 1 GiB for itself.
MEM_KB=$(sed -n 's/^MemTotal: *\([0-9][0-9]*\) kB$/\1/p' "${AZARIS_MEMINFO:-/proc/meminfo}" 2>/dev/null || true)
MEM_MB=$(( ${MEM_KB:-0} / 1024 - 1024 ))
[ "$MEM_MB" -ge 2048 ] || MEM_MB=2048
# $MOUNTS is unquoted on purpose: its words are checked above.
# SYS_PTRACE: root in the container inspects its own processes, as in the
# cloud, where the profile launcher and stop find a hosted profile's gateway
# (running as hermes) by its environ. It reaches nothing outside the
# container's PID namespace.
exec /usr/local/bin/nerdctl run --rm --init --pull=never --cap-add SYS_PTRACE --name "azaris-$ID" \
  --memory "${MEM_MB}m" --memory-swap "${MEM_MB}m" \
` + publishFlags() + `  $MOUNTS -v "$B":/azaris/bundle:ro \
  --entrypoint /bin/sh "$IMAGE" -c 'set -a; . /azaris/bundle/env.sh; set +a; cp -R /azaris/bundle/files/. /; exec /bin/sh /azaris/bundle/boot.sh'
`

// publishFlags publishes each of AgentPorts on the VM's loopback at its
// GuestPort for the slot in $SLOT (the API at the bundle's $API_PORT).
func publishFlags() string {
	var b strings.Builder
	for i, p := range AgentPorts {
		inner := strconv.Itoa(p)
		if p == APIPort {
			inner = "$API_PORT"
		}
		fmt.Fprintf(&b, "  -p \"127.0.0.1:$((%d + SLOT * 10 + %d)):%s\" \\\n", SlotBase, i, inner)
	}
	return b.String()
}

// fenceScript walls the Mac off from the agents' containers. In Lima's
// user-mode network the gateway (hosttunnel.MacHostAddr) is the Mac's own
// 127.0.0.1: the app's live view and Terminal-tab shell listen
// there, and so does whatever else the owner runs on localhost. A container
// may reach it for Agent Chrome's DevTools relay (hosttunnel.CDPPort) and
// for DNS, which Lima answers on the gateway itself; nothing else.
//
// The rules sit in the raw table's PREROUTING: containers' packets cross it
// before any of CNI's chains (which CNI rewrites as containers come and go),
// and the guest's own traffic (OUTPUT) never does. iptables-restore
// --noflush refills the chain in one commit, so re-running it never leaves
// a running agent a gap. iptables is whichever backend the image picked, as
// CNI's is (and a DROP in either backend drops).
var fenceScript = `#!/bin/sh
# Installed by azarisd. Lets the agents' containers reach the Mac only for
# Agent Chrome's DevTools relay and DNS.
set -eu
fail() { echo "azaris: can't wall the Mac off from agents: $1 failed" >&2; exit 1; }
/usr/sbin/iptables-restore --noflush -w <<'RULES' || fail iptables-restore
*raw
:AZARIS-HOST - [0:0]
-A AZARIS-HOST -p tcp -m tcp --dport ` + strconv.Itoa(hosttunnel.CDPPort) + ` -j RETURN
-A AZARIS-HOST -p udp -m udp --dport 53 -j RETURN
-A AZARIS-HOST -p tcp -m tcp --dport 53 -j RETURN
-A AZARIS-HOST -j DROP
COMMIT
RULES
/usr/sbin/iptables -w -t raw -C PREROUTING -d ` + hosttunnel.MacHostAddr + `/32 -j AZARIS-HOST 2>/dev/null ||
  /usr/sbin/iptables -w -t raw -I PREROUTING 1 -d ` + hosttunnel.MacHostAddr + `/32 -j AZARIS-HOST ||
  fail iptables
`

// unitFile supervises one agent's container (instance = agent id): systemd
// restarts it with backoff (no start limit, and no ConditionPathExists: a
// condition checked before the data disk mounts skips the unit for good),
// and the VM's own LaunchDaemon (not azarisd) keeps the VM up, so neither a
// daemon crash nor a daemon update touches a running agent.
const unitFile = `[Unit]
Description=Azaris agent %i
Requires=containerd.service
After=containerd.service network-online.target
Wants=network-online.target
# Never give up: nobody is there to restart it by hand.
StartLimitIntervalSec=0

[Service]
ExecStart=` + guestStart + ` %i
ExecStop=/usr/local/bin/nerdctl stop -t 60 azaris-%i
Restart=always
RestartSec=5
TimeoutStopSec=90

[Install]
WantedBy=multi-user.target
`

// installGuestScript lays down the start and fence scripts and the unit
// template, points /mnt/azaris at the data disk Lima mounted and removes
// legacyUnit. Last it fences the containers already
// running: rules don't survive a VM reboot, so start.sh fences again before
// every container it starts. Temp files carry the shell's PID: a start can
// run this while an install does. dataDisk is the Lima disk name.
func installGuestScript(dataDisk string) string {
	return `set -eu
mkdir -p ` + guestLib + `
cat > ` + guestFence + `.new.$$ <<'AZARIS_FENCE'
` + fenceScript + `AZARIS_FENCE
chmod 0755 ` + guestFence + `.new.$$ && mv ` + guestFence + `.new.$$ ` + guestFence + `
cat > ` + guestStart + `.new.$$ <<'AZARIS_START'
` + startScript + `AZARIS_START
chmod 0755 ` + guestStart + `.new.$$ && mv ` + guestStart + `.new.$$ ` + guestStart + `
cat > /etc/systemd/system/` + unitTmpl + `.new.$$ <<'AZARIS_UNIT'
` + unitFile + `AZARIS_UNIT
mv /etc/systemd/system/` + unitTmpl + `.new.$$ /etc/systemd/system/` + unitTmpl + `
if [ -f /etc/systemd/system/` + legacyUnit + ` ]; then
  systemctl disable --now ` + legacyUnit + ` >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/` + legacyUnit + `
fi
ln -sfn /mnt/lima-` + dataDisk + ` ` + GuestRoot + `
mkdir -p ` + guestAgents + ` ` + guestTrash + `
systemctl daemon-reload
` + guestFence + `
`
}

// activateScript extracts one agent's bundle tar from stdin into its boot
// dir, records its slot, flips current to rev atomically and (re)starts its
// unit. id, rev and slot are checked by the caller.
func activateScript(id, rev string, slot int) string {
	a := guestAgents + "/" + id
	return extractBundleStep(a, rev) +
		`printf '%s\n' ` + strconv.Itoa(slot) + ` > ` + a + `/slot.new && mv ` + a + `/slot.new ` + a + `/slot
` + flipCurrentStep(a, rev) + `systemctl enable ` + unitFor(id) + ` >/dev/null 2>&1
systemctl restart ` + unitFor(id) + `
`
}

// stageScript is activateScript less the slot and the restart: the bundle
// becomes the one the agent's next start boots from, and the container
// running now carries on. id and rev are checked by the caller.
func stageScript(id, rev string) string {
	a := guestAgents + "/" + id
	return extractBundleStep(a, rev) + flipCurrentStep(a, rev)
}

func extractBundleStep(a, rev string) string {
	return `set -eu
mkdir -p ` + a + `/boot ` + a + `/data
tar -x --no-same-owner -C ` + a + `/boot
[ -f ` + a + `/boot/` + rev + `/manifest.json ]
`
}

func flipCurrentStep(a, rev string) string {
	return `ln -sfn ` + rev + ` ` + a + `/boot/current.new
mv -T ` + a + `/boot/current.new ` + a + `/boot/current
sync
`
}

// importScript replaces agent id's home with the archive whose URL and
// SHA-256 arrive on stdin (one per line: nothing from them reaches the shell
// as code). The agent is stopped first; a home already there moves to the
// trash, never deleted. tar keeps the archive's numeric owners: the
// container runs the same image as the machine the home came from.
func importScript(id string) string {
	a := guestAgents + "/" + id
	return `set -eu
read -r URL
read -r SHA
case "$SHA" in *[!0123456789abcdef]*|"") echo "bad sha256" >&2; exit 2 ;; esac
systemctl stop ` + unitFor(id) + ` >/dev/null 2>&1 || true
mkdir -p ` + a + ` ` + guestTrash + `
T=` + a + `/import.tgz
rm -f "$T" "$T.part"
curl -fsSL --retry 3 --retry-delay 2 -o "$T.part" "$URL"
mv "$T.part" "$T"
echo "$SHA  $T" | sha256sum -c - >/dev/null
rm -rf ` + a + `/data.new
mkdir -p ` + a + `/data.new
tar -xzf "$T" --numeric-owner -C ` + a + `/data.new
if [ -d ` + a + `/data ] && [ -n "$(ls -A ` + a + `/data)" ]; then
  mv ` + a + `/data ` + guestTrash + `/` + id + `-before-import-$(date -u +%Y%m%dT%H%M%SZ)
fi
rm -rf ` + a + `/data
mv ` + a + `/data.new ` + a + `/data
rm -f "$T"
sync
`
}

// removeScript stops an agent and disables its unit. With erase, its home
// moves to the trash on the data disk (still recoverable from the VM); its
// bundles go either way. Without erase the home stays where it was, so the
// same agent installed again picks up where it left off.
func removeScript(id string, erase bool) string {
	a := guestAgents + "/" + id
	s := `set -eu
systemctl disable --now ` + unitFor(id) + ` >/dev/null 2>&1 || true
/usr/local/bin/nerdctl rm -f ` + ContainerName(id) + ` >/dev/null 2>&1 || true
rm -rf ` + a + `/boot ` + a + `/slot
`
	if erase {
		s += `if [ -d ` + a + ` ]; then
  mkdir -p ` + guestTrash + `
  mv ` + a + ` ` + guestTrash + `/` + id + `-$(date -u +%Y%m%dT%H%M%SZ)
fi
`
	}
	return s
}

// How a pull is watched: containerd (which does the downloading and the
// unpacking) writes well over pullMinBytes in pullStall unless it is stuck.
const (
	pullStall    = 60        // seconds without progress before a pull is stopped
	pullMinBytes = 512 << 10 // what counts as progress; an idle containerd writes a few KB a minute
	pullTries    = 5         // starts, each picking up what the last one finished
)

// pullScript pulls image, a ref imageRe matched, with guestNerdctl. Downloads
// in the VM can freeze for good with their connection still open, and nothing
// in nerdctl or containerd gives up on one. A slow download is left alone.
// The watching is done in the guest because closing limactl leaves this
// script running: one still at work is waited for (the lock), and it always
// ends by itself. A pull from a build without the lock never may, so it is
// stopped.
func pullScript(nerdctl, image string, stall int) string {
	return `exec 9>/run/azaris-pull.lock
flock 9
pkill -KILL -f '^` + nerdctl + ` pull ' || true
err=$(mktemp)
trap 'rm -f "$err"' EXIT
written() {
  w=$(awk '/^wchar:/ {print $2}' "/proc/$(pidof -s containerd)/io" 2>/dev/null)
  echo "${w:-0}"
}
try=1
while :; do
  ` + nerdctl + ` pull --quiet '` + image + `' >/dev/null 2>"$err" 9>&- &
  pid=$!
  last=$(written) idle=0 stalled=
  while kill -0 "$pid" 2>/dev/null; do
    sleep 1 9>&-
    now=$(written)
    if [ "$now" -lt "$last" ] || [ $((now - last)) -ge ` + strconv.Itoa(pullMinBytes) + ` ]; then
      last=$now idle=0
      continue
    fi
    idle=$((idle + 1))
    if [ "$idle" -ge ` + strconv.Itoa(stall) + ` ]; then
      stalled=1
      kill -KILL "$pid" 2>/dev/null
      break
    fi
  done
  rc=0
  wait "$pid" 2>/dev/null || rc=$?
  if [ "$rc" = 0 ]; then
    # A pull that sits in the guest's page cache is lost to a power cut or a
    # killed VM, leaving an image whose files read back empty.
    sync
    exit
  fi
  if [ -z "$stalled" ]; then
    cat "$err" >&2
    exit "$rc"
  fi
  if [ "$try" -ge ` + strconv.Itoa(pullTries) + ` ]; then
    echo "the image download stopped moving $try times" >&2
    exit 1
  fi
  try=$((try + 1))
done
`
}
