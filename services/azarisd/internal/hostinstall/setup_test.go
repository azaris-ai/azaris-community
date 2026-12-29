package hostinstall

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostruntime"
)

// fakeMac answers dscl and launchctl like a Mac would, from in-memory state.
type fakeMac struct {
	users  map[string]map[string]string // record name → attrs
	groups map[string]map[string]string
	loaded bool
	calls  []string
	// autorestart is pmset's "start up after a power cut".
	autorestart bool
	// stopping: prints after a bootout that still show the old VM job.
	stopping         int
	stopAfterBootout int
}

func newFakeMac() *fakeMac {
	return &fakeMac{users: map[string]map[string]string{}, groups: map[string]map[string]string{}}
}

func (m *fakeMac) run(_ context.Context, name string, args ...string) ([]byte, error) {
	m.calls = append(m.calls, name+" "+strings.Join(args, " "))
	switch name {
	case dscl:
		return m.dscl(args)
	case "/usr/bin/pmset":
		if len(args) == 1 && args[0] == "-g" {
			if m.autorestart {
				return []byte(" sleep                1\n autorestart          1\n"), nil
			}
			return []byte(" sleep                1\n autorestart          0\n"), nil
		}
		if strings.Join(args, " ") == "-a autorestart 1" {
			m.autorestart = true
			return nil, nil
		}
	case "/bin/launchctl":
		switch args[0] {
		case "print":
			if m.stopping > 0 {
				m.stopping--
				return []byte("state = running"), nil
			}
			if !m.loaded {
				return nil, errors.New("exit status 113")
			}
			return []byte("state = running"), nil
		case "bootout":
			m.loaded = false
			m.stopping = m.stopAfterBootout
			return nil, nil
		case "bootstrap":
			if m.stopping > 0 {
				return nil, errors.New("exit status 5: Bootstrap failed: 5: Input/output error")
			}
			m.loaded = true
			return nil, nil
		}
	}
	return nil, fmt.Errorf("unexpected command %s %v", name, args)
}

func (m *fakeMac) table(path string) (map[string]map[string]string, string) {
	if rest, ok := strings.CutPrefix(path, "/Users"); ok {
		return m.users, strings.TrimPrefix(rest, "/")
	}
	rest, _ := strings.CutPrefix(path, "/Groups")
	return m.groups, strings.TrimPrefix(rest, "/")
}

func (m *fakeMac) dscl(args []string) ([]byte, error) {
	// args[0] is always "."
	switch args[1] {
	case "-read":
		t, name := m.table(args[2])
		rec, ok := t[name]
		if !ok {
			return nil, errors.New("eDSRecordNotFound")
		}
		var sb strings.Builder
		for _, a := range args[3:] {
			fmt.Fprintf(&sb, "%s: %s\n", a, rec[a])
		}
		return []byte(sb.String()), nil
	case "-search":
		t, _ := m.table(args[2])
		for name, rec := range t {
			if rec[args[3]] == args[4] {
				return []byte(name + "\t\t" + args[3] + " = (\n    " + args[4] + "\n)\n"), nil
			}
		}
		return nil, nil
	case "-create":
		t, name := m.table(args[2])
		if t[name] == nil {
			t[name] = map[string]string{}
		}
		if len(args) == 5 {
			t[name][args[3]] = args[4]
		}
		return nil, nil
	}
	return nil, fmt.Errorf("unexpected dscl %v", args)
}

func TestEnsureUserPicksAFreeSystemID(t *testing.T) {
	m := newFakeMac()
	m.users["_someone"] = map[string]string{"UniqueID": "450"}
	m.groups["_other"] = map[string]string{"PrimaryGroupID": "451"}
	uid, gid, err := EnsureUser(t.Context(), m.run, "/x/vm")
	if err != nil {
		t.Fatal(err)
	}
	if uid != 452 || gid != 452 {
		t.Fatalf("got %d/%d, want 452/452 (450 and 451 are taken)", uid, gid)
	}
	u := m.users[ServiceUser]
	for k, want := range map[string]string{"UniqueID": "452", "PrimaryGroupID": "452", "NFSHomeDirectory": "/x/vm", "UserShell": "/usr/bin/false", "IsHidden": "1", "Password": "*"} {
		if u[k] != want {
			t.Errorf("user %s = %q, want %q", k, u[k], want)
		}
	}
	// Second run: reused, nothing created.
	m.calls = nil
	if uid2, gid2, err := EnsureUser(t.Context(), m.run, "/x/vm"); err != nil || uid2 != uid || gid2 != gid {
		t.Fatalf("rerun: %d/%d %v", uid2, gid2, err)
	}
	for _, c := range m.calls {
		if strings.Contains(c, "-create") {
			t.Errorf("rerun created something: %s", c)
		}
	}
}

