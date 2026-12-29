package hostruntime

import (
	"bufio"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestDevVMEndToEnd drives a real Lima VM: install the guest units, activate
// each agent's bundle in its own slot, wait for every agent's API on its
// Mac-side socket, then start a run on each and stream it to a terminal
// event. Opt-in (it needs a VM and minutes):
//
//	AZARIS_LIMA_DEV=1 LIMACTL=~/.azaris-dev/lima-2.2.0/bin/limactl \
//	LIMA_HOME=~/.azaris-dev/lima-home AZARIS_LIMA_INSTANCE=azaris-dev \
//	AZARIS_LIMA_DISK=azaris-data AZARIS_BUNDLES=~/.azaris-dev/bundles \
//	AZARIS_AGENTS=<agent id>:<rev>[,<agent id>:<rev>…] go test -run DevVM -v ./internal/hostruntime/
//
// Bundles live at $AZARIS_BUNDLES/<agent id>/<rev> (azarisd's layout).
func TestDevVMEndToEnd(t *testing.T) {
	if os.Getenv("AZARIS_LIMA_DEV") != "1" {
		t.Skip("set AZARIS_LIMA_DEV=1 to drive a real Lima VM")
	}
	l := Lima{Limactl: os.Getenv("LIMACTL"), Home: os.Getenv("LIMA_HOME"), Instance: os.Getenv("AZARIS_LIMA_INSTANCE"), DataDisk: os.Getenv("AZARIS_LIMA_DISK")}
	root := os.Getenv("AZARIS_BUNDLES")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()

	if st, err := l.Status(ctx); err != nil || st != VMRunning {
		t.Fatalf("VM status %q %v", st, err)
	}
	if err := l.InstallGuest(ctx); err != nil {
		t.Fatal(err)
	}
	type placed struct {
		id    string
		agent *Agent
	}
	var all []placed
	t0 := time.Now()
	for i, pair := range strings.Split(os.Getenv("AZARIS_AGENTS"), ",") {
		id, rev, _ := strings.Cut(pair, ":")
		slot := i + 1
		if err := l.Activate(ctx, filepath.Join(root, id), id, rev, slot); err != nil {
			t.Fatalf("activate %s: %v", id, err)
		}
		key := bundleEnv(t, filepath.Join(root, id, rev, "env.sh"))["API_SERVER_KEY"]
		all = append(all, placed{id, &Agent{Socket: l.AgentSocket(slot, APIPort), APIKey: key}})
	}
	for _, p := range all {
		var lastErr error
		for time.Since(t0) < 6*time.Minute {
			hctx, hcancel := context.WithTimeout(ctx, 5*time.Second)
			lastErr = p.agent.Healthy(hctx)
			hcancel()
			if lastErr == nil {
				break
			}
			time.Sleep(3 * time.Second)
		}
		if lastErr != nil {
			logs, _ := l.Logs(ctx, p.id, 40)
			t.Fatalf("agent %s never healthy: %v\n%s", p.id, lastErr, logs)
		}
		t.Logf("agent %s healthy %.0fs after activate, on %s", p.id, time.Since(t0).Seconds(), p.agent.Socket)
	}
	for _, p := range all {
		runID, err := p.agent.StartRun(ctx, "Reply with the single word: ready", "")
		if err != nil {
			t.Fatalf("%s start run: %v", p.id, err)
		}
		var names []string
		err = p.agent.Events(ctx, runID, func(e RunEvent) error {
			names = append(names, e.Event)
			if terminalEvents[e.Event] {
				t.Logf("%s terminal %s: %.300s", p.id, e.Event, e.Data)
			}
			return nil
		})
		if err != nil {
			t.Fatalf("%s events: %v (got %v)", p.id, err, names)
		}
		if len(names) == 0 || !terminalEvents[names[len(names)-1]] {
			t.Fatalf("%s run stream ended without a terminal event: %v", p.id, names)
		}
	}
}

// bundleEnv reads env.sh back (export KEY='value' lines, values without quotes).
func bundleEnv(t *testing.T, path string) map[string]string {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	env := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimPrefix(sc.Text(), "export ")
		k, v, ok := strings.Cut(line, "=")
		if ok && strings.HasPrefix(v, "'") && strings.HasSuffix(v, "'") && !strings.Contains(v[1:len(v)-1], "'") {
			env[k] = v[1 : len(v)-1]
		}
	}
	return env
}
