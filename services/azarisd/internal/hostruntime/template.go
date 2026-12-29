package hostruntime

import (
	"fmt"
	"strings"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hosttunnel"
)

// Agent slots: each agent on the Mac gets a slot n (1..MaxSlots). Its
// container publishes each of AgentPorts on the VM's loopback at
// GuestPort(n, port), and the VM forwards that to the Mac-side Unix socket
// <instance dir>/sock/agent-<n>-<port>.sock (PortForwardsExpr). Local has
// no agent cap, so MaxSlots is the most agents one Mac runs. A VM keeps the
// forwards it was created with until its job next starts it (hostinstall's
// vmScript sets the current ones), so raising MaxSlots restarts the VM once.
const (
	SlotBase = 10000
	MaxSlots = 64
)

// AgentPorts are the container ports the platform reaches on a Mac agent,
// the same as in the cloud: the API, the file server, the terminal, the speech
// worker, the Teams and WhatsApp Cloud adapters, and the port mux that
// reaches the hosted profiles' API ports a main agent runs
// (hosttunnel.MuxPort). A slot has room for 10.
var AgentPorts = []int{8642, 9379, 9378, 8765, 3978, 8090, hosttunnel.MuxPort}

// APIPort is the agent API's port inside the container.
const APIPort = 8642

// GuestPort is where slot's container publishes port on the VM's loopback
// (0 if port isn't one of AgentPorts).
func GuestPort(slot, port int) int {
	for i, p := range AgentPorts {
		if p == port {
			return SlotBase + slot*10 + i
		}
	}
	return 0
}

// VMConfig sizes the hosting VM.
type VMConfig struct {
	CPUs      int
	MemoryGiB int
	// DiskGiB is the VM's root disk (images live here).
	DiskGiB int
	// DataDisk is the Lima disk holding /mnt/azaris (agent homes, bundles).
	DataDisk string
}

// SizeVM picks the VM's size from the Mac's: three quarters of its memory
// (6–24 GiB) and half its cores (2–8). The Mac keeps the rest for the owner
// and for Agent Chrome, which runs on the Mac, not in the VM. Half is too
// little: one agent's heavy job can fill a 16 GiB Mac's 8 GiB VM and take every
// agent down with it. A VM takes a new size at its next start (hostinstall's
// vmScript sets it).
func SizeVM(hostMemBytes uint64, hostCPUs int, dataDisk string) VMConfig {
	mem := int(hostMemBytes>>30) * 3 / 4
	mem = max(6, min(mem, 24))
	cpus := max(2, min(hostCPUs/2, 8))
	return VMConfig{CPUs: cpus, MemoryGiB: mem, DiskGiB: 60, DataDisk: dataDisk}
}

// DataDiskGiB is the size the data disk is created with (raw, sparse on
// APFS: it only takes what the agents write), on a Mac with room for it.
const DataDiskGiB = 100

// DataDiskGiBFor sizes a new data disk for a Mac whose disk is macDiskTotal
// bytes: a quarter of it, 40–100 GiB. Sparse disks grow into the Mac's
// free space, and a 160 GiB ceiling (60 root + 100 data) would let the VM fill
// a 256 GB Mac: its disks then fail writes and every agent stops. Unknown (0)
// keeps DataDiskGiB. Only a new disk takes it.
func DataDiskGiBFor(macDiskTotal uint64) int {
	if macDiskTotal == 0 {
		return DataDiskGiB
	}
	return max(40, min(int(macDiskTotal>>30)/4, DataDiskGiB))
}

// portForwards are the VM's portForwards rules in order (Lima uses the
// first that matches): the agent slots, then the ignores for everything
// else. Each is a JSON object, which is both a YAML flow mapping (the
// template) and a yq literal (PortForwardsExpr).
func portForwards() (slots, ignores []string) {
	for n := 1; n <= MaxSlots; n++ {
		for _, p := range AgentPorts {
			slots = append(slots, fmt.Sprintf(`{"guestIP": "127.0.0.1", "guestPort": %d, "hostSocket": "{{.Dir}}/sock/agent-%d-%d.sock"}`, GuestPort(n, p), n, p))
		}
	}
	ignores = []string{
		`{"guestPortRange": [1, 65535], "guestIP": "127.0.0.1", "proto": "any", "ignore": true}`,
		`{"guestPortRange": [1, 65535], "guestIP": "0.0.0.0", "guestIPMustBeZero": false, "proto": "any", "ignore": true}`,
	}
	return slots, ignores
}

// PortForwardsExpr is a yq expression (limactl edit --set) giving a VM the
// template's portForwards, one rule per line.
func PortForwardsExpr() string {
	slots, ignores := portForwards()
	return ".portForwards = [\n" + strings.Join(append(slots, ignores...), ",\n") + "\n]"
}

// VMSettingsExpr is PortForwardsExpr plus the VM's memory: what an existing
// VM is brought up to at each start. limactl 2.2.0 applies both and changes
// nothing when they already match.
func VMSettingsExpr(memoryGiB int) string {
	return PortForwardsExpr() + fmt.Sprintf(" | .memory = \"%dGiB\"", memoryGiB)
}

// RenderTemplate is the Lima template the hosting VM is created from.
// Nothing from the Mac is mounted into it, and the only ports that leave it
// are the agent slots, each to a Unix socket (never a TCP port on the Mac).
func RenderTemplate(c VMConfig) (string, error) {
	if err := CheckDiskName(c.DataDisk); err != nil {
		return "", err
	}
	if c.CPUs < 1 || c.MemoryGiB < 1 || c.DiskGiB < 10 {
		return "", fmt.Errorf("bad VM size %+v", c)
	}
	slots, ignores := portForwards()
	list := func(rules []string) string {
		var b strings.Builder
		for _, r := range rules {
			b.WriteString("- " + r + "\n")
		}
		return b.String()
	}
	return fmt.Sprintf(`# Azaris hosting VM. Rendered by azarisd; edits are overwritten.
minimumLimaVersion: 2.0.0
base:
- template:_images/ubuntu-24.04
vmType: vz
arch: aarch64
cpus: %d
memory: %dGiB
disk: %dGiB
# Nothing from the Mac is visible in the VM.
mounts: []
ssh:
  loadDotSSHPubKeys: false
containerd:
  system: true
  user: false
additionalDisks:
- name: %s
  format: true
  fsType: ext4
portForwards:
# Agent slots: guest loopback port -> Unix socket on the Mac.
%s# Everything else stays inside the VM: Lima's built-in fallback would
# otherwise forward every guest loopback port (containerd's streaming
# server included) to the Mac's 127.0.0.1.
%sprovision:
- mode: system
  script: |
    #!/bin/sh
    set -eu
    if [ ! -f /swapfile ]; then
      fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
      echo '/swapfile none swap sw 0 0' >> /etc/fstab
    fi
`, c.CPUs, c.MemoryGiB, c.DiskGiB, c.DataDisk, list(slots), list(ignores)), nil
}
