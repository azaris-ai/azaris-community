package hostinstall

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"
)

const limactl220 = "/Library/Application Support/Azaris Host/lima/2.2.0/bin/limactl"

func withoutComments(s string) string {
	var out strings.Builder
	for line := range strings.Lines(s) {
		if c := strings.TrimSpace(line); !strings.HasPrefix(c, "#") || strings.HasPrefix(c, "#!") {
			out.WriteString(line)
		}
	}
	return out.String()
}

// Every hosting Mac already has these names and paths. The app, its uninstall
// and Azaris Cloud's instructions use them too.
func TestNamesAreUnchanged(t *testing.T) {
	l := DefaultLayout()
	const root = "/Library/Application Support/Azaris Host"
	for got, want := range map[string]string{
		l.Root: root, l.Logs: "/Library/Logs/Azaris Host", l.Plist: "/Library/LaunchDaemons/ai.azaris.host.vm.plist",
		l.LimaDir("2.2.0"): root + "/lima/2.2.0", l.Template(): root + "/azaris-vm.lima.yaml", l.VMScript(): root + "/vm-run.sh",
		l.Socket(): root + "/run/azarisd.sock", l.SetupStatus(): root + "/setup.json", l.VMHome(): root + "/vm",
		l.LimaHome(): root + "/vm/lima", l.Bundles(): root + "/vm/bundles", l.State(): root + "/vm/state.json",
		l.VMLog(): "/Library/Logs/Azaris Host/vm.log", ServiceUser: "_azarishost", VMLabel: "ai.azaris.host.vm",
		DaemonLabel: "ai.azaris.host.daemon", Instance: "azaris-vm", DataDisk: "azaris-data",
	} {
		if got != want {
			t.Errorf("%s, want %s", got, want)
		}
	}
}

// A change to either one stops and restarts the VM, with every agent in it, on
// each hosting Mac that updates. Comments in the script are free to change.
func TestVMScriptIsUnchanged(t *testing.T) {
	l := DefaultLayout()
	script := withoutComments(vmScript(l, limactl220, l.Template(), 100, 12))
	if got, want := fmt.Sprintf("%x", sha256.Sum256([]byte(script))), "1694fa36904faa264d50492802e420ca4fcf439cfae6aa1a34a6737b24625d00"; got != want {
		t.Errorf("VM script's SHA-256 is %s, want %s:\n%s", got, want, script)
	}
	if got, want := fmt.Sprintf("%x", sha256.Sum256([]byte(vmPlist(l)))), "a36b6c779c12d025541c03ec735114a455dc2c9cedcf9a26424e509c7655f9d4"; got != want {
		t.Errorf("VM plist's SHA-256 is %s, want %s:\n%s", got, want, vmPlist(l))
	}
}

func TestShellCommandsKeepsEverythingButComments(t *testing.T) {
	l := DefaultLayout()
	script := vmScript(l, limactl220, l.Template(), 100, 12)
	if got := shellCommands([]byte(script)); string(got) != withoutComments(script) || !bytes.HasPrefix(got, []byte("#!/bin/sh\nset -eu\n")) {
		t.Errorf("got:\n%s", got)
	}
	if got := shellCommands([]byte("a # b\n  # c\nd\n#!x\ne")); string(got) != "a # b\nd\n#!x\ne" {
		t.Errorf("got %q", got)
	}
}
