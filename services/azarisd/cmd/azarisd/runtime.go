package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostbundle"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostinstall"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostipc"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostruntime"
)

// hostRuntime is the daemon's view of the VM and the agents in it.
type hostRuntime struct {
	lima   hostruntime.Lima
	layout hostinstall.Layout
	// startVM brings the VM up when nothing else does (dev builds run as
	// the developer, with no VM job); nil on a real Mac, where the VM's
	// LaunchDaemon owns it.
	startVM func(ctx context.Context) error

	mu   sync.Mutex // serializes installs, removes and state writes
	prep preparer

	// The platform tunnel (tunnel.go).
	keyMu      sync.Mutex
	tunnel     tunnelState
	tunnelKick chan struct{}
	// anyTunnel lets a dev build dial any ws(s) tunnel URL.
	anyTunnel bool
	// restart ends the daemon so its supervisor starts the binary on disk.
	restart func()
	// shellKey is the app's key for the Terminal tab's shell
	// (tunnel.go).
	shellKey macShellKey
	// viewKey is its key for the live view.
	viewKey macShellKey
}

// Timeouts, variables so tests can shorten them.
var (
	vmWait       = 3 * time.Minute  // an install waits this long for the VM
	prepareVM    = 20 * time.Minute // host.prepare: first boot downloads Ubuntu
	healthWait   = 3 * time.Minute  // an install waits this long for the agent
	pollInterval = 3 * time.Second
	retryTries   = 3               // a setup step's tries before it reports an error
	retryWait    = 5 * time.Second // then 10 s: more between each try
)

// ---- state -----------------------------------------------------------------

// placedAgent is one agent on this Mac, as the daemon recorded it.
type placedAgent struct {
	Slot      int       `json:"slot"`
	Rev       string    `json:"rev"`
	Name      string    `json:"name"`
	UpdatedAt time.Time `json:"updated_at"`
}

type hostState struct {
	Agents map[string]placedAgent `json:"agents"`
}

func (r *hostRuntime) loadState() (hostState, error) {
	st := hostState{Agents: map[string]placedAgent{}}
	b, err := os.ReadFile(r.layout.State())
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	if err := json.Unmarshal(b, &st); err != nil {
		return st, fmt.Errorf("state.json: %w", err)
	}
	if st.Agents == nil {
		st.Agents = map[string]placedAgent{}
	}
	return st, nil
}

func (r *hostRuntime) saveState(st hostState) error {
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(r.layout.State()), 0o700); err != nil {
		return err
	}
	tmp := r.layout.State() + ".new"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, r.layout.State())
}

// slotFor is id's slot: the one it has, else the lowest free one.
func (st hostState) slotFor(id string) (int, error) {
	if a, ok := st.Agents[id]; ok && a.Slot > 0 {
		return a.Slot, nil
	}
	used := map[int]bool{}
	for _, a := range st.Agents {
		used[a.Slot] = true
	}
	for n := 1; n <= hostruntime.MaxSlots; n++ {
		if !used[n] {
			return n, nil
		}
	}
	return 0, hostipc.Errorf(hostipc.CodeUnavailable, "This Mac already runs %d agents, the most it can.", hostruntime.MaxSlots)
}

func (r *hostRuntime) agentBundles(id string) string { return filepath.Join(r.layout.Bundles(), id) }

// ---- agents ----------------------------------------------------------------

// hostAgent is a client for one placed agent's API.
type hostAgent struct {
	ID     string
	Name   string
	client *hostruntime.Agent
}

