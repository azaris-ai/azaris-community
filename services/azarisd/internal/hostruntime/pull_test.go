package hostruntime

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPullScriptParses(t *testing.T) {
	cmd := exec.Command("/bin/sh", "-n")
	cmd.Stdin = strings.NewReader(pullScript(guestNerdctl, "alpine@sha256:"+strings.Repeat("a", 64), pullStall))
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
}

// TestPullScript runs the real script against a stand-in nerdctl whose first
// starts hang. Linux only: it needs flock and /proc, as in the guest.
func TestPullScript(t *testing.T) {
	if _, err := os.Stat("/proc/self/io"); err != nil || os.Getuid() != 0 {
		t.Skip("needs Linux and root")
	}
	for _, tool := range []string{"flock", "pkill", "pidof"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skip(err)
		}
	}
	for _, c := range []struct {
		name, fake string
		starts     int
		wantErr    string
	}{
		{"works at once", `exit 0`, 1, ""},
		{"two freezes", `[ "$n" -gt 2 ] || exec sleep 600`, 3, ""},
		{"always frozen", `exec sleep 600`, pullTries, "stopped moving 5 times"},
		{"refused", `echo "no such image" >&2; exit 7`, 1, "no such image"},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			fake := filepath.Join(dir, "nerdctl")
			body := "#!/bin/sh\necho x >> " + dir + "/starts\nn=$(wc -l < " + dir + "/starts)\n" + c.fake + "\n"
			if err := os.WriteFile(fake, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
			began := time.Now()
			out, err := exec.Command("/bin/sh", "-c", pullScript(fake, "alpine@sha256:"+strings.Repeat("a", 64), 1)).CombinedOutput()
			if (err != nil) != (c.wantErr != "") || !strings.Contains(string(out), c.wantErr) {
				t.Errorf("err %v, output %q", err, out)
			}
			starts, _ := os.ReadFile(filepath.Join(dir, "starts"))
			if n := strings.Count(string(starts), "x"); n != c.starts {
				t.Errorf("%d starts, want %d", n, c.starts)
			}
			if d := time.Since(began); d > 30*time.Second {
				t.Errorf("took %s", d)
			}
		})
	}
}
