package main

import (
	"context"
	"encoding/json"
	"flag"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostbundle"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostinstall"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostipc"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostruntime"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hosttunnel"
)

const (
	agentA = "0b6f2a4e-3c1d-4e5f-8a9b-0c1d2e3f4a5b"
	agentB = "1c7a3b5f-4d2e-4f60-9bac-1d2e3f4a5b6c"
)

// fakeLimactl is a limactl stand-in: the VM is running, images are missing
// until pulled, and every guest script it's handed is logged. Its list
// answers only the format Status asks for (list --json dies on the real VM
// config's size).
const fakeLimactl = `#!/bin/sh
D=$(dirname "$0")
echo "$*" >> "$D/calls.log"
case "$1" in
  list) [ "$2" = --format ] || exit 1; echo 'azaris-vm Running' ;;
  shell)
    if [ "$5" = timeout ]; then shift 4; echo "exec: $*"; exit 0; fi
    script="$7"
    case "$script" in
      *"ctr -n default version"*) if [ -f "$D/containerd-down" ]; then echo 'ctr: failed to dial "/run/containerd/containerd.sock"' >&2; exit 1; fi ;;
      *"ctr -n default images ls -q"*) if [ -f "$D/pulled" ]; then cat "$D/pulled"; fi ;;
      *"nerdctl pull "*) if [ -f "$D/pull-fails" ]; then rm "$D/pull-fails"; echo "pull: connection reset by peer" >&2; exit 1; fi; echo "docker.io/nousresearch/hermes-agent@sha256:` + "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" + `" > "$D/pulled" ;;
      *journalctl*) echo "boot: step 3 failed" ;;
      *"tar -x"*) cat > /dev/null; printf '%s\n' "$script" >> "$D/activate.log" ;;
      *"rm -rf /mnt/azaris/agents/"*) printf '%s\n' "$script" >> "$D/remove.log" ;;
      *"systemctl is-active"*) echo active ;;
    esac ;;
esac
`

func testImage() string {
	return "nousresearch/hermes-agent@sha256:" + strings.Repeat("a", 64)
}

func testBundle(id, name string) hostbundle.Bundle {
	return hostbundle.Bundle{
		Image: testImage(), APIPort: 8642, HomeMount: "/opt/data",
		Env:  map[string]string{"HERMES_AGENT_ID": id, "API_SERVER_MODEL_NAME": name, "API_SERVER_KEY": "key-" + id[:4]},
		Boot: "exec hermes gateway",
	}
}

// newTestRuntime builds a runtime over a fake limactl, under a short /tmp
// path (Unix socket paths are capped at 104 bytes on macOS).
func newTestRuntime(t *testing.T) (*hostRuntime, string) {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "azd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	bin := filepath.Join(dir, "limactl")
	if err := os.WriteFile(bin, []byte(fakeLimactl), 0o755); err != nil {
		t.Fatal(err)
	}
	l := hostinstall.Layout{Root: filepath.Join(dir, "h"), Logs: filepath.Join(dir, "logs")}
	rt := &hostRuntime{
		lima:       hostruntime.Lima{Limactl: bin, Home: l.LimaHome(), Instance: hostinstall.Instance, DataDisk: hostinstall.DataDisk},
		layout:     l,
		tunnelKick: make(chan struct{}, 1),
	}
	oldPoll, oldHealth, oldRetry := pollInterval, healthWait, retryWait
	pollInterval, healthWait, retryWait = 20*time.Millisecond, 2*time.Second, time.Millisecond
	t.Cleanup(func() { pollInterval, healthWait, retryWait = oldPoll, oldHealth, oldRetry })
	return rt, dir
}

// fakeAgent answers /health on slot's socket, checking the bundle's key.
func fakeAgent(t *testing.T, rt *hostRuntime, slot int, key string) {
	t.Helper()
	sock := rt.lima.AgentSocket(slot, hostruntime.APIPort)
	if err := os.MkdirAll(filepath.Dir(sock), 0o755); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusOK)
	})}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
}

func call(t *testing.T, rt *hostRuntime, verb string, args any) (any, error) {
	t.Helper()
	raw, _ := json.Marshal(args)
	v := verbs(rt)[verb]
	return v.Handle(context.Background(), hostipc.Peer{Role: hostipc.RoleConsole}, raw)
}