func (r *hostRuntime) agent(id string) (*hostAgent, error) {
	if hostruntime.CheckAgentID(id) != nil {
		return nil, hostipc.Errorf(hostipc.CodeInvalid, "Bad agent id.")
	}
	st, err := r.loadState()
	if err != nil {
		return nil, err
	}
	a, ok := st.Agents[id]
	if !ok {
		return nil, hostipc.Errorf(hostipc.CodeUnavailable, "That agent isn't on this Mac.")
	}
	env, err := hostbundle.ReadEnv(filepath.Join(r.agentBundles(id), a.Rev))
	if err != nil {
		return nil, err
	}
	return &hostAgent{
		ID:     id,
		Name:   a.Name,
		client: &hostruntime.Agent{Socket: r.lima.AgentSocket(a.Slot, hostruntime.APIPort), APIKey: env["API_SERVER_KEY"]},
	}, nil
}

// fenceOnStart lays the guest scripts down once the VM is up after the
// daemon starts, and with them the firewall between agents and this Mac
// (hostruntime fence.sh). The daemon starts on every update, and a VM that
// came up first runs agents through the start.sh it already had, which may
// predate the fence: that must not wait for the platform's next operation.
func (r *hostRuntime) fenceOnStart(ctx context.Context) {
	if err := r.waitVM(ctx, fenceVMWait); err != nil {
		log.Printf("azarisd: guest scripts not refreshed: %v", err)
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.lima.InstallGuest(ctx); err != nil {
		log.Printf("azarisd: guest scripts: %v", err)
	}
}

// fenceVMWait outlasts a VM's first boot after a Mac restart.
const fenceVMWait = 30 * time.Minute

// waitVM waits for the VM to be running (starting it first in dev builds).
func (r *hostRuntime) waitVM(ctx context.Context, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if r.startVM != nil {
		if err := r.startVM(ctx); err != nil {
			return hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't start the VM: %v", err)
		}
	}
	for {
		st, err := r.lima.Status(ctx)
		guest := errors.New("not asked")
		if err == nil && st == hostruntime.VMRunning {
			// Running is the host agent; the guest may still be booting.
			if guest = r.lima.GuestReady(ctx); guest == nil {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			if err == nil && st == hostruntime.VMRunning {
				log.Printf("azarisd: VM running, guest not ready: %v", guest)
				return hostipc.Errorf(hostipc.CodeUnavailable, "The Azaris VM on this Mac is still starting up. Try again in a minute.")
			}
			return hostipc.Errorf(hostipc.CodeUnavailable, "The Azaris VM on this Mac isn't running yet (%s).", vmState(st, err))
		case <-time.After(pollInterval):
		}
	}
}

func vmState(st hostruntime.VMStatus, err error) string {
	if err != nil {
		return "unknown"
	}
	if st == hostruntime.VMMissing {
		return "being created"
	}
	return strings.ToLower(string(st))
}

// ensureImage pulls image into the VM unless it's already there.
func (r *hostRuntime) ensureImage(ctx context.Context, image string) error {
	return r.retry(ctx, "image", func() error {
		have, err := r.lima.HasImage(ctx, image)
		if err != nil {
			return err
		}
		if have {
			return nil
		}
		return r.lima.Pull(ctx, image)
	})
}

// retry runs one setup step up to retryTries times, waiting longer between
// each: a registry or download blip, or a guest still settling, passes on
// its own, and every step here is safe to run again (a pull resumes, the
// guest scripts and a home import replace what was there).
func (r *hostRuntime) retry(ctx context.Context, what string, fn func() error) error {
	for i := 1; ; i++ {
		err := fn()
		if err == nil || i >= retryTries {
			return err
		}
		wait := retryWait * time.Duration(i)
		log.Printf("azarisd: %s failed (try %d of %d), again in %s: %v", what, i, retryTries, wait, err)
		select {
		case <-ctx.Done():
			return err
		case <-time.After(wait):
		}
	}
}

// waitHealthy waits for agent id's API to answer /health.
func (r *hostRuntime) waitHealthy(ctx context.Context, a *hostAgent, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for {
		hctx, hcancel := context.WithTimeout(ctx, 5*time.Second)
		err := a.client.Healthy(hctx)
		hcancel()
		if err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(pollInterval):
		}
	}
}

// install stores b, starts its agent in its slot and waits for it to answer.
func (r *hostRuntime) install(ctx context.Context, b hostbundle.Bundle) (map[string]any, error) {
	if err := b.Validate(); err != nil {
		return nil, hostipc.Errorf(hostipc.CodeInvalid, "That agent can't run here: %v", err)
	}
	id := b.Env["HERMES_AGENT_ID"]
	if hostruntime.CheckAgentID(id) != nil {
		return nil, hostipc.Errorf(hostipc.CodeInvalid, "That agent can't run here: its bundle has no agent id.")
	}
	name := b.Env["API_SERVER_MODEL_NAME"]

	r.mu.Lock()
	rev, slot, err := r.installLocked(ctx, b, id, name)
	r.mu.Unlock()
	if err != nil {
		return nil, err
	}
	a, err := r.agent(id)
	if err != nil {
		return nil, err
	}
	if err := r.waitHealthy(ctx, a, healthWait); err != nil {
		logs, _ := r.lima.Logs(context.WithoutCancel(ctx), id, 15)
		return nil, hostipc.Errorf(hostipc.CodeUnavailable, "%s didn't start on this Mac within %s. Its last log lines:\n%s", displayName(name), healthWait, strings.TrimSpace(logs))
	}
	return map[string]any{"agent_id": id, "name": name, "rev": rev, "slot": slot, "healthy": true}, nil
}

func (r *hostRuntime) installLocked(ctx context.Context, b hostbundle.Bundle, id, name string) (string, int, error) {
	if err := r.waitVM(ctx, vmWait); err != nil {
		return "", 0, err
	}
	if err := r.retry(ctx, "guest scripts", func() error { return r.lima.InstallGuest(ctx) }); err != nil {
		return "", 0, hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't prepare the VM: %v", err)
	}
	if err := r.ensureImage(ctx, b.Image); err != nil {
		return "", 0, hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't download the agent runtime: %v", err)
	}
	rev, err := hostbundle.Write(r.agentBundles(id), b)
	if err != nil {
		return "", 0, err
	}
	st, err := r.loadState()
	if err != nil {
		return "", 0, err
	}
	slot, err := st.slotFor(id)
	if err != nil {
		return "", 0, err
	}
	if err := r.lima.Activate(ctx, r.agentBundles(id), id, rev, slot); err != nil {
		return "", 0, hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't start %s on this Mac: %v", displayName(name), err)
	}
	st.Agents[id] = placedAgent{Slot: slot, Rev: rev, Name: name, UpdatedAt: time.Now().UTC()}
	if err := r.saveState(st); err != nil {
		return "", 0, err
	}
	pruneBundles(r.agentBundles(id), rev, 3)
	return rev, slot, nil
}

// stage stores b as the bundle its agent, already placed here, boots from
// next, without restarting it: the platform changed the agent's home in
// place, and every container start rebuilds the home from the current bundle,
// so a VM reboot or a unit restart would otherwise put the old one back. It
// answers the rev now current.
func (r *hostRuntime) stage(ctx context.Context, b hostbundle.Bundle) (string, error) {
	if err := b.Validate(); err != nil {
		return "", hostipc.Errorf(hostipc.CodeInvalid, "That agent can't run here: %v", err)
	}
	id := b.Env["HERMES_AGENT_ID"]
	if hostruntime.CheckAgentID(id) != nil {
		return "", hostipc.Errorf(hostipc.CodeInvalid, "That agent can't run here: its bundle has no agent id.")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	st, err := r.loadState()
	if err != nil {
		return "", err
	}
	a, ok := st.Agents[id]
	if !ok {
		return "", hostipc.Errorf(hostipc.CodeUnavailable, "That agent isn't on this Mac.")
	}
	if err := r.waitVM(ctx, vmWait); err != nil {
		return "", err
	}
	// The next start runs with --pull=never: its image must be here first.
	if err := r.ensureImage(ctx, b.Image); err != nil {
		return "", hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't download the agent runtime: %v", err)
	}
	rev, err := hostbundle.Write(r.agentBundles(id), b)
	if err != nil {
		return "", err
	}
	if rev == a.Rev {
		return rev, nil
	}
	if err := r.lima.Stage(ctx, r.agentBundles(id), id, rev); err != nil {
		return "", hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't store %s's new setup on this Mac: %v", displayName(a.Name), err)
	}
	a.Rev, a.UpdatedAt = rev, time.Now().UTC()
	if name := b.Env["API_SERVER_MODEL_NAME"]; name != "" {
		a.Name = name
	}
	st.Agents[id] = a
	if err := r.saveState(st); err != nil {
		return "", err
	}
	pruneBundles(r.agentBundles(id), rev, 3)
	return rev, nil
}

// importHome lays down agent id's home from a moved agent's archive, before
// its first install here, less any platform credentials it carried
// (importExcludedFiles).
func (r *hostRuntime) importHome(ctx context.Context, id, url, sha string) error {
	if hostruntime.CheckAgentID(id) != nil {
		return hostipc.Errorf(hostipc.CodeInvalid, "Bad agent id.")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.waitVM(ctx, vmWait); err != nil {
		return err
	}
	if err := r.retry(ctx, "guest scripts", func() error { return r.lima.InstallGuest(ctx) }); err != nil {
		return hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't prepare the VM: %v", err)
	}
	if err := r.retry(ctx, "home import", func() error { return r.lima.ImportHome(ctx, id, url, sha) }); err != nil {
		return hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't bring the agent's data over: %v", err)
	}
	// hostruntime's guest layout: the agent's home is agents/<id>/data.
	if _, err := r.lima.Root(ctx, nil, scrubImportedHomeScript(hostruntime.GuestRoot+"/agents/"+id+"/data")); err != nil {
		return hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't bring the agent's data over: %v", err)
	}
	return nil
}

// importExcludedFiles and importExcludedDirs belong to Azaris Cloud, not to
// the agent's home: service credentials, a plan sign-in the owner repeats here,
// and files Azaris support attached. Cloud leaves them out of the archive. An
// import removes any that came anyway, before the agent's first start.
var (
	importExcludedFiles = []string{"honcho.json", "google_token.json", "google_accounts.json", ".azaris-integrations.json", ".credentials.json"}
	importExcludedDirs  = []string{"hooks/azaris-auth-sync", ".azaris/hot-integrations", "uploads/.azaris-admin"}
)

// scrubImportedHomeScript removes them from the home at dir, at any depth:
// files by name (and their name.* copies), directories by their path under
// a home (its root or a profile's).
func scrubImportedHomeScript(dir string) string {
	var paths, names []string
	for _, d := range importExcludedDirs {
		paths = append(paths, "-path '*/"+d+"'")
	}
	for _, f := range importExcludedFiles {
		names = append(names, "-name '"+f+"'", "-name '"+f+".*'")
	}
	return "set -eu\nD='" + dir + "'\n[ -d \"$D\" ] || exit 0\n" +
		`find "$D" \( ` + strings.Join(paths, " -o ") + ` \) -prune -exec rm -rf {} + -o ! -type d \( ` + strings.Join(names, " -o ") + ` \) -exec rm -f {} +` +
		"\nsync\n"
}

// remove stops agent id and forgets it; erase also moves its home to the
// VM's trash.
func (r *hostRuntime) remove(ctx context.Context, id string, erase bool) error {
	if hostruntime.CheckAgentID(id) != nil {
		return hostipc.Errorf(hostipc.CodeInvalid, "Bad agent id.")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.waitVM(ctx, vmWait); err != nil {
		return err
	}
	if err := r.lima.Remove(ctx, id, erase); err != nil {
		return hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't stop that agent: %v", err)
	}
	st, err := r.loadState()
	if err != nil {
		return err
	}
	delete(st.Agents, id)
	if err := r.saveState(st); err != nil {
		return err
	}
	return os.RemoveAll(r.agentBundles(id))
}

// pruneBundles keeps the current revision and the newest others, keep in
// all, so a bad render can be rolled back by hand without filling the disk.
func pruneBundles(dir, current string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type rev struct {
		name string
		mod  time.Time
	}
	var revs []rev
	for _, e := range entries {
		if !e.IsDir() || e.Name() == current || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if info, err := e.Info(); err == nil {
			revs = append(revs, rev{e.Name(), info.ModTime()})
		}
	}
	sort.Slice(revs, func(i, j int) bool { return revs[i].mod.After(revs[j].mod) })
	for i, rv := range revs {
		if i >= keep-1 {
			_ = os.RemoveAll(filepath.Join(dir, rv.name))
		}
	}
}

func displayName(name string) string {
	if strings.TrimSpace(name) == "" {
		return "The agent"
	}
	return name
}

// ---- host.prepare ----------------------------------------------------------

// prepareState is host.prepare's progress: the setup wizard calls it right
// after the daemon is up, so the VM's first boot and the ~1 GB image pull
// happen while the owner is still choosing what to move.
type prepareState struct {
	State    string    `json:"state"` // idle | running | done | error
	Step     string    `json:"step,omitempty"`
	Image    string    `json:"image,omitempty"`
	Error    string    `json:"error,omitempty"`
	Started  time.Time `json:"started,omitzero"`
	Finished time.Time `json:"finished,omitzero"`
}

type preparer struct {
	mu sync.Mutex
	s  prepareState
}

func (p *preparer) snapshot() prepareState {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := p.s
	if s.State == "" {
		s.State = "idle"
	}
	return s
}

func (p *preparer) set(step string) {
	p.mu.Lock()
	p.s.Step = step
	p.mu.Unlock()
}

// prepare starts (or reports) the background run that gets the VM up and
// image into it. A second call while one runs only reports.
func (r *hostRuntime) prepare(image string) prepareState {
	p := &r.prep
	p.mu.Lock()
	if p.s.State == "running" || (p.s.State == "done" && p.s.Image == image) {
		p.mu.Unlock()
		return p.snapshot()
	}
	p.s = prepareState{State: "running", Step: "vm", Image: image, Started: time.Now().UTC()}
	p.mu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), prepareVM+10*time.Minute)
		defer cancel()
		err := r.waitVM(ctx, prepareVM)
		if err == nil {
			p.set("guest")
			err = r.retry(ctx, "guest scripts", func() error { return r.lima.InstallGuest(ctx) })
		}
		if err == nil {
			p.set("image")
			err = r.ensureImage(ctx, image)
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		p.s.Finished = time.Now().UTC()
		if err != nil {
			p.s.State, p.s.Error = "error", hostipc.AsError(asUserError(err)).Message
			return
		}
		p.s.State, p.s.Step = "done", ""
	}()
	return p.snapshot()
}

// asUserError keeps typed errors and words untyped ones for the wizard.
func asUserError(err error) error {
	var typed *hostipc.Error
	if errors.As(err, &typed) {
		return typed
	}
	return hostipc.Errorf(hostipc.CodeUnavailable, "%v", err)
}

// ---- status ----------------------------------------------------------------

type agentStatus struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Slot   int    `json:"slot"`
	Rev    string `json:"rev"`
	Health string `json:"health"` // healthy | starting
}

type statusResult struct {
	Build string `json:"build"`
	// Mode is the tunnel's state: unpaired | connecting | connected |
	// offline | revoked.
	Mode    string             `json:"mode"`
	Tunnel  tunnelSnapshot     `json:"tunnel"`
	Setup   hostinstall.Status `json:"setup"`
	VM      string             `json:"vm"` // running | stopped | being created | unknown
	VMLog   string             `json:"vm_log,omitempty"`
	Prepare prepareState       `json:"prepare"`
	Agents  []agentStatus      `json:"agents"`
}

// statusHealthWait bounds each agent's health check in status.
const statusHealthWait = 750 * time.Millisecond

func (r *hostRuntime) status(ctx context.Context) statusResult {
	tun := r.tunnel.snapshot()
	res := statusResult{Build: build, Mode: tun.State, Tunnel: tun, Setup: hostinstall.ReadStatus(r.layout), Prepare: r.prep.snapshot(), Agents: []agentStatus{}}
	vm, err := r.lima.Status(ctx)
	res.VM = vmState(vm, err)
	if vm != hostruntime.VMRunning {
		res.VMLog = lastLine(r.layout.VMLog())
	}
	st, err := r.loadState()
	if err != nil {
		return res
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	for id, a := range st.Agents {
		as := agentStatus{ID: id, Name: a.Name, Slot: a.Slot, Rev: a.Rev, Health: "starting"}
		wg.Add(1)
		go func() {
			defer wg.Done()
			if vm == hostruntime.VMRunning {
				if ha, err := r.agent(id); err == nil {
					// A healthy agent answers over its local socket in
					// milliseconds; the owner's Settings waits on the
					// slowest one, so a stuck agent costs at most this.
					hctx, cancel := context.WithTimeout(ctx, statusHealthWait)
					if ha.client.Healthy(hctx) == nil {
						as.Health = "healthy"
					}
					cancel()
				}
			}
			mu.Lock()
			res.Agents = append(res.Agents, as)
			mu.Unlock()
		}()
	}
	wg.Wait()
	sort.Slice(res.Agents, func(i, j int) bool { return res.Agents[i].Slot < res.Agents[j].Slot })
	return res
}

// lastLine is the last non-empty line of a (small, tail-read) log file.
func lastLine(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	const tail = 4096
	if fi, err := f.Stat(); err == nil && fi.Size() > tail {
		_, _ = f.Seek(fi.Size()-tail, 0)
	}
	buf := make([]byte, tail)
	n, _ := f.Read(buf)
	lines := strings.Split(strings.TrimSpace(string(buf[:n])), "\n")
	line := strings.TrimSpace(lines[len(lines)-1])
	if len(line) > 300 {
		line = line[:300]
	}
	return line
}

// ---- verbs -----------------------------------------------------------------

// decodeArgs decodes a verb's args strictly (unknown fields refused).
func decodeArgs(raw json.RawMessage, v any) error {
	if len(raw) == 0 {
		raw = json.RawMessage("{}")
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return hostipc.Errorf(hostipc.CodeInvalid, "Bad arguments: %v", err)
	}
	return nil
}

var (
	runIDRe = regexp.MustCompile(`^run_[A-Za-z0-9_-]{1,64}$`)
	imageRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._/:-]*@sha256:[0-9a-f]{64}$`)
)

// maxInput bounds one chat message from the console.
const maxInput = 64 << 10

func agentUnavailable(err error) error {
	var typed *hostipc.Error
	if errors.As(err, &typed) {
		return typed
	}
	var api *hostruntime.APIError
	if errors.As(err, &api) {
		return hostipc.Errorf(hostipc.CodeUnavailable, "The agent answered %d.", api.Status)
	}
	return hostipc.Errorf(hostipc.CodeUnavailable, "The agent isn't reachable right now. It may still be starting.")
}

// consoleVerbs are the verbs only an admin of this Mac (through our signed
// app) may call: chat with the agents here, and install or remove them.
func consoleVerbs(r *hostRuntime) map[string]hostipc.Verb {
	return map[string]hostipc.Verb{
		"agents.list": {MinRole: hostipc.RoleConsole, Handle: func(context.Context, hostipc.Peer, json.RawMessage) (any, error) {
			st, err := r.loadState()
			if err != nil {
				return nil, err
			}
			out := []map[string]string{}
			for id, a := range st.Agents {
				out = append(out, map[string]string{"id": id, "name": a.Name, "kind": "host"})
			}
			sort.Slice(out, func(i, j int) bool { return out[i]["name"] < out[j]["name"] })
			return out, nil
		}},
		"chat.send": {MinRole: hostipc.RoleConsole, Stream: func(ctx context.Context, _ hostipc.Peer, raw json.RawMessage, emit func(any) error) (any, error) {
			var args struct {
				AgentID   string `json:"agent_id"`
				Input     string `json:"input"`
				SessionID string `json:"session_id"`
			}
			if err := decodeArgs(raw, &args); err != nil {
				return nil, err
			}
			if strings.TrimSpace(args.Input) == "" || len(args.Input) > maxInput || !utf8.ValidString(args.Input) {
				return nil, hostipc.Errorf(hostipc.CodeInvalid, "Write a message (up to 64 KB).")
			}
			if len(args.SessionID) > 128 {
				return nil, hostipc.Errorf(hostipc.CodeInvalid, "Bad session id.")
			}
			a, err := r.agent(args.AgentID)
			if err != nil {
				return nil, err
			}
			runID, err := a.client.StartRun(ctx, args.Input, args.SessionID)
			if err != nil {
				return nil, agentUnavailable(err)
			}
			if err := emit(map[string]string{"type": "run", "run_id": runID}); err != nil {
				return nil, err
			}
			final := ""
			err = a.client.Events(ctx, runID, func(e hostruntime.RunEvent) error {
				final = e.Event
				return emit(map[string]any{"type": "event", "event": e.Event, "data": e.Data})
			})
			if err != nil && ctx.Err() == nil {
				return nil, agentUnavailable(err)
			}
			return map[string]string{"run_id": runID, "final": final}, nil
		}},
		"chat.approve": {MinRole: hostipc.RoleConsole, Handle: func(ctx context.Context, _ hostipc.Peer, raw json.RawMessage) (any, error) {
			var args struct {
				AgentID string `json:"agent_id"`
				RunID   string `json:"run_id"`
				Choice  string `json:"choice"`
			}
			if err := decodeArgs(raw, &args); err != nil {
				return nil, err
			}
			switch args.Choice {
			case "once", "session", "always", "deny":
			default:
				return nil, hostipc.Errorf(hostipc.CodeInvalid, "choice must be once, session, always or deny")
			}
			if !runIDRe.MatchString(args.RunID) {
				return nil, hostipc.Errorf(hostipc.CodeInvalid, "Bad run id.")
			}
			a, err := r.agent(args.AgentID)
			if err != nil {
				return nil, err
			}
			if err := a.client.Approve(ctx, args.RunID, args.Choice); err != nil {
				return nil, agentUnavailable(err)
			}
			return map[string]bool{"ok": true}, nil
		}},
		"chat.stop": {MinRole: hostipc.RoleConsole, Handle: func(ctx context.Context, _ hostipc.Peer, raw json.RawMessage) (any, error) {
			var args struct {
				AgentID string `json:"agent_id"`
				RunID   string `json:"run_id"`
			}
			if err := decodeArgs(raw, &args); err != nil {
				return nil, err
			}
			if !runIDRe.MatchString(args.RunID) {
				return nil, hostipc.Errorf(hostipc.CodeInvalid, "Bad run id.")
			}
			a, err := r.agent(args.AgentID)
			if err != nil {
				return nil, err
			}
			if err := a.client.Stop(ctx, args.RunID); err != nil {
				return nil, agentUnavailable(err)
			}
			return map[string]bool{"ok": true}, nil
		}},
		// host.prepare starts the VM's first boot and the image pull in the
		// background; status reports progress.
		"host.prepare": {MinRole: hostipc.RoleConsole, Handle: func(_ context.Context, _ hostipc.Peer, raw json.RawMessage) (any, error) {
			var args struct {
				Image string `json:"image"`
			}
			if err := decodeArgs(raw, &args); err != nil {
				return nil, err
			}
			if !imageRe.MatchString(args.Image) {
				return nil, hostipc.Errorf(hostipc.CodeInvalid, "The runtime image must be pinned by digest.")
			}
			return r.prepare(args.Image), nil
		}},
		// runtime.install takes a boot bundle the platform rendered for this
		// Mac (relayed by the app after the owner said yes on the Mac),
		// stores it and starts or restarts that agent from it, answering once
		// the agent is healthy.
		"runtime.install": {MinRole: hostipc.RoleConsole, Handle: func(ctx context.Context, _ hostipc.Peer, raw json.RawMessage) (any, error) {
			var b hostbundle.Bundle
			if err := decodeArgs(raw, &b); err != nil {
				return nil, err
			}
			return r.install(ctx, b)
		}},
		"runtime.remove": {MinRole: hostipc.RoleConsole, Handle: func(ctx context.Context, _ hostipc.Peer, raw json.RawMessage) (any, error) {
			var args struct {
				AgentID string `json:"agent_id"`
				Erase   bool   `json:"erase"`
			}
			if err := decodeArgs(raw, &args); err != nil {
				return nil, err
			}
			if err := r.remove(ctx, args.AgentID, args.Erase); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		}},
		// host.identity is what the setup wizard registers with the
		// platform: this Mac's public key (created on first call).
		"host.identity": {MinRole: hostipc.RoleConsole, Handle: func(context.Context, hostipc.Peer, json.RawMessage) (any, error) {
			k, err := r.hostKey()
			if err != nil {
				return nil, err
			}
			pub, err := publicKeyB64(k)
			if err != nil {
				return nil, err
			}
			return map[string]any{"public_key": pub, "tunnel": r.tunnel.snapshot()}, nil
		}},
		// host.pair stores the host id the platform registered that key
		// under and starts the tunnel.
		"host.pair": {MinRole: hostipc.RoleConsole, Handle: func(_ context.Context, _ hostipc.Peer, raw json.RawMessage) (any, error) {
			var args struct {
				pairing
				Replace bool `json:"replace"`
			}
			if err := decodeArgs(raw, &args); err != nil {
				return nil, err
			}
			if err := r.pair(args.pairing, args.Replace); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		}},
		// shell.key: the key the app requires on the Terminal tab's shell
		// requests, which the tunnel adds to the platform's. The app makes one
		// per launch and sends it on a connection it keeps open; the key is
		// forgotten when that connection closes.
		"shell.key": {MinRole: hostipc.RoleConsole, Handle: holdKey(&r.shellKey)},
		// view.key: the same for the live view of the agents' Chrome.
		"view.key": {MinRole: hostipc.RoleConsole, Handle: holdKey(&r.viewKey)},
		// daemon.restart: the app updated itself, and with it this
		// binary. The daemon exits a moment after answering; the root
		// supervisor starts the new one. Agents keep running (the VM has
		// its own job).
		"daemon.restart": {MinRole: hostipc.RoleConsole, Handle: func(context.Context, hostipc.Peer, json.RawMessage) (any, error) {
			if r.restart == nil {
				return nil, hostipc.Errorf(hostipc.CodeUnavailable, "This daemon can't restart itself.")
			}
			go func() {
				time.Sleep(200 * time.Millisecond)
				r.restart()
			}()
			return map[string]string{"build": build}, nil
		}},
		"agent.logs": {MinRole: hostipc.RoleConsole, Handle: func(ctx context.Context, _ hostipc.Peer, raw json.RawMessage) (any, error) {
			var args struct {
				AgentID string `json:"agent_id"`
				Lines   int    `json:"lines"`
			}
			if err := decodeArgs(raw, &args); err != nil {
				return nil, err
			}
			if _, err := r.agent(args.AgentID); err != nil {
				return nil, err
			}
			if args.Lines <= 0 {
				args.Lines = 50
			}
			logs, err := r.lima.Logs(ctx, args.AgentID, args.Lines)
			if err != nil {
				return nil, hostipc.Errorf(hostipc.CodeUnavailable, "Couldn't read that agent's log: %v", err)
			}
			return map[string]string{"logs": logs}, nil
		}},
	}
}
