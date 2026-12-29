package hostruntime

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hosttunnel"
)

const testAgent = "0b6f2a4e-3c1d-4e5f-8a9b-0c1d2e3f4a5b"

func TestGuestScriptsAreValidShell(t *testing.T) {
	for name, script := range map[string]string{
		"start":        startScript,
		"fence":        fenceScript,
		"install":      installGuestScript("azaris-data"),
		"activate":     activateScript(testAgent, "1be88ec6c16af394170077f4dc5080e3", 3),
		"stage":        stageScript(testAgent, "1be88ec6c16af394170077f4dc5080e3"),
		"remove":       removeScript(testAgent, false),
		"remove-erase": removeScript(testAgent, true),
	} {
		f := filepath.Join(t.TempDir(), name+".sh")
		if err := os.WriteFile(f, []byte(script), 0o644); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("/bin/sh", "-n", f).CombinedOutput(); err != nil {
			t.Errorf("%s: %v %s", name, err, out)
		}
	}
}

func TestUnitNeverSkipsOrGivesUp(t *testing.T) {
	if strings.Contains(unitFile, "ConditionPathExists") {
		t.Error("a path condition is checked before Lima mounts the data disk and skips the agent for good")
	}
	for _, want := range []string{"StartLimitIntervalSec=0", "Restart=always", "Requires=containerd.service", "ExecStart=/usr/local/lib/azaris/start.sh %i"} {
		if !strings.Contains(unitFile, want) {
			t.Errorf("unit lacks %s", want)
		}
	}
	if !strings.Contains(startScript, `while [ ! -f "$A/boot/current/manifest.json" ]`) {
		t.Error("start script doesn't wait for the data disk")
	}
	if !strings.Contains(startScript, "--pull=never") || !strings.Contains(startScript, ":/azaris/bundle:ro") {
		t.Error("start script must never pull and must bind the bundle read-only")
	}
	// A blank line after a "\" ends the command: the volumes and image
	// after it would run as a separate (failing) command.
	if strings.Contains(startScript, "\\\n\n") || !strings.Contains(startScript, `:$API_PORT" \`+"\n"+`  -p`) {
		t.Error("nerdctl run's continuation lines are broken")
	}
	if strings.Contains(startScript, "--network host") {
		t.Error("agents share the VM: each needs its own network, or their ports collide")
	}
	// Every published port is on the VM's loopback only, at its slot port.
	for i, want := range []string{
		`-p "127.0.0.1:$((10000 + SLOT * 10 + 0)):$API_PORT"`,
		`-p "127.0.0.1:$((10000 + SLOT * 10 + 1)):9379"`,
		`-p "127.0.0.1:$((10000 + SLOT * 10 + 5)):8090"`,
	} {
		if !strings.Contains(startScript, want) {
			t.Errorf("start script lacks publish %d: %s", i, want)
		}
	}
	if strings.Count(startScript, `-p "127.0.0.1:`) != len(AgentPorts) || strings.Count(startScript, `  -p "`) != len(AgentPorts) || strings.Contains(startScript, `-p "0.0.0.0`) {
		t.Error("the container publishes something other than AgentPorts on the loopback")
	}
}

// TestStartScriptRefusesBadInput runs the start script's guards for real:
// an agent id or slot that could escape its directory or its port.
func TestStartScriptRefusesBadInput(t *testing.T) {
	f := filepath.Join(t.TempDir(), "start.sh")
	if err := os.WriteFile(f, []byte(startScript), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", "../etc", "ABC", "x; reboot"} {
		out, err := exec.Command("/bin/sh", f, id).CombinedOutput()
		if err == nil || !strings.Contains(string(out), "bad agent id") {
			t.Errorf("id %q: %v %s", id, err, out)
		}
	}
}

