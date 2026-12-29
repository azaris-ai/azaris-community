// Package hostinstall is the one privileged part of hosting on a Mac:
// azarisd's root supervisor uses it to create the hidden _azarishost account,
// the Azaris Host folders, a root-owned copy of Lima and the VM's
// LaunchDaemon. Everything after that (the VM, the agents, the IPC) runs as
// _azarishost: Lima refuses to run as root, and nothing that parses agent
// bundles or tunnel traffic should.
//
// Every step is idempotent and safe to repeat at each daemon start, which is
// also how an install repairs itself.
package hostinstall

import "path/filepath"

// Names fixed on every hosting Mac.
const (
	DefaultRoot = "/Library/Application Support/Azaris Host"
	LogDir      = "/Library/Logs/Azaris Host"
	ServiceUser = "_azarishost"
	// VMLabel is the VM's LaunchDaemon. It is separate from the daemon's
	// (DaemonLabel, registered by the app through SMAppService) so a
	// daemon crash or update never stops a running agent.
	VMLabel     = "ai.azaris.host.vm"
	DaemonLabel = "ai.azaris.host.daemon"
	VMPlistPath = "/Library/LaunchDaemons/" + VMLabel + ".plist"
	Instance    = "azaris-vm"
	DataDisk    = "azaris-data"
)

// Layout is where a hosting Mac keeps things, under Root:
//
//	lima/<version>/        root-owned copy of the Lima that ships in the app
//	azaris-vm.lima.yaml    the VM template (RenderTemplate)
//	vm-run.sh              the VM job's program
//	setup.json             the supervisor's last result
//	run/                   azarisd.sock; _azarishost's own folder, so root never writes in it
//	vm/                    _azarishost's home (0700): LIMA_HOME, bundles, state
type Layout struct {
	Root string
	// Logs is the log folder; Plist is where the VM job's plist goes. Both
	// are fixed system paths on a real Mac (DefaultLayout); tests move them.
	Logs  string
	Plist string
}

// DefaultLayout is a real hosting Mac's.
func DefaultLayout() Layout { return Layout{Root: DefaultRoot, Logs: LogDir, Plist: VMPlistPath} }

func (l Layout) LimaDir(version string) string { return filepath.Join(l.Root, "lima", version) }
func (l Layout) Template() string              { return filepath.Join(l.Root, "azaris-vm.lima.yaml") }
func (l Layout) VMScript() string              { return filepath.Join(l.Root, "vm-run.sh") }
func (l Layout) RunDir() string                { return filepath.Join(l.Root, "run") }
func (l Layout) Socket() string                { return filepath.Join(l.RunDir(), "azarisd.sock") }
func (l Layout) SetupStatus() string           { return filepath.Join(l.Root, "setup.json") }
func (l Layout) VMHome() string                { return filepath.Join(l.Root, "vm") }
func (l Layout) LimaHome() string              { return filepath.Join(l.VMHome(), "lima") }
func (l Layout) Bundles() string               { return filepath.Join(l.VMHome(), "bundles") }
func (l Layout) State() string                 { return filepath.Join(l.VMHome(), "state.json") }
func (l Layout) VMLog() string                 { return filepath.Join(l.Logs, "vm.log") }