func TestInstallTwoAgentsInTheirOwnSlots(t *testing.T) {
	rt, dir := newTestRuntime(t)
	fakeAgent(t, rt, 1, "key-0b6f")
	fakeAgent(t, rt, 2, "key-1c7a")

	res, err := call(t, rt, "runtime.install", testBundle(agentA, "Ava"))
	if err != nil {
		t.Fatal(err)
	}
	if m := res.(map[string]any); m["slot"] != 1 || m["healthy"] != true {
		t.Fatalf("install A: %v", m)
	}
	if _, err := call(t, rt, "runtime.install", testBundle(agentB, "Ben")); err != nil {
		t.Fatal(err)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "calls.log"))
	if strings.Count(string(calls), "pull --quiet") != 1 {
		t.Errorf("image pulled %d times, want once (then reused):\n%s", strings.Count(string(calls), "pull --quiet"), calls)
	}
	act, _ := os.ReadFile(filepath.Join(dir, "activate.log"))
	if !strings.Contains(string(act), "agents/"+agentA+"/slot") || !strings.Contains(string(act), "printf '%s\\n' 2 > /mnt/azaris/agents/"+agentB+"/slot") {
		t.Errorf("activate scripts:\n%s", act)
	}

	// Reinstalling A (a config change) keeps its slot.
	b := testBundle(agentA, "Ava")
	b.Env["EXTRA"] = "1"
	res, err = call(t, rt, "runtime.install", b)
	if err != nil {
		t.Fatal(err)
	}
	if m := res.(map[string]any); m["slot"] != 1 {
		t.Fatalf("reinstall moved slots: %v", m)
	}

	st := rt.status(context.Background())
	if len(st.Agents) != 2 || st.Agents[0].Name != "Ava" || st.Agents[0].Health != "healthy" || st.Agents[1].Slot != 2 || st.VM != "running" {
		t.Fatalf("status %+v", st)
	}
	list, _ := call(t, rt, "agents.list", nil)
	if l := list.([]map[string]string); len(l) != 2 || l[0]["name"] != "Ava" {
		t.Fatalf("agents.list %v", l)
	}

	// Removing B frees slot 2 and forgets its bundles; its home is kept.
	if _, err := call(t, rt, "runtime.remove", map[string]any{"agent_id": agentB}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(rt.agentBundles(agentB)); !os.IsNotExist(err) {
		t.Error("bundles of a removed agent kept")
	}
	rm, _ := os.ReadFile(filepath.Join(dir, "remove.log"))
	if !strings.Contains(string(rm), agentB) || strings.Contains(string(rm), "trash") {
		t.Error("remove without erase moved the home")
	}
	st2, _ := rt.loadState()
	if slot, _ := st2.slotFor(agentB); slot != 2 {
		t.Errorf("slot 2 not freed: %d", slot)
	}
}

// A change the platform made in place is staged as the agent's next boot,
// with no restart: the running container is left alone, the slot kept, and
// the same bundle staged again changes nothing.
func TestStageKeepsTheNextBootWithoutARestart(t *testing.T) {
	rt, dir := newTestRuntime(t)
	fakeAgent(t, rt, 1, "key-0b6f")
	h := tunnelHandler{rt}
	control := func(id string, b hostbundle.Bundle) hosttunnel.ControlResponse {
		raw, _ := json.Marshal(b)
		return h.Control(context.Background(), id, hosttunnel.ControlRequest{Op: "stage", Bundle: raw})
	}
	if resp := control(agentA, testBundle(agentA, "Ava")); resp.OK || !strings.Contains(resp.Error, "isn't on this Mac") {
		t.Fatalf("stage of an agent not here: %+v", resp)
	}
	if _, err := call(t, rt, "runtime.install", testBundle(agentA, "Ava")); err != nil {
		t.Fatal(err)
	}
	before, _ := rt.loadState()
	installs, _ := os.ReadFile(filepath.Join(dir, "activate.log"))

	b := testBundle(agentA, "Ava")
	b.Env["AZARIS_LOCAL_URL"] = "http://local"
	if resp := control(agentB, b); resp.OK {
		t.Fatalf("stage under another agent's id: %+v", resp)
	}
	resp := control(agentA, b)
	if !resp.OK || resp.Rev != b.Rev() {
		t.Fatalf("stage: %+v", resp)
	}
	after, _ := rt.loadState()
	if a := after.Agents[agentA]; a.Rev != b.Rev() || a.Slot != before.Agents[agentA].Slot {
		t.Fatalf("state after stage %+v (before %+v)", a, before.Agents[agentA])
	}
	if env, err := hostbundle.ReadEnv(filepath.Join(rt.agentBundles(agentA), b.Rev())); err != nil || env["AZARIS_LOCAL_URL"] != "http://local" {
		t.Fatalf("staged bundle env %v %v", env, err)
	}
	all, _ := os.ReadFile(filepath.Join(dir, "activate.log"))
	staged := strings.TrimPrefix(string(all), string(installs))
	if !strings.Contains(staged, "boot/current") || strings.Contains(staged, "systemctl") || strings.Contains(staged, "/slot") {
		t.Fatalf("stage script:\n%s", staged)
	}
	if resp := control(agentA, b); !resp.OK || resp.Rev != b.Rev() {
		t.Fatalf("stage again: %+v", resp)
	}
	if again, _ := os.ReadFile(filepath.Join(dir, "activate.log")); len(again) != len(all) {
		t.Errorf("the same bundle staged twice reached the VM twice:\n%s", strings.TrimPrefix(string(again), string(all)))
	}
}

