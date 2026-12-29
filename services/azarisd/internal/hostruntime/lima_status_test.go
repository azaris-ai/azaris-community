package hostruntime

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// fakeLimactl is a limactl that answers `list` the way Lima 2.2.0 does once
// the VM's config carries every slot's port forwards: --json dies on its
// 64 KiB line cap, --format prints what it's asked for.
const fakeLimactl = `#!/bin/sh
[ "$1" = list ] || exit 2
case "$2" in
--json) echo 'level=fatal msg="bufio.Scanner: token too long"' >&2; exit 1 ;;
--format) [ "$3" = '{{.Name}} {{.Status}}' ] || exit 3; printf '%s' "$FAKE_LIST" ;;
*) exit 4 ;;
esac
`

func fakeLima(t *testing.T, list string) Lima {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "limactl")
	if err := os.WriteFile(bin, []byte(fakeLimactl), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FAKE_LIST", list)
	return Lima{Limactl: bin, Home: t.TempDir(), Instance: "azaris-vm"}
}

// Status must read a VM whose config is too big for `limactl list --json`, or
// setup waits on a VM that is already running.
func TestStatusReadsTheVMPastListJSONsLineCap(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		list string
		want VMStatus
	}{
		{"other Stopped\nazaris-vm Running\n", VMRunning},
		{"azaris-vm Stopped\n", VMStopped},
		{"azaris-vm Broken\n", VMStatus("Broken")},
		{"azaris-vm-old Running\n", VMMissing},
		{"", VMMissing},
	} {
		st, err := fakeLima(t, tc.list).Status(ctx)
		if err != nil || st != tc.want {
			t.Errorf("list %q: Status = %q, %v; want %q", tc.list, st, err, tc.want)
		}
	}
}

// TestStatusWithRealLimactl runs the real limactl against the VM config
// azarisd renders, all slots' forwards included. Opt-in (it needs Lima):
//
//	LIMACTL=~/.azaris-dev/lima-2.2.0/bin/limactl go test -run RealLimactl ./internal/hostruntime/
func TestStatusWithRealLimactl(t *testing.T) {
	limactl := os.Getenv("LIMACTL")
	if limactl == "" {
		t.Skip("set LIMACTL to a real limactl")
	}
	// Short: Lima refuses forward sockets past UNIX_PATH_MAX, and a refused
	// config lists without the forwards this test is about.
	home, err := os.MkdirTemp("/tmp", "lh")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(home) })
	y, err := RenderTemplate(SizeVM(16<<30, 10, "azaris-data"))
	if err != nil {
		t.Fatal(err)
	}
	tmpl := filepath.Join(home, "azaris-vm.lima.yaml")
	if err := os.WriteFile(tmpl, []byte(y), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(home, "azaris-vm"), 0o755); err != nil {
		t.Fatal(err)
	}
	cp := exec.Command(limactl, "template", "copy", "--embed-all", tmpl, filepath.Join(home, "azaris-vm", "lima.yaml"))
	cp.Env = append(os.Environ(), "LIMA_HOME="+home)
	if out, err := cp.CombinedOutput(); err != nil {
		t.Fatalf("template copy: %v: %s", err, out)
	}
	st, err := Lima{Limactl: limactl, Home: home, Instance: "azaris-vm"}.Status(context.Background())
	if err != nil || st != VMStopped {
		t.Fatalf("Status = %q, %v; want Stopped", st, err)
	}
}
