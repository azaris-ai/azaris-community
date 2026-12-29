// Command azarisd runs an owner's agents on their own Mac. It ships inside the
// official Azaris app (Contents/Resources/host/azarisd) and has two roles:
//
//	azarisd          the supervisor: the LaunchDaemon ai.azaris.host.daemon
//	                 (registered by the app through SMAppService), root. It
//	                 sets the Mac up (hostinstall.Setup) and keeps the daemon
//	                 below running, and does nothing else.
//	azarisd serve    the daemon: runs as the hidden _azarishost account,
//	                 drives the VM and the agents in it, and serves the local
//	                 IPC that the app talks to, with every caller
//	                 verified by audit token, code signature and Electron fuses.
//
// The VM itself has its own LaunchDaemon (ai.azaris.host.vm), so neither
// role crashing or updating stops a running agent.
package main

import (
	"os"
)

// build is the app's version, stamped by its build (-ldflags "-X main.build=…").
var build = "dev"

// limaSum is the SHA-256 of the MANIFEST of the Lima shipped with this
// build, stamped the same way (apps/desktop/mac/scripts/build-host.mjs). Without it the
// supervisor installs no Lima.
var limaSum string

func main() {
	if len(os.Args) > 1 && os.Args[1] == "serve" {
		serveMain(os.Args[2:])
		return
	}
	superviseMain(os.Args[1:])
}