func TestInstallReportsAnAgentThatNeverAnswers(t *testing.T) {
	rt, _ := newTestRuntime(t)
	// No fake agent: health never answers.
	_, err := call(t, rt, "runtime.install", testBundle(agentA, "Ava"))
	if err == nil || !strings.Contains(err.Error(), "Ava didn't start") || !strings.Contains(err.Error(), "boot: step 3 failed") {
		t.Fatalf("got %v", err)
	}
	// It stays placed (its unit keeps retrying), so status shows it starting.
	st := rt.status(context.Background())
	if len(st.Agents) != 1 || st.Agents[0].Health != "starting" {
		t.Fatalf("status %+v", st)
	}
}

func TestInstallRefusesBadBundles(t *testing.T) {
	rt, _ := newTestRuntime(t)
	noID := testBundle(agentA, "Ava")
	delete(noID.Env, "HERMES_AGENT_ID")
	badID := testBundle("../../etc", "Ava")
	tagged := testBundle(agentA, "Ava")
	tagged.Image = "nousresearch/hermes-agent:latest"
	for name, b := range map[string]hostbundle.Bundle{"no id": noID, "bad id": badID, "tag": tagged} {
		if _, err := call(t, rt, "runtime.install", b); err == nil || !strings.Contains(err.Error(), "can't run here") {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := call(t, rt, "runtime.install", map[string]any{"image": testImage(), "surprise": 1}); err == nil {
		t.Error("unknown field accepted")
	}
}

func TestSlotsRunOut(t *testing.T) {
	st := hostState{Agents: map[string]placedAgent{}}
	for n := 1; n <= hostruntime.MaxSlots; n++ {
		st.Agents[strings.Repeat("x", n)] = placedAgent{Slot: n}
	}
	if _, err := st.slotFor(agentA); err == nil {
		t.Fatalf("agent %d got a slot", hostruntime.MaxSlots+1)
	}
}

// TestA17thAgentInstalls: a Mac already running 16 agents, which older builds
// stopped at, takes another in slot 17.
func TestA17thAgentInstalls(t *testing.T) {
	rt, dir := newTestRuntime(t)
	st := hostState{Agents: map[string]placedAgent{}}
	for n := 1; n <= 16; n++ {
		st.Agents[strings.Repeat("x", n)] = placedAgent{Slot: n}
	}
	if err := rt.saveState(st); err != nil {
		t.Fatal(err)
	}
	fakeAgent(t, rt, 17, "key-0b6f")
	res, err := call(t, rt, "runtime.install", testBundle(agentA, "Ava"))
	if err != nil {
		t.Fatal(err)
	}
	if m := res.(map[string]any); m["slot"] != 17 || m["healthy"] != true {
		t.Fatalf("install: %v", m)
	}
	act, _ := os.ReadFile(filepath.Join(dir, "activate.log"))
	if !strings.Contains(string(act), "printf '%s\\n' 17 > /mnt/azaris/agents/"+agentA+"/slot") {
		t.Errorf("activate script:\n%s", act)
	}
}

func TestPrepareRunsOnceInTheBackground(t *testing.T) {
	rt, dir := newTestRuntime(t)
	if _, err := call(t, rt, "host.prepare", map[string]string{"image": "nousresearch/hermes-agent:latest"}); err == nil {
		t.Fatal("tagged image accepted")
	}
	first, err := call(t, rt, "host.prepare", map[string]string{"image": testImage()})
	if err != nil {
		t.Fatal(err)
	}
	if first.(prepareState).State != "running" {
		t.Fatalf("prepare: %+v", first)
	}
	deadline := time.Now().Add(5 * time.Second)
	for rt.prep.snapshot().State == "running" && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if s := rt.prep.snapshot(); s.State != "done" {
		t.Fatalf("prepare ended %+v", s)
	}
	again, _ := call(t, rt, "host.prepare", map[string]string{"image": testImage()})
	if again.(prepareState).State != "done" {
		t.Errorf("a done prepare restarted: %+v", again)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "calls.log"))
	if strings.Count(string(calls), "pull --quiet") != 1 {
		t.Errorf("pulls: %d", strings.Count(string(calls), "pull --quiet"))
	}
}

// A new Mac's first boot answers SSH before containerd is up (it's installed
// then): prepare waits for containerd instead of failing in `ctr images ls`.
func TestPrepareWaitsForContainerdOnAFirstBoot(t *testing.T) {
	rt, dir := newTestRuntime(t)
	down := filepath.Join(dir, "containerd-down")
	if err := os.WriteFile(down, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := call(t, rt, "host.prepare", map[string]string{"image": testImage()}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond)
	if s := rt.prep.snapshot(); s.State != "running" || s.Step != "vm" {
		t.Fatalf("prepare went on without containerd: %+v", s)
	}
	_ = os.Remove(down)
	deadline := time.Now().Add(5 * time.Second)
	for rt.prep.snapshot().State == "running" && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if s := rt.prep.snapshot(); s.State != "done" {
		t.Fatalf("prepare ended %+v", s)
	}
}

// A download that drops once is tried again: the wizard never sees it.
func TestPrepareRetriesAFailedPull(t *testing.T) {
	rt, dir := newTestRuntime(t)
	if err := os.WriteFile(filepath.Join(dir, "pull-fails"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := call(t, rt, "host.prepare", map[string]string{"image": testImage()}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for rt.prep.snapshot().State == "running" && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if s := rt.prep.snapshot(); s.State != "done" {
		t.Fatalf("prepare ended %+v", s)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "calls.log"))
	if n := strings.Count(string(calls), "pull --quiet"); n != 2 {
		t.Errorf("pulls: %d, want 2", n)
	}
}

func TestPruneBundlesKeepsCurrentAndNewest(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	for i, name := range []string{"r1", "r2", "r3", "r4", "cur"} {
		p := filepath.Join(dir, name)
		_ = os.Mkdir(p, 0o755)
		ts := now.Add(time.Duration(i) * time.Minute)
		if name == "cur" {
			ts = now.Add(-time.Hour) // current is kept however old
		}
		_ = os.Chtimes(p, ts, ts)
	}
	pruneBundles(dir, "cur", 3)
	var got []string
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		got = append(got, e.Name())
	}
	if strings.Join(got, ",") != "cur,r3,r4" {
		t.Fatalf("kept %v", got)
	}
}

func TestEveryVerbButStatusNeedsTheConsoleRole(t *testing.T) {
	rt, _ := newTestRuntime(t)
	for name, v := range verbs(rt) {
		want := hostipc.RoleConsole
		if name == "status" {
			want = hostipc.RoleStatus
		}
		if v.MinRole != want {
			t.Errorf("%s is open to role %v", name, v.MinRole)
		}
	}
}

func TestReleaseVerifierHasNoEscapeHatch(t *testing.T) {
	cv, ok := addDevFlags(flag.NewFlagSet("t", flag.ContinueOnError)).verifier().(hostipc.CodeVerifier)
	if !ok || cv.Requirement != hostipc.ReleaseRequirement || cv.SkipFuseCheck {
		t.Fatalf("release verifier = %+v", cv)
	}
}

func TestDaemonRunsAsTheServiceAccount(t *testing.T) {
	l := hostinstall.DefaultLayout()
	cmd := daemonCommand("/Applications/Azaris Desktop.app/Contents/Resources/host/azarisd", l, hostinstall.Result{UID: 450, GID: 450, Limactl: "/x/limactl"})
	cred := cmd.SysProcAttr.Credential
	if cred == nil || cred.Uid != 450 || cred.Gid != 450 || len(cred.Groups) != 1 || cred.Groups[0] != 450 {
		t.Fatalf("credential %+v", cred)
	}
	if cmd.Args[1] != "serve" || cmd.Dir != l.VMHome() {
		t.Fatalf("args %v dir %s", cmd.Args, cmd.Dir)
	}
	for _, e := range cmd.Env {
		if strings.HasPrefix(e, "SUDO") || strings.HasPrefix(e, "DYLD") {
			t.Errorf("env leaks %s", e)
		}
	}
}

// TestImportScrubRemovesPlatformCredentials runs the import's scrub for real
// on a home: the platform's credential files go at any depth (the home's,
// each profile's, copies), as do the hook and kept-restage directories;
// the agent's own files stay, and a link is removed, never followed.
func TestImportScrubRemovesPlatformCredentials(t *testing.T) {
	home := t.TempDir()
	outside := filepath.Join(t.TempDir(), "elsewhere.json")
	if err := os.WriteFile(outside, []byte("not ours to touch"), 0o644); err != nil {
		t.Fatal(err)
	}
	kept := []string{
		"SOUL.md", "auth.json", "workspace/honcho-notes.md", "hooks/azaris-thread-relay/HOOK.yaml",
		".azaris/provision-id", "profiles/p1/SOUL.md", "profiles/p1/auth.json",
	}
	dropped := []string{
		"honcho.json", "honcho.json.azaris-restage", "google_token.json", "google_accounts.json", ".azaris-integrations.json",
		".azaris-integrations.json.tmp", "hooks/azaris-auth-sync/handler.py", ".azaris/hot-integrations/integrations.json",
		"workspace/backup/google_token.json", "profiles/p1/honcho.json", "profiles/p1/google_token.json",
		"profiles/p1/.azaris-integrations.json", "profiles/p1/hooks/azaris-auth-sync/HOOK.yaml",
	}
	for _, p := range append(append([]string{}, kept...), dropped...) {
		full := filepath.Join(home, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(p), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(home, "profiles/p2"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(home, "profiles/p2/honcho.json")); err != nil {
		t.Fatal(err)
	}

	if out, err := exec.Command("/bin/sh", "-c", scrubImportedHomeScript(home)).CombinedOutput(); err != nil {
		t.Fatalf("scrub: %v\n%s", err, out)
	}
	var left []string
	_ = filepath.WalkDir(home, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			rel, _ := filepath.Rel(home, p)
			left = append(left, rel)
		}
		return nil
	})
	sort.Strings(left)
	want := append([]string{}, kept...)
	sort.Strings(want)
	if !slices.Equal(left, want) {
		t.Fatalf("left %v\nwant %v", left, want)
	}
	for _, dir := range []string{"hooks/azaris-auth-sync", ".azaris/hot-integrations", "profiles/p1/hooks/azaris-auth-sync"} {
		if _, err := os.Lstat(filepath.Join(home, dir)); !os.IsNotExist(err) {
			t.Errorf("%s still there", dir)
		}
	}
	if b, err := os.ReadFile(outside); err != nil || string(b) != "not ours to touch" {
		t.Errorf("followed a link out of the home: %q %v", b, err)
	}
	// No home (nothing imported) is nothing to do.
	if out, err := exec.Command("/bin/sh", "-c", scrubImportedHomeScript(filepath.Join(home, "missing"))).CombinedOutput(); err != nil {
		t.Fatalf("scrub of a missing home: %v\n%s", err, out)
	}
}

// TestImportHomeScrubsBeforeFirstStart: the scrub runs on the agent's home
// right after the archive is unpacked, as part of the import.
func TestImportHomeScrubsBeforeFirstStart(t *testing.T) {
	rt, dir := newTestRuntime(t)
	if err := rt.importHome(context.Background(), agentA, "https://objects.example/home.tgz", strings.Repeat("a", 64)); err != nil {
		t.Fatal(err)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "calls.log"))
	unpack := strings.Index(string(calls), "sha256sum -c")
	scrub := strings.Index(string(calls), "D='/mnt/azaris/agents/"+agentA+"/data'")
	if unpack < 0 || scrub < unpack {
		t.Fatalf("want the unpack, then the scrub of the agent's home:\n%s", calls)
	}
}

// The names an import removes are part of moving an agent here from the cloud.
func TestImportScrubList(t *testing.T) {
	if want := []string{"honcho.json", "google_token.json", "google_accounts.json", ".azaris-integrations.json", ".credentials.json"}; !slices.Equal(importExcludedFiles, want) {
		t.Errorf("files %q, want %q", importExcludedFiles, want)
	}
	if want := []string{"hooks/azaris-auth-sync", ".azaris/hot-integrations", "uploads/.azaris-admin"}; !slices.Equal(importExcludedDirs, want) {
		t.Errorf("dirs %q, want %q", importExcludedDirs, want)
	}
}