func TestEnsureUserFinishesAPartialInstall(t *testing.T) {
	m := newFakeMac()
	m.groups[ServiceUser] = map[string]string{"PrimaryGroupID": "460"}
	uid, gid, err := EnsureUser(t.Context(), m.run, "/x/vm")
	if err != nil {
		t.Fatal(err)
	}
	if uid != 460 || gid != 460 {
		t.Fatalf("got %d/%d, want the existing group's 460 for both", uid, gid)
	}
}

func TestEnsureUserRefusesWhenNoIDIsFree(t *testing.T) {
	m := newFakeMac()
	for _, id := range preferredIDs() {
		m.users["_u"+strconv.Itoa(id)] = map[string]string{"UniqueID": strconv.Itoa(id)}
	}
	if _, _, err := EnsureUser(t.Context(), m.run, "/x/vm"); err == nil {
		t.Fatal("created an account with no free id")
	}
}

// testLima is a minimal Lima tree like the one the desktop build ships, and
// the sum of its MANIFEST that the build puts into azarisd.
func testLima(t *testing.T, version string) (string, string) {
	t.Helper()
	src := filepath.Join(t.TempDir(), "lima")
	var list string
	for p, body := range map[string]string{
		"bin/limactl":                         "#!/bin/sh\n",
		"share/lima/templates/_images/x.yaml": "x: 1\n",
		"VERSION":                             version + "\n",
	} {
		list += sha(body) + "  " + p + "\n"
		full := filepath.Join(src, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		mode := os.FileMode(0o644)
		if strings.HasPrefix(p, "bin/") {
			mode = 0o775 // group-writable on purpose: the copy must drop it
		}
		if err := os.WriteFile(full, []byte(body), mode); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(src, "MANIFEST"), []byte(list), 0o644); err != nil {
		t.Fatal(err)
	}
	return src, sha(list)
}

func sha(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }

func TestSetupInstallsAndIsIdempotent(t *testing.T) {
	base := t.TempDir()
	l := Layout{Root: filepath.Join(base, "Azaris Host"), Logs: filepath.Join(base, "Logs"), Plist: filepath.Join(base, "ai.azaris.host.vm.plist")}
	m := newFakeMac()
	type owner struct{ uid, gid int }
	owners := map[string]owner{}
	src, sum := testLima(t, "2.2.0")
	o := Options{
		Layout: l, LimaSrc: src, LimaSum: sum, Run: m.run, MemBytes: 32 << 30, CPUs: 12, DiskTotal: 1 << 40,
		ops: fileOps{chown: func(p string, uid, gid int) error { owners[p] = owner{uid, gid}; return nil }},
	}
	res, err := Setup(t.Context(), o)
	if err != nil {
		t.Fatal(err)
	}
	if res.UID != 450 || res.Limactl != filepath.Join(l.Root, "lima", "2.2.0", "bin", "limactl") {
		t.Fatalf("result %+v", res)
	}
	if !m.loaded {
		t.Fatal("VM job not loaded")
	}

	// Ownership: the account owns its home and the socket dir, root the rest.
	for p, want := range map[string]owner{
		l.Root: {0, 0}, l.VMHome(): {450, 450}, l.RunDir(): {450, 0}, l.Logs: {0, 80}, l.VMLog(): {450, 80},
		// Lima is copied to a .partial folder, owned, then renamed into place.
		strings.Replace(res.Limactl, "/2.2.0/", "/2.2.0.partial/lima/", 1): {0, 0},
		l.Plist: {0, 0}, l.VMScript(): {0, 0},
	} {
		if got, ok := owners[p]; !ok || got != want {
			t.Errorf("%s owned by %+v (set=%v), want %+v", p, got, ok, want)
		}
	}
	if fi, _ := os.Stat(l.VMHome()); fi.Mode().Perm() != 0o700 {
		t.Errorf("VM home mode %v", fi.Mode().Perm())
	}
	if fi, _ := os.Stat(res.Limactl); fi.Mode().Perm()&0o022 != 0 {
		t.Errorf("limactl copy is group/other-writable: %v", fi.Mode().Perm())
	}
	if fi, _ := os.Stat(l.Logs); fi.Mode().Perm() != 0o755 {
		t.Errorf("log folder mode %v: only root may add files to it", fi.Mode().Perm())
	}

	// The plist is valid and runs the script as the account.
	if runtime.GOOS == "darwin" {
		if out, err := exec.Command("/usr/bin/plutil", "-lint", l.Plist).CombinedOutput(); err != nil {
			t.Errorf("plist: %v %s", err, out)
		}
	}
	plist, _ := os.ReadFile(l.Plist)
	for _, want := range []string{"<string>_azarishost</string>", "<string>" + l.VMScript() + "</string>", "<key>KeepAlive</key><true/>", "ai.azaris.desktop"} {
		if !strings.Contains(string(plist), want) {
			t.Errorf("plist lacks %s", want)
		}
	}
	script, _ := os.ReadFile(l.VMScript())
	if out, err := exec.Command("/bin/sh", "-n", l.VMScript()).CombinedOutput(); err != nil {
		t.Errorf("vm script: %v %s", err, out)
	}
	if !m.autorestart {
		t.Error("the Mac won't start up by itself after a power cut")
	}
	for _, want := range []string{"start --foreground", "disk create azaris-data --size 100GiB --format raw", "'" + res.Limactl + "'", "create --name azaris-vm", "/usr/bin/caffeinate -s -w $$ &", `"$L" edit --tty=false --set '.portForwards = [`, `| .memory = "24GiB"' azaris-vm`} {
		if !strings.Contains(string(script), want) {
			t.Errorf("vm script lacks %q", want)
		}
	}
	tmpl, _ := os.ReadFile(l.Template())
	if !strings.Contains(string(tmpl), "memory: 24GiB") {
		t.Errorf("template not sized for a 32 GiB Mac:\n%s", tmpl)
	}
	if st := ReadStatus(l); st.Step != "done" || st.Error != "" {
		t.Errorf("status %+v", st)
	}

	// Second run: nothing reloaded, nothing recreated.
	m.calls = nil
	if _, err := Setup(t.Context(), o); err != nil {
		t.Fatal(err)
	}
	for _, c := range m.calls {
		if strings.Contains(c, "bootout") || strings.Contains(c, "bootstrap") || strings.Contains(c, "-create") || strings.Contains(c, "pmset -a") {
			t.Errorf("rerun did %s", c)
		}
	}

	// Only the comments differ from the build that set this Mac up: the file is
	// replaced and the VM, with every agent in it, keeps running.
	_ = os.WriteFile(l.VMScript(), []byte(strings.Replace(string(script), "\nset -eu\n", "\nset -eu\n  # An older comment.\n", 1)), 0o755)
	m.calls = nil
	if _, err := Setup(t.Context(), o); err != nil {
		t.Fatal(err)
	}
	if slices.ContainsFunc(m.calls, func(c string) bool { return strings.Contains(c, "bootout") || strings.Contains(c, "bootstrap") }) {
		t.Errorf("a changed comment restarted the VM: %v", m.calls)
	}
	if now, _ := os.ReadFile(l.VMScript()); !bytes.Equal(now, script) {
		t.Error("the VM script with older comments wasn't replaced")
	}

	// A Mac set up by a build with fewer slots (its script never edits the
	// forwards) has the job reloaded once: that restart brings the new ones.
	_ = os.WriteFile(l.VMScript(), []byte(strings.Replace(string(script), `"$L" edit `, `# "$L" edit `, 1)), 0o755)
	m.calls = nil
	if _, err := Setup(t.Context(), o); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(m.calls, "/bin/launchctl bootout system/"+VMLabel) || !slices.Contains(m.calls, "/bin/launchctl bootstrap system "+l.Plist) {
		t.Errorf("an older VM script didn't reload the job: %v", m.calls)
	}
	if now, _ := os.ReadFile(l.VMScript()); !bytes.Equal(now, script) {
		t.Error("the older VM script wasn't replaced")
	}

	// A new Lima version reloads the job (planned update), keeping the old copy.
	o.LimaSrc, o.LimaSum = testLima(t, "2.3.0")
	m.calls = nil
	res2, err := Setup(t.Context(), o)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(res2.Limactl, "/2.3.0/") || !slices.Contains(m.calls, "/bin/launchctl bootstrap system "+l.Plist) {
		t.Errorf("update: %+v calls %v", res2, m.calls)
	}
	if _, err := os.Stat(res.Limactl); err != nil {
		t.Error("the running VM's Lima was removed")
	}
}

func TestSetupRecordsWhereItFailed(t *testing.T) {
	base := t.TempDir()
	l := Layout{Root: filepath.Join(base, "Azaris Host"), Logs: filepath.Join(base, "Logs"), Plist: filepath.Join(base, "vm.plist")}
	m := newFakeMac()
	src, sum := testLima(t, "../../evil")
	_, err := Setup(t.Context(), Options{Layout: l, LimaSrc: src, LimaSum: sum, Run: m.run, MemBytes: 16 << 30, CPUs: 8, ops: fileOps{chown: func(string, int, int) error { return nil }}})
	if err == nil {
		t.Fatal("bad VERSION accepted")
	}
	if st := ReadStatus(l); st.Step != "runtime" || st.Error == "" {
		t.Errorf("status %+v", st)
	}
	if m.loaded {
		t.Error("VM job loaded after a failed setup")
	}
}

func TestVMScriptQuotesPaths(t *testing.T) {
	l := Layout{Root: "/Library/Application Support/Azaris Host", Logs: LogDir, Plist: VMPlistPath}
	s := vmScript(l, "/Library/Application Support/Azaris Host/lima/2.2.0/bin/limactl", l.Template(), 100, 12)
	if !strings.Contains(s, "L='/Library/Application Support/Azaris Host/lima/2.2.0/bin/limactl'") {
		t.Errorf("limactl path not quoted:\n%s", s)
	}
	if got := shellQuote("it's"); got != `'it'\''s'` {
		t.Errorf("shellQuote: %s", got)
	}
}

// TestVMScriptUpdatesForwardsBeforeStart runs the VM script over a fake
// limactl: every start first sets the VM's port forwards and memory to this
// build's (a VM made with fewer slots or less memory gets the new ones), and
// a refused edit never
// keeps the VM from starting.
func TestVMScriptUpdatesForwardsBeforeStart(t *testing.T) {
	for _, c := range []struct {
		name       string
		exists     bool
		hasDisk    bool
		editFails  bool
		wantPrefix []string
	}{
		{"new VM", false, false, false, []string{"list", "disk", "create"}},
		// A VM rebuilt from its template keeps its data disk.
		{"rebuilt VM", false, true, false, []string{"list", "create"}},
		{"existing VM", true, true, false, []string{"list"}},
		{"edit refused", true, true, true, []string{"list"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			base := t.TempDir()
			bin := filepath.Join(base, "bin")
			_ = os.MkdirAll(bin, 0o755)
			limactl := filepath.Join(bin, "limactl")
			fake := `#!/bin/sh
D=$(dirname "$0")
echo "$1" >> "$D/calls"
case "$1" in
  list) [ ! -f "$D/exists" ] || echo azaris-vm ;;
  disk) [ "$2" = create ] || { echo "unknown limactl disk call: $*" >&2; exit 1; } ;;
  edit) printf '%s' "$4" > "$D/set"; echo "$5" > "$D/edited"; [ ! -f "$D/edit-fails" ] || { echo "cannot edit a running instance" >&2; exit 1; } ;;
esac
exit 0
`
			if err := os.WriteFile(limactl, []byte(fake), 0o755); err != nil {
				t.Fatal(err)
			}
			if c.exists {
				_ = os.WriteFile(filepath.Join(bin, "exists"), nil, 0o644)
			}
			if c.editFails {
				_ = os.WriteFile(filepath.Join(bin, "edit-fails"), nil, 0o644)
			}
			l := Layout{Root: filepath.Join(base, "Azaris Host"), Logs: filepath.Join(base, "Logs"), Plist: filepath.Join(base, "vm.plist")}
			if c.hasDisk {
				_ = os.MkdirAll(filepath.Join(l.LimaHome(), "_disks", DataDisk), 0o700)
			}
			f := filepath.Join(base, "vm-run.sh")
			_ = os.WriteFile(f, []byte(vmScript(l, limactl, l.Template(), 100, 12)), 0o755)
			out, err := exec.Command("/bin/sh", f).CombinedOutput()
			if err != nil {
				t.Fatalf("%v %s", err, out)
			}
			want := append(c.wantPrefix, "edit", "start")
			if got := readLines(t, filepath.Join(bin, "calls")); !slices.Equal(got, want) {
				t.Fatalf("limactl calls %q, want %q", got, want)
			}
			if set, _ := os.ReadFile(filepath.Join(bin, "set")); string(set) != hostruntime.VMSettingsExpr(12) {
				t.Errorf("edit --set got %d bytes, not the settings expr", len(set))
			}
			if inst, _ := os.ReadFile(filepath.Join(bin, "edited")); string(inst) != Instance+"\n" {
				t.Errorf("edited %q", inst)
			}
			if c.editFails != strings.Contains(string(out), "VM settings not updated") {
				t.Errorf("output: %s", out)
			}
		})
	}
}

// A PID file left by a Mac that went down hard names whatever process got
// that PID after the restart; the script clears it (and the dead socket) so
// Lima doesn't call the VM Broken, and leaves one naming a live limactl.
func TestVMScriptClearsStalePIDFiles(t *testing.T) {
	base := t.TempDir()
	bin := filepath.Join(base, "bin")
	_ = os.MkdirAll(bin, 0o755)
	limactl := filepath.Join(bin, "limactl")
	if err := os.WriteFile(limactl, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	l := Layout{Root: filepath.Join(base, "Azaris Host"), Logs: filepath.Join(base, "Logs"), Plist: filepath.Join(base, "vm.plist")}
	inst := filepath.Join(l.LimaHome(), Instance)
	_ = os.MkdirAll(inst, 0o700)
	write := func(name, s string) {
		if err := os.WriteFile(filepath.Join(inst, name), []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	exists := func(name string) bool {
		_, err := os.Stat(filepath.Join(inst, name))
		return err == nil
	}
	run := func() string {
		f := filepath.Join(base, "vm-run.sh")
		_ = os.WriteFile(f, []byte(vmScript(l, limactl, l.Template(), 100, 12)), 0o755)
		out, err := exec.Command("/bin/sh", f).CombinedOutput()
		if err != nil {
			t.Fatalf("%v %s", err, out)
		}
		return string(out)
	}

	// This test binary is alive and isn't limactl: the reused-PID case.
	write("ha.pid", strconv.Itoa(os.Getpid())+"\n")
	write("ha.sock", "")
	write("vz.pid", "not a pid\n")
	out := run()
	if exists("ha.pid") || exists("ha.sock") || exists("vz.pid") {
		t.Fatalf("stale files kept:\n%s", out)
	}
	if !strings.Contains(out, "removing stale ha.pid") {
		t.Errorf("output: %s", out)
	}

	// A live limactl is the host agent: hands off.
	sleeper := filepath.Join(bin, "x-limactl")
	if err := os.Symlink("/bin/sleep", sleeper); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(sleeper, "30")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	if comm, _ := exec.Command("ps", "-o", "comm=", "-p", strconv.Itoa(cmd.Process.Pid)).Output(); !strings.HasSuffix(strings.TrimSpace(string(comm)), "limactl") {
		t.Skipf("ps reports %q for the stand-in host agent", comm)
	}
	write("ha.pid", strconv.Itoa(cmd.Process.Pid)+"\n")
	write("ha.sock", "")
	if out := run(); !exists("ha.pid") || !exists("ha.sock") {
		t.Fatalf("live host agent's files removed:\n%s", out)
	}
}

func readLines(t *testing.T, path string) []string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
}

// A reload waits for the old VM to power off instead of failing to load the
// new job (launchctl's exit 5) and leaving the agents down a minute.
func TestReloadWaitsForTheOldVMToStop(t *testing.T) {
	defer func(p time.Duration) { loadPoll = p }(loadPoll)
	loadPoll = time.Millisecond
	m := newFakeMac()
	m.loaded = true
	m.stopAfterBootout = 3
	if err := ensureLoaded(t.Context(), m.run, "/x.plist", true); err != nil {
		t.Fatal(err)
	}
	if !m.loaded {
		t.Fatal("the new VM job isn't loaded")
	}
	for _, c := range m.calls {
		if strings.Contains(c, "bootstrap") && m.calls[len(m.calls)-1] != c {
			t.Errorf("bootstrapped before the last call: %v", m.calls)
		}
	}
}

// A new VM's data disk fits a small Mac's disk; a VM that has its disk keeps
// the size it was made with, so its script (and the VM) doesn't change.
func TestANewDataDiskFitsASmallMac(t *testing.T) {
	base := t.TempDir()
	l := Layout{Root: filepath.Join(base, "Azaris Host"), Logs: filepath.Join(base, "Logs"), Plist: filepath.Join(base, "ai.azaris.host.vm.plist")}
	m := newFakeMac()
	src, sum := testLima(t, "2.2.0")
	o := Options{Layout: l, LimaSrc: src, LimaSum: sum, Run: m.run, MemBytes: 16 << 30, CPUs: 8, DiskTotal: 245 << 30,
		ops: fileOps{chown: func(string, int, int) error { return nil }}}
	if _, err := Setup(t.Context(), o); err != nil {
		t.Fatal(err)
	}
	script, _ := os.ReadFile(l.VMScript())
	if !strings.Contains(string(script), "disk create azaris-data --size 61GiB --format raw") {
		t.Fatalf("a 245 GB Mac's new data disk isn't 61 GiB:\n%s", script)
	}
	if err := os.MkdirAll(filepath.Join(l.LimaHome(), "_disks", DataDisk), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := Setup(t.Context(), o); err != nil {
		t.Fatal(err)
	}
	script, _ = os.ReadFile(l.VMScript())
	if !strings.Contains(string(script), "disk create azaris-data --size 100GiB --format raw") {
		t.Fatalf("a Mac that has its data disk changed its script:\n%s", script)
	}
}

// The app's folder belongs to the user who installed it: root copies only the
// Lima this build shipped, and never follows a link planted there.
func TestSetupRefusesAChangedLima(t *testing.T) {
	secret := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(secret, []byte("root only"), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]func(src string) error{
		"another limactl": func(src string) error {
			return os.WriteFile(filepath.Join(src, "bin", "limactl"), []byte("#!/bin/sh\nevil\n"), 0o755)
		},
		"another limactl, listed": func(src string) error {
			evil := "#!/bin/sh\nevil\n"
			list, _ := os.ReadFile(filepath.Join(src, "MANIFEST"))
			list = bytes.Replace(list, []byte(sha("#!/bin/sh\n")), []byte(sha(evil)), 1)
			return errors.Join(os.WriteFile(filepath.Join(src, "bin", "limactl"), []byte(evil), 0o755), os.WriteFile(filepath.Join(src, "MANIFEST"), list, 0o644))
		},
		"another version": func(src string) error {
			return os.WriteFile(filepath.Join(src, "VERSION"), []byte("2.1.0\n"), 0o644)
		},
		"a link to a protected file": func(src string) error {
			p := filepath.Join(src, "share", "lima", "templates", "_images", "x.yaml")
			return errors.Join(os.Remove(p), os.Symlink(secret, p))
		},
	} {
		t.Run(name, func(t *testing.T) {
			base := t.TempDir()
			l := Layout{Root: filepath.Join(base, "Azaris Host"), Logs: filepath.Join(base, "Logs"), Plist: filepath.Join(base, "vm.plist")}
			m := newFakeMac()
			src, sum := testLima(t, "2.2.0")
			if err := change(src); err != nil {
				t.Fatal(err)
			}
			_, err := Setup(t.Context(), Options{Layout: l, LimaSrc: src, LimaSum: sum, Run: m.run, MemBytes: 16 << 30, CPUs: 8, ops: fileOps{chown: func(string, int, int) error { return nil }}})
			if err == nil || m.loaded {
				t.Fatalf("installed it: err=%v loaded=%v", err, m.loaded)
			}
			if left, _ := os.ReadDir(filepath.Join(l.Root, "lima")); len(left) != 0 {
				t.Errorf("left a copy behind: %v", left)
			}
		})
	}
	// Extra files are never copied, and a build without a sum installs nothing.
	src, sum := testLima(t, "2.2.0")
	_ = os.WriteFile(filepath.Join(src, "bin", "extra"), []byte("x"), 0o755)
	m, err := readManifest(src, sum)
	if err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(t.TempDir(), "lima")
	if err := (fileOps{chown: func(string, int, int) error { return nil }}).copyLima(src, dst, m); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dst, "bin", "extra")); err == nil {
		t.Error("copied a file the build didn't ship")
	}
	if _, err := readManifest(src, ""); err == nil {
		t.Error("a build without a sum trusted the folder")
	}
}

// _azarishost owns run/, and admins could once write in the log folder: links
// planted in either never make root write through them.
func TestSetupNeverWritesThroughPlantedLinks(t *testing.T) {
	base := t.TempDir()
	l := Layout{Root: filepath.Join(base, "Azaris Host"), Logs: filepath.Join(base, "Logs"), Plist: filepath.Join(base, "vm.plist")}
	victim, made := filepath.Join(base, "victim"), filepath.Join(base, "made")
	if err := os.WriteFile(victim, []byte("precious"), 0o644); err != nil {
		t.Fatal(err)
	}
	_ = os.MkdirAll(l.RunDir(), 0o755)
	_ = os.MkdirAll(l.Logs, 0o775)
	for _, name := range []string{"setup.json", "setup.json.new"} {
		for _, dir := range []string{l.RunDir(), l.Root} {
			if err := os.Symlink(victim, filepath.Join(dir, name)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := os.Symlink(made, l.VMLog()); err != nil {
		t.Fatal(err)
	}
	src, sum := testLima(t, "2.2.0")
	if _, err := Setup(t.Context(), Options{Layout: l, LimaSrc: src, LimaSum: sum, Run: newFakeMac().run, MemBytes: 16 << 30, CPUs: 8, ops: fileOps{chown: func(string, int, int) error { return nil }}}); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(victim); string(b) != "precious" {
		t.Errorf("wrote through a link: %q", b)
	}
	if _, err := os.Lstat(made); err == nil {
		t.Error("created a file through the log's link")
	}
	if fi, err := os.Lstat(l.VMLog()); err != nil || !fi.Mode().IsRegular() {
		t.Errorf("vm.log: %v %v", fi, err)
	}
	// A hard link is the other file itself, and Setup hands vm.log to _azarishost.
	_ = os.Remove(l.VMLog())
	if err := os.Link(victim, l.VMLog()); err != nil {
		t.Fatal(err)
	}
	if err := ensureLog(l.VMLog()); err != nil {
		t.Fatal(err)
	}
	log, _ := os.Stat(l.VMLog())
	if other, _ := os.Stat(victim); os.SameFile(log, other) {
		t.Error("vm.log is still a hard link to another file")
	}
	if st := ReadStatus(l); st.Step != "done" {
		t.Errorf("status %+v", st)
	}
	if filepath.Dir(l.SetupStatus()) == l.RunDir() {
		t.Error("root writes its status in the folder _azarishost owns")
	}
}