func TestActivateRefusesBadInput(t *testing.T) {
	l := Lima{Limactl: "/nonexistent"}
	for _, rev := range []string{"", "../etc", "1be88ec6; reboot", "ABCDEF0123456789"} {
		if err := l.Activate(t.Context(), t.TempDir(), testAgent, rev, 1); err == nil || !strings.Contains(err.Error(), "bad bundle rev") {
			t.Errorf("rev %q: %v", rev, err)
		}
	}
	for _, id := range []string{"", "../x", strings.ToUpper(testAgent), testAgent + "\n"} {
		if err := l.Activate(t.Context(), t.TempDir(), id, "1be88ec6c16af394170077f4dc5080e3", 1); err == nil || !strings.Contains(err.Error(), "bad agent id") {
			t.Errorf("id %q: %v", id, err)
		}
		if err := l.Remove(t.Context(), id, true); err == nil {
			t.Errorf("remove id %q accepted", id)
		}
	}
	for _, slot := range []int{0, -1, MaxSlots + 1} {
		if err := l.Activate(t.Context(), t.TempDir(), testAgent, "1be88ec6c16af394170077f4dc5080e3", slot); err == nil || !strings.Contains(err.Error(), "bad slot") {
			t.Errorf("slot %d: %v", slot, err)
		}
	}
	if err := l.Stage(t.Context(), t.TempDir(), testAgent, "../etc"); err == nil || !strings.Contains(err.Error(), "bad bundle rev") {
		t.Errorf("stage rev: %v", err)
	}
	if err := l.Stage(t.Context(), t.TempDir(), "../x", "1be88ec6c16af394170077f4dc5080e3"); err == nil || !strings.Contains(err.Error(), "bad agent id") {
		t.Errorf("stage id: %v", err)
	}
}

// A stage flips the agent's current bundle and nothing else: the container
// running now keeps running, and its slot stays as recorded.
func TestStageFlipsCurrentWithoutARestart(t *testing.T) {
	s := stageScript(testAgent, "1be88ec6c16af394170077f4dc5080e3")
	for _, want := range []string{"tar -x --no-same-owner -C /mnt/azaris/agents/" + testAgent + "/boot", "mv -T /mnt/azaris/agents/" + testAgent + "/boot/current.new /mnt/azaris/agents/" + testAgent + "/boot/current", "sync"} {
		if !strings.Contains(s, want) {
			t.Errorf("stage lacks %q:\n%s", want, s)
		}
	}
	for _, never := range []string{"systemctl", "nerdctl", "/slot"} {
		if strings.Contains(s, never) {
			t.Errorf("stage touches %q:\n%s", never, s)
		}
	}
	if a := activateScript(testAgent, "1be88ec6c16af394170077f4dc5080e3", 3); !strings.Contains(a, "systemctl restart "+unitFor(testAgent)) || !strings.Contains(a, "printf '%s\\n' 3 > ") {
		t.Errorf("activate lost its slot or restart:\n%s", a)
	}
}

func TestRemoveKeepsTheHomeUnlessErased(t *testing.T) {
	keep := removeScript(testAgent, false)
	if strings.Contains(keep, "trash") || strings.Contains(keep, "/data") {
		t.Errorf("remove without erase touches the home:\n%s", keep)
	}
	erase := removeScript(testAgent, true)
	if strings.Contains(erase, "rm -rf "+guestAgents+"/"+testAgent+"\n") || !strings.Contains(erase, "mv "+guestAgents+"/"+testAgent+" "+guestTrash) {
		t.Errorf("erase must move the home to the trash, never delete it:\n%s", erase)
	}
}

func TestNormalizeImage(t *testing.T) {
	d := "@sha256:" + strings.Repeat("a", 64)
	for in, want := range map[string]string{
		"nousresearch/hermes-agent" + d: "docker.io/nousresearch/hermes-agent" + d,
		"alpine" + d:                    "docker.io/library/alpine" + d,
		"ghcr.io/x/y" + d:               "ghcr.io/x/y" + d,
		"localhost:5000/x" + d:          "localhost:5000/x" + d,
		"registry.example:443/app" + d:  "registry.example:443/app" + d,
	} {
		if got := NormalizeImage(in); got != want {
			t.Errorf("%s: got %s want %s", in, got, want)
		}
	}
	if err := (Lima{Limactl: "/nonexistent"}).Pull(t.Context(), "nousresearch/hermes-agent:latest"); err == nil {
		t.Error("pulled a tag")
	}
	if err := (Lima{Limactl: "/nonexistent"}).Pull(t.Context(), "x'; reboot; '"+d); err == nil {
		t.Error("pulled an image ref with shell in it")
	}
}

func TestTarDirRefusesSymlinks(t *testing.T) {
	root := t.TempDir()
	rev := filepath.Join(root, "abc")
	_ = os.MkdirAll(rev, 0o755)
	_ = os.WriteFile(filepath.Join(rev, "manifest.json"), []byte("{}"), 0o644)
	if _, err := tarDir(root, "abc"); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink("/etc/passwd", filepath.Join(rev, "leak"))
	if _, err := tarDir(root, "abc"); err == nil {
		t.Fatal("symlink archived")
	}
}

func TestDiskNamesLimaWontReformat(t *testing.T) {
	for _, ok := range []string{"azaris-data", "azdata", "a"} {
		if err := CheckDiskName(ok); err != nil {
			t.Errorf("%s refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"azaris-dev-data", "azaris-data2", "", "Azaris", "a/b", "-x"} {
		if CheckDiskName(bad) == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if err := (Lima{Limactl: "/nonexistent", DataDisk: "azaris-dev-data"}).InstallGuest(t.Context()); err == nil || !strings.Contains(err.Error(), "reformats") {
		t.Errorf("InstallGuest with a long disk name: %v", err)
	}
	if err := (Lima{Limactl: "/nonexistent", DataDisk: "azaris-dev-data"}).SetRunning(t.Context(), testAgent, true); err == nil || !strings.Contains(err.Error(), "reformats") {
		t.Errorf("SetRunning with a long disk name: %v", err)
	}
	if _, err := RenderTemplate(VMConfig{CPUs: 4, MemoryGiB: 8, DiskGiB: 60, DataDisk: "azaris-dev-data"}); err == nil {
		t.Error("template rendered with a disk name Lima would reformat")
	}
}

func TestTemplateForwardsOnlyAgentSlots(t *testing.T) {
	y, err := RenderTemplate(SizeVM(32<<30, 12, "azaris-data"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"cpus: 6\n", "memory: 24GiB\n", "mounts: []", "loadDotSSHPubKeys: false", "- name: azaris-data",
		"\n- {\"guestIP\": \"127.0.0.1\", \"guestPort\": 10010, \"hostSocket\": \"{{.Dir}}/sock/agent-1-8642.sock\"}\n",
		"\n- {\"guestIP\": \"127.0.0.1\", \"guestPort\": 10015, \"hostSocket\": \"{{.Dir}}/sock/agent-1-8090.sock\"}\n",
		"\n- {\"guestIP\": \"127.0.0.1\", \"guestPort\": 10640, \"hostSocket\": \"{{.Dir}}/sock/agent-64-8642.sock\"}\n",
		"\n- {\"guestPortRange\": [1, 65535], \"guestIP\": \"0.0.0.0\", \"guestIPMustBeZero\": false, \"proto\": \"any\", \"ignore\": true}\nprovision:",
	} {
		if !strings.Contains(y, want) {
			t.Errorf("template lacks %q", want)
		}
	}
	// The slot rules must come before the catch-all ignores (first match wins).
	if strings.Index(y, "agent-64-8090.sock") > strings.Index(y, `"ignore": true`) {
		t.Error("an ignore rule precedes a slot forward")
	}
	if strings.Count(y, "hostSocket") != MaxSlots*len(AgentPorts) || strings.Count(y, `"ignore": true`) != 2 {
		t.Errorf("want %d forwards and 2 ignores, got %d and %d", MaxSlots*len(AgentPorts), strings.Count(y, "hostSocket"), strings.Count(y, `"ignore": true`))
	}
	// Unix socket paths are capped at 104 bytes on macOS.
	longest := fmt.Sprintf("/Library/Application Support/Azaris Host/vm/lima/azaris-vm/sock/agent-%d-8642.sock", MaxSlots)
	if len(longest) >= 104 {
		t.Errorf("socket path %d bytes", len(longest))
	}
	if GuestPort(3, 9379) != 10031 || GuestPort(3, 22) != 0 {
		t.Error("GuestPort")
	}
	// The last slot's ports stay below the guest's ephemeral ports (32768+),
	// where a container's outbound connections could take them.
	if p := GuestPort(MaxSlots, AgentPorts[len(AgentPorts)-1]); p >= 32768 {
		t.Errorf("slot %d publishes on %d", MaxSlots, p)
	}
}

// TestPortForwardsExprMatchesTheTemplate: limactl edit gives an existing VM
// exactly the template's rules, in the template's order.
func TestPortForwardsExprMatchesTheTemplate(t *testing.T) {
	expr := PortForwardsExpr()
	list, ok := strings.CutPrefix(expr, ".portForwards = ")
	if !ok {
		t.Fatalf("expr: %.60s", expr)
	}
	// Plain JSON, the literal form Lima's own --set flags build
	// ([{"key": value}, ...]).
	var rules []map[string]any
	if err := json.Unmarshal([]byte(list), &rules); err != nil {
		t.Fatal(err)
	}
	if len(rules) != MaxSlots*len(AgentPorts)+2 {
		t.Fatalf("%d rules", len(rules))
	}
	last := AgentPorts[len(AgentPorts)-1]
	if r := rules[len(rules)-3]; r["guestPort"] != float64(GuestPort(MaxSlots, last)) || r["hostSocket"] != fmt.Sprintf("{{.Dir}}/sock/agent-%d-%d.sock", MaxSlots, last) {
		t.Errorf("last slot rule %v", r)
	}
	for _, r := range rules[len(rules)-2:] {
		if r["ignore"] != true {
			t.Errorf("rules end with %v, not the ignores", r)
		}
	}
	y, err := RenderTemplate(SizeVM(32<<30, 12, "azaris-data"))
	if err != nil {
		t.Fatal(err)
	}
	var inTemplate []string
	for _, line := range strings.Split(y, "\n") {
		if r, ok := strings.CutPrefix(line, "- {\"guest"); ok {
			inTemplate = append(inTemplate, "{\"guest"+r)
		}
	}
	if got := strings.Split(strings.Trim(list, "[]\n"), ",\n"); !slices.Equal(got, inTemplate) {
		t.Errorf("expr has %d rules, template %d, or they differ", len(got), len(inTemplate))
	}
}

func TestSizeVM(t *testing.T) {
	for _, c := range []struct {
		mem      uint64
		cpus     int
		wantMem  int
		wantCPUs int
	}{
		{8 << 30, 8, 6, 4},
		{16 << 30, 10, 12, 5},
		{24 << 30, 10, 18, 5},
		{64 << 30, 24, 24, 8},
		{128 << 30, 2, 24, 2},
	} {
		got := SizeVM(c.mem, c.cpus, "azaris-data")
		if got.MemoryGiB != c.wantMem || got.CPUs != c.wantCPUs {
			t.Errorf("SizeVM(%d GiB, %d) = %+v", c.mem>>30, c.cpus, got)
		}
	}
}

// runStart runs the start script for id against a fake guest under root,
// with a nerdctl that records its arguments; it returns them. The fence
// runs against a fake iptables (fakeIptables); every iptables and nerdctl
// call lands in root/calls, in order.
func runStart(t *testing.T, root, id string, manifest string) (string, error) {
	t.Helper()
	agents := filepath.Join(root, "agents")
	rev := filepath.Join(agents, id, "boot", "r1")
	if err := os.MkdirAll(rev, 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(rev, "manifest.json"), []byte(manifest), 0o644)
	_ = os.WriteFile(filepath.Join(rev, "image"), []byte("img@sha256:"+strings.Repeat("a", 64)+"\n"), 0o644)
	_ = os.Symlink("r1", filepath.Join(agents, id, "boot", "current"))
	_ = os.WriteFile(filepath.Join(agents, id, "slot"), []byte("3\n"), 0o644)
	bin := fakeIptables(t, root)
	nerd := filepath.Join(bin, "nerdctl")
	log := filepath.Join(root, "args")
	_ = os.WriteFile(nerd, []byte("#!/bin/sh\necho \"nerdctl $1\" >> "+filepath.Join(root, "calls")+"\n[ \"$1\" = rm ] && exit 0\necho \"$@\" > "+log+"\n"), 0o755)
	fence := filepath.Join(root, "fence.sh")
	_ = os.WriteFile(fence, []byte(strings.ReplaceAll(fenceScript, "/usr/sbin/", bin+"/")), 0o755)
	script := strings.NewReplacer(guestAgents, agents, "/usr/local/bin/nerdctl", nerd, guestFence, fence).Replace(startScript)
	f := filepath.Join(root, "start.sh")
	_ = os.WriteFile(f, []byte(script), 0o755)
	out, err := exec.Command("/bin/sh", f, id).CombinedOutput()
	if err != nil {
		return string(out), err
	}
	args, _ := os.ReadFile(log)
	return string(args), nil
}

// fakeIptables writes root/bin/iptables and iptables-restore, which log
// their calls to root/calls. iptables-restore keeps its input in
// root/raw.rules; iptables keeps PREROUTING's jumps in root/prerouting (one
// rule per line), answering -C from it. root/break-restore and
// root/break-jump make the restore or the jump's insert fail.
func fakeIptables(t *testing.T, root string) string {
	t.Helper()
	bin := filepath.Join(root, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	q := func(p string) string { return "'" + filepath.Join(root, p) + "'" }
	restore := `#!/bin/sh
echo "iptables-restore $*" >> ` + q("calls") + `
[ ! -e ` + q("break-restore") + ` ] || { echo "iptables-restore: line 3 failed" >&2; exit 1; }
cat > ` + q("raw.rules") + `
`
	ipt := `#!/bin/sh
echo "iptables $*" >> ` + q("calls") + `
a="$*"
case "$a" in
"-w -t raw -C PREROUTING "*) grep -qxF -- "${a#"-w -t raw -C PREROUTING "}" ` + q("prerouting") + ` 2>/dev/null ;;
"-w -t raw -I PREROUTING 1 "*)
  [ ! -e ` + q("break-jump") + ` ] || { echo "iptables: No chain/target/match by that name." >&2; exit 1; }
  echo "${a#"-w -t raw -I PREROUTING 1 "}" >> ` + q("prerouting") + ` ;;
*) echo "iptables: unexpected $a" >&2; exit 2 ;;
esac
`
	for name, s := range map[string]string{"iptables-restore": restore, "iptables": ipt} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte(s), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return bin
}

func readLines(t *testing.T, path string) []string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if len(b) == 0 {
		return nil
	}
	return strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
}

// TestStartScriptFencesTheMacOffFirst: before an agent's container starts,
// the guest drops every packet from a container to the Mac's loopback but
// Agent Chrome's DevTools relay and DNS; re-running it changes nothing.
func TestStartScriptFencesTheMacOffFirst(t *testing.T) {
	root := t.TempDir()
	manifest := `{"format":1,"api_port":8642,"home_mount":"/opt/data"}`
	if out, err := runStart(t, root, testAgent, manifest); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	jump := "-d " + hosttunnel.MacHostAddr + "/32 -j AZARIS-HOST"
	want := []string{
		"iptables-restore --noflush -w",
		"iptables -w -t raw -C PREROUTING " + jump,
		"iptables -w -t raw -I PREROUTING 1 " + jump,
		"nerdctl rm",
		"nerdctl run",
	}
	if got := readLines(t, filepath.Join(root, "calls")); !slices.Equal(got, want) {
		t.Fatalf("calls:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	rules := "*raw\n" +
		":AZARIS-HOST - [0:0]\n" +
		"-A AZARIS-HOST -p tcp -m tcp --dport " + strconv.Itoa(hosttunnel.CDPPort) + " -j RETURN\n" +
		"-A AZARIS-HOST -p udp -m udp --dport 53 -j RETURN\n" +
		"-A AZARIS-HOST -p tcp -m tcp --dport 53 -j RETURN\n" +
		"-A AZARIS-HOST -j DROP\n" +
		"COMMIT\n"
	if got, _ := os.ReadFile(filepath.Join(root, "raw.rules")); string(got) != rules {
		t.Fatalf("raw rules:\n%s\nwant:\n%s", got, rules)
	}

	// The next start refills the chain and leaves the one jump to it.
	_ = os.Remove(filepath.Join(root, "calls"))
	other := "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"
	if out, err := runStart(t, root, other, manifest); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if got := readLines(t, filepath.Join(root, "calls")); !slices.Equal(got, slices.Delete(slices.Clone(want), 2, 3)) {
		t.Fatalf("second start's calls:\n%s", strings.Join(got, "\n"))
	}
	if got := readLines(t, filepath.Join(root, "prerouting")); !slices.Equal(got, []string{jump}) {
		t.Fatalf("PREROUTING jumps: %q", got)
	}
}

// TestStartScriptWontStartUnfenced: an agent whose fence can't be put up
// never starts (systemd retries the unit, and the journal says why).
func TestStartScriptWontStartUnfenced(t *testing.T) {
	for _, broken := range []string{"break-restore", "break-jump"} {
		root := t.TempDir()
		_ = os.WriteFile(filepath.Join(root, broken), nil, 0o644)
		out, err := runStart(t, root, testAgent, `{"format":1,"api_port":8642,"home_mount":"/opt/data"}`)
		if err == nil || !strings.Contains(out, "azaris: can't wall the Mac off from agents") || !strings.Contains(out, "not starting "+testAgent) {
			t.Errorf("%s: %v %s", broken, err, out)
		}
		for _, call := range readLines(t, filepath.Join(root, "calls")) {
			if strings.HasPrefix(call, "nerdctl") {
				t.Errorf("%s: ran %s unfenced", broken, call)
			}
		}
	}

	// A guest without iptables at all.
	f := filepath.Join(t.TempDir(), "fence.sh")
	_ = os.WriteFile(f, []byte(strings.ReplaceAll(fenceScript, "/usr/sbin/", "/nonexistent/")), 0o755)
	if out, err := exec.Command("/bin/sh", f).CombinedOutput(); err == nil || !strings.Contains(string(out), "can't wall the Mac off") {
		t.Errorf("fence without iptables: %v %s", err, out)
	}
}

// TestInstallFencesRunningAgents: laying the guest scripts down (every
// install, import, prepare and start) also fences containers already
// running, and fails if it can't.
func TestInstallFencesRunningAgents(t *testing.T) {
	root := t.TempDir()
	bin := fakeIptables(t, root)
	_ = os.WriteFile(filepath.Join(bin, "systemctl"), []byte("#!/bin/sh\n"), 0o755)
	for _, d := range []string{"systemd", "lima-azaris-data"} {
		_ = os.MkdirAll(filepath.Join(root, d), 0o755)
	}
	script := strings.NewReplacer(
		guestLib, filepath.Join(root, "lib"),
		"/etc/systemd/system", filepath.Join(root, "systemd"),
		"/mnt/lima-", filepath.Join(root, "lima-"),
		GuestRoot, filepath.Join(root, "azaris"),
		"systemctl", filepath.Join(bin, "systemctl"),
		"/usr/sbin/", bin+"/",
	).Replace(installGuestScript("azaris-data"))
	install := func() (string, error) {
		out, err := exec.Command("/bin/sh", "-c", script).CombinedOutput()
		return string(out), err
	}
	for i := range 2 {
		if out, err := install(); err != nil {
			t.Fatalf("install %d: %v %s", i, err, out)
		}
	}
	if fi, err := os.Stat(filepath.Join(root, "lib", "fence.sh")); err != nil || fi.Mode().Perm() != 0o755 {
		t.Fatalf("fence.sh: %v %v", fi, err)
	}
	if got := readLines(t, filepath.Join(root, "prerouting")); len(got) != 1 {
		t.Errorf("PREROUTING jumps after two installs: %q", got)
	}
	if calls := readLines(t, filepath.Join(root, "calls")); len(calls) != 5 || calls[0] != "iptables-restore --noflush -w" || calls[3] != calls[0] {
		t.Errorf("install's fence calls: %q", calls)
	}
	_ = os.WriteFile(filepath.Join(root, "break-restore"), nil, 0o644)
	if out, err := install(); err == nil || !strings.Contains(out, "can't wall the Mac off") {
		t.Errorf("install with a broken fence: %v %s", err, out)
	}
	if !strings.Contains(startScript, "\n"+guestFence+" || {") {
		t.Error("start script doesn't fence")
	}
}

func TestStartScriptMountsAProfileInItsMainAgentsHome(t *testing.T) {
	root := t.TempDir()
	main := "0b6f2a4e-3c1d-4e5f-8a9b-0c1d2e3f4a5b"
	prof := "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"
	if err := os.MkdirAll(filepath.Join(root, "agents", main, "data", "profiles", "9a1b2c3d4e5f4a6b8c7d0e1f"), 0o755); err != nil {
		t.Fatal(err)
	}
	args, err := runStart(t, root, prof, `{"format":1,"api_port":8642,"home_mount":"/opt/data","home_of":"`+main+`","profile":"9a1b2c3d4e5f4a6b8c7d0e1f"}`)
	if err != nil {
		t.Fatalf("%v: %s", err, args)
	}
	shared := filepath.Join(root, "agents", main, "data")
	if !strings.Contains(args, "-v "+shared+"/profiles/9a1b2c3d4e5f4a6b8c7d0e1f:/opt/data -v "+shared+":/opt/host ") {
		t.Fatalf("profile mounts: %s", args)
	}
	if _, err := os.Stat(filepath.Join(root, "agents", prof, "data")); err == nil {
		t.Error("made a home of its own for a profile")
	}

	// An agent of its own mounts its own home.
	solo := "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"
	args, err = runStart(t, root, solo, `{"format":1,"api_port":8642,"home_mount":"/opt/data"}`)
	if err != nil || !strings.Contains(args, "-v "+filepath.Join(root, "agents", solo, "data")+":/opt/data -v ") || strings.Contains(args, "/opt/host") {
		t.Fatalf("own home: %v %s", err, args)
	}

	// A profile whose folder never arrived, or a forged name, doesn't start.
	bad := "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a"
	if _, err := runStart(t, root, bad, `{"format":1,"api_port":8642,"home_mount":"/opt/data","home_of":"`+main+`","profile":"../../x"}`); err == nil {
		t.Error("started with a forged profile name")
	}
}

func TestEachContainerLeavesTheVMAGiBOfMemory(t *testing.T) {
	start := strings.Index(startScript, "MEM_KB=")
	end := strings.Index(startScript, "MEM_MB=2048\n")
	if start < 0 || end < 0 {
		t.Fatal("start.sh has no memory limit")
	}
	if !strings.Contains(startScript, `--memory "${MEM_MB}m" --memory-swap "${MEM_MB}m"`) {
		t.Fatal("start.sh doesn't pass the limit to nerdctl run")
	}
	snippet := startScript[start:end+len("MEM_MB=2048\n")] + "echo $MEM_MB\n"
	for _, c := range []struct{ meminfo, want string }{
		{"MemTotal:       12245432 kB\nMemFree: 1 kB\n", "10934"}, // a 12 GiB VM
		{"MemTotal:        2097152 kB\n", "2048"},                 // never under 2 GiB
		{"garbage\n", "2048"},
	} {
		f := filepath.Join(t.TempDir(), "meminfo")
		if err := os.WriteFile(f, []byte(c.meminfo), 0o644); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command("/bin/sh", "-c", snippet)
		cmd.Env = append(os.Environ(), "AZARIS_MEMINFO="+f)
		out, err := cmd.CombinedOutput()
		if err != nil || strings.TrimSpace(string(out)) != c.want {
			t.Errorf("meminfo %q: got %q (%v), want %s", c.meminfo, out, err, c.want)
		}
	}
}
