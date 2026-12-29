package main

// Managed mode: this process owns a real Hermes gateway running beside it in
// the same container. The browser picks a provider from a fixed list, a model
// and an API key; this side writes Hermes' config, starts `hermes gateway run`
// on container loopback with a generated API_SERVER_KEY, and relays chat to it
// through the ordinary hermesBackend. The browser never chooses a URL, a
// command or a file path, and never sees a key.

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// managedProvider is one OpenAI-compatible provider the setup screen offers.
// BaseURL is fixed here: nothing in a request can point Hermes, or the user's
// key, at another host. KeyEnv is the variable Hermes reads the key from for
// that host (Hermes only sends a host-named key to its matching host).
// Hermes is the provider id written to Hermes' config: OpenRouter must use
// Hermes' native provider, or its auxiliary tasks (titles, compression) find
// no credentials; OpenAI is a plain custom OpenAI-compatible endpoint.
type managedProvider struct {
	ID      string
	Name    string
	Hermes  string
	BaseURL string
	KeyEnv  string
	Model   string // suggested default
}

var managedProviders = []managedProvider{
	{ID: "openrouter", Name: "OpenRouter", Hermes: "openrouter", BaseURL: "https://openrouter.ai/api/v1", KeyEnv: "OPENROUTER_API_KEY", Model: "openai/gpt-6-astra"},
	{ID: "openai", Name: "OpenAI", Hermes: "custom", BaseURL: "https://api.openai.com/v1", KeyEnv: "OPENAI_API_KEY", Model: "gpt-6-astra"},
}

func findManagedProvider(id string) (managedProvider, bool) {
	for _, p := range apiProviders() {
		if p.ID == id {
			return p, true
		}
	}
	return managedProvider{}, false
}

const (
	managedGatewayPort = 8642
	managedStateDir    = "azaris" // under AZARIS_MANAGED_DIR: settings.json (keys), 0700
	managedHermesDir   = "hermes" // under AZARIS_MANAGED_DIR: HERMES_HOME (profile, memories, sessions)
	managedSettings    = "settings.json"
	managedStopGrace   = 15 * time.Second
	promptTimeout      = 1800 // seconds
	maxAPIKeyLen       = 512
	minAPIKeyLen       = 8
	localConfigVersion = 54 // Local Ollama image, Hermes v0.23.5
	liveConfigVersion  = 61 // Live image, Hermes v1.1.1
)

// Toolsets of an agent without its own computer (tests, a server started by
// hand). It can talk, remember, search the web (Hermes blocks
// private/loopback URLs there) and use MCP servers from mcpConfig, which
// Hermes merges in on its own. Nothing that runs a command or touches a file.
var managedToolsets = []string{"web", "memory", "session_search", "todo", "clarify"}

// Belt and braces: agent.disabled_toolsets is applied last by Hermes and
// strips these at tool granularity even if a toolset list grows them back.
var managedDisabledToolsets = []string{
	"terminal", "file", "code_execution", "browser", "delegation", "cronjob",
	"computer_use", "image_gen", "skills_hub", "kanban", "debugging",
}

// With its own computer an agent gets Hermes' whole default set: terminal,
// files, code, web, pictures, helpers, skills, memory. Left out: a browser
// and computer use (there is no screen), Hermes' own schedules (routines are
// this app's), and Nous' boards and connector.
var (
	computerToolsets         = []string{"hermes-api-server", "clarify"}
	computerDisabledToolsets = []string{"browser", "cronjob", "kanban", "connections", "computer_use"}
)

// Hosted Azaris' notebook sizes, in characters. Hermes' own are a third.
const (
	memoryLimit      = 6000
	userProfileLimit = 3000
)

type managedSettingsFile struct {
	BaseURL     string                     `json:"baseUrl,omitempty"`     // binding for a custom key
	Connections map[string]savedCredential `json:"connections,omitempty"` // inactive keys

	Provider   string `json:"provider"`
	Model      string `json:"model"`
	Effort     string `json:"effort,omitempty"` // how hard the agent thinks; "" is Hermes' default, medium
	Fast       bool   `json:"fast,omitempty"`   // ChatGPT answers sooner and uses more of the plan; chatgpt_relay.go asks for it
	APIKey     string `json:"apiKey"`
	GatewayKey string `json:"gatewayKey"`
	Follow     bool   `json:"follow,omitempty"` // runs on the main agent's connection
}

type managedRuntime struct {
	models     modelCache
	memory     *localMemory
	plans      *planSessions // the account's, the same for every agent
	ownPlans   bool          // it made them, so it closes them
	terminals  terminalSet
	dir        string // AZARIS_MANAGED_DIR
	stateDir   string
	hermesHome string
	mcpConfig  func() (map[string]any, error)
	user       *agentUser     // runs every process of the agent; nil without separation
	computer   *agentComputer // where its commands run; nil turns those tools off
	timeZone   func() string  // the owner's, or ""
	beforeRun  func()         // called before each start; may be nil

	// Fixed in production; tests swap them.
	hermesBin   string
	gatewayPort int
	recallFrom  string // the socket its long-term memory answers on, or ""
	extraEnv    []string
	backoffMin  time.Duration
	patience    time.Duration // how long a gateway may take to answer; 0 is startPatience
	roomWait    time.Duration // until a start that found no room is tried again

	ctx context.Context

	// Each reply holds turns for reading. A restart that can wait takes it
	// for writing, so it never cuts a reply off (see Apply).
	turns sync.RWMutex

	opMu   sync.Mutex // serializes saves, restarts and stops
	closed bool       // guarded by opMu; set by Shutdown

	leasesDropped bool        // guarded by opMu
	again         *time.Timer // guarded by opMu; see tryAgain

	mu       sync.Mutex // guards the fields below
	settings *managedSettingsFile
	live     *managedSettingsFile // what the running gateway was started with
	pending  bool                 // saved changes wait for the agent to be idle
	backend  *hermesBackend
	proc     *managedProc
	lastErr  string // safe to show a user
	ready    bool
	notify   func() // the agent's state changed; may be nil
	off      bool   // the owner stopped it
	// The main agent's connection changed; may be nil.
	onConnection func()
	output       *tailBuffer
	backoff      time.Duration
}

// startManaged prepares dir (a private, persistent directory) and, if a model
// was saved earlier, starts Hermes. It fails only if dir can't be used; a
// Hermes start failure is reported through the setup status instead.
// mcpConfig, if not nil, is called on every (re)start; its map is written
// as-is under mcp_servers in Hermes' config.
func startManaged(ctx context.Context, dir string, port int, mcpConfig func() (map[string]any, error), with ...func(*managedRuntime)) (*managedRuntime, error) {
	if !filepath.IsAbs(dir) {
		return nil, errors.New("AZARIS_MANAGED_DIR must be an absolute path")
	}
	m := &managedRuntime{
		dir:         dir,
		stateDir:    filepath.Join(dir, managedStateDir),
		hermesHome:  filepath.Join(dir, managedHermesDir),
		mcpConfig:   mcpConfig,
		hermesBin:   "hermes",
		gatewayPort: port,
		backoffMin:  2 * time.Second,
		ctx:         ctx,
	}
	for _, set := range with {
		set(m)
	}
	if err := m.init(); err != nil {
		return nil, err
	}
	go func() {
		<-ctx.Done()
		m.Shutdown()
	}()
	if m.configured() {
		if err := m.Restart(); err != nil {
			log.Printf("managed: start: %v", err)
		}
	}
	return m, nil
}

func (m *managedRuntime) init() error {
	if err := prepareAgent(m.dir, m.user); err != nil {
		return err
	}
	if err := m.prepareRun(); err != nil {
		return err
	}
	_, err := os.Stat(m.offFile())
	m.off = err == nil
	m.output = &tailBuffer{}
	if secret, ok := os.LookupEnv("AZARIS_LOCAL_HONCHO_SECRET"); ok {
		return m.initLocal(secret)
	}
	if m.plans == nil { // the main agent
		user := m.user
		if user != nil {
			user = plansUser
		}
		dir, live := filepath.Join(m.dir, plansDir), ""
		if user != nil && secretsKept() {
			live = plansRunDir
		}
		plans, err := newPlanSessions(m.ctx, dir, live, user)
		if err != nil {
			return err
		}
		m.plans, m.ownPlans = plans, true
	}
	m.plans.join(m)
	s, err := readManagedSettings(filepath.Join(m.stateDir, managedSettings))
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		log.Printf("managed: ignoring unreadable settings (%v); setup is needed again", err)
	default:
		// An expired/removed sign-in should take the user back to setup.
		// Keep the other connections available without activating one.
		if n := m.plans.native[s.Provider]; n != nil && !n.connected() {
			_ = n.check(m.plans.ctx, "status")
		}
		if _, plan := planProvider(s.Provider); plan && s.Provider != chatgptID && !m.plans.connected(s.Provider) {
			s.Provider, s.Model = "", ""
		}
		m.settings = s
	}
	return nil
}

func readManagedSettings(path string) (*managedSettingsFile, error) {
	b, err := readSecret(path)
	if err != nil {
		return nil, err
	}
	var s managedSettingsFile
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, errors.New("not valid JSON")
	}
	if err := s.validate(); err != nil {
		return nil, err
	}
	return &s, nil
}

// writePrivateFile replaces path atomically with a 0600 file.
func writePrivateFile(path string, data []byte) error { return putFile(path, data, 0o600) }

// putFile replaces path atomically. A file that says the same already
// stays, so an unchanged start works on a full disk.
func putFile(path string, data []byte, mode os.FileMode) error {
	if holds(path, data, mode) {
		return nil
	}
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // no-op after a successful rename
	if err := f.Chmod(mode); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// hasRoom reports whether a small file still fits in dir.
func hasRoom(dir string) bool {
	f, err := os.CreateTemp(dir, ".room.*")
	if err != nil {
		return false
	}
	defer os.Remove(f.Name())
	_, err = f.Write(make([]byte, 64<<10))
	return errors.Join(err, f.Close()) == nil
}

// holds reports whether path is a plain file with just this in it.
func holds(path string, data []byte, mode os.FileMode) bool {
	info, err := os.Lstat(path)
	if err != nil || info.Mode() != mode || info.Size() != int64(len(data)) {
		return false
	}
	have, err := os.ReadFile(path)
	return err == nil && bytes.Equal(have, data)
}

func validAPIKey(k string) error {
	if len(k) < minAPIKeyLen || len(k) > maxAPIKeyLen {
		return errors.New("apiKey has an unexpected length")
	}
	for i := 0; i < len(k); i++ {
		if k[i] < 0x21 || k[i] > 0x7e {
			return errors.New("apiKey must be printable ASCII with no spaces")
		}
	}
	return nil
}

func newGatewayKey() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// --- backend interface ---

func (m *managedRuntime) Mode() string { return "live" }

func (m *managedRuntime) current() (*hermesBackend, *managedProc) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.backend, m.proc
}

func (m *managedRuntime) Connected(ctx context.Context) bool {
	b, p := m.current()
	if b == nil || p == nil || p.exited() {
		return false
	}
	ok := b.Connected(ctx)
	changed := false
	m.mu.Lock()
	if m.proc == p {
		changed, m.ready = m.ready != ok, ok
		if ok {
			m.lastErr = ""
		}
	}
	m.mu.Unlock()
	if changed {
		m.announce()
	}
	return ok
}

// onChange is called when the gateway starts, answers or fails.
func (m *managedRuntime) onChange(fn func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.notify = fn
}

func (m *managedRuntime) announce() {
	m.mu.Lock()
	fn := m.notify
	m.mu.Unlock()
	if fn != nil {
		fn()
	}
}

const msgNotSetUp = "Connect a plan or an API key in AI model settings first."

func (m *managedRuntime) Reply(ctx context.Context, sessionID, message string, emit func(string) error) event {
	b, p := m.current()
	if b == nil || p == nil {
		return evError(msgNotSetUp)
	}
	if c, ok := ctx.Value(turnChoiceKey{}).(turnChoice); ok {
		ctx = context.WithValue(ctx, turnChoiceKey{}, m.allowedChoice(c))
	}
	return b.Reply(ctx, sessionID, message, emit)
}

func (m *managedRuntime) Title(ctx context.Context, sessionID, sent string) string {
	if b, _ := m.current(); b != nil && m.memory == nil {
		return b.Title(ctx, sessionID, sent)
	}
	return ""
}

func (m *managedRuntime) Forget(ctx context.Context, sessionID string) {
	if b, _ := m.current(); b != nil {
		b.Forget(ctx, sessionID)
	}
}

// --- lifecycle ---

// Apply restarts the gateway with the saved settings once no reply is
// running. While one is, it returns at once and the last reply to end does it.
func (m *managedRuntime) Apply() error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	return m.applyLocked()
}

func (m *managedRuntime) applyLocked() error {
	m.mu.Lock()
	m.pending = true
	m.mu.Unlock()
	if !m.turns.TryLock() {
		return nil
	}
	defer m.turns.Unlock()
	return m.restartLocked()
}

// applyPending does what Apply had to put off.
func (m *managedRuntime) applyPending() {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if !m.isPending() || m.closed {
		return
	}
	if err := m.applyLocked(); err != nil {
		// As after a direct change: never carry on with the old provider.
		m.stopLocked()
		m.setErr("Saved, but the agent could not restart. Check provider settings.")
	}
}

func (m *managedRuntime) isPending() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.pending
}

// beginTurn waits until the gateway answers and keeps it from restarting
// until endTurn. It reports false when that takes too long.
func (m *managedRuntime) beginTurn(ctx context.Context, wait time.Duration) bool {
	if m.isPending() {
		m.applyPending()
	}
	if m.runsOn("claude-plan") {
		m.plans.keepPass() // it may have ended while this computer slept
	}
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	for broken := 0; broken < 10; {
		if m.turns.TryRLock() {
			if m.Connected(ctx) {
				return true
			}
			m.turns.RUnlock()
			m.mu.Lock()
			if m.proc == nil && m.lastErr != "" {
				broken++ // it could not start, so waiting changes nothing
			} else {
				broken = 0
			}
			m.mu.Unlock()
		}
		if !pause(ctx, 300*time.Millisecond) {
			return false
		}
	}
	return false
}

func (m *managedRuntime) endTurn() {
	m.turns.RUnlock()
	if m.isPending() {
		go m.applyPending()
	}
}

// Restart rewrites Hermes' config (calling mcpConfig again) and restarts the
// gateway. With no saved model it only stops any running gateway. It returns
// once the new gateway has been spawned, not when it is ready: Connected
// reports readiness. If mcpConfig fails the running gateway is left alone.
func (m *managedRuntime) Restart() error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	return m.restartLocked()
}

// Shutdown stops the gateway gracefully (SIGTERM to its process group, then
// SIGKILL after a grace period) and blocks until it has exited. Later
// restarts are refused. Call it after the HTTP server has shut down and
// before main returns, or Hermes is killed mid-write when the process exits.
func (m *managedRuntime) Shutdown() {
	if m.plans != nil {
		if m.ownPlans {
			m.plans.close() // before opMu: a sign-in may be waiting for that
		}
		m.plans.part(m)
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.closed {
		return
	}
	m.closed = true
	m.terminals.close()
	m.stopLocked()
}

func (m *managedRuntime) restartLocked() error { return m.launchLocked("") }

// launchLocked starts the gateway. trouble is what stays on show until it
// answers, so an agent that keeps crashing doesn't look fine in between.
func (m *managedRuntime) launchLocked(trouble string) error {
	if m.closed || m.ctx.Err() != nil {
		return errors.New("shutting down")
	}
	if m.again != nil {
		m.again.Stop()
		m.again = nil
	}
	m.mu.Lock()
	s := m.settings
	m.pending = false
	m.mu.Unlock()
	if s == nil || s.Provider == "" || m.isOff() {
		m.stopLocked()
		return nil
	}
	prov, ok := modelProvider(s.Provider)
	if prov.ID == chatgptID && m.plans != nil {
		prov.BaseURL = m.plans.relay.url
	}
	if m.memory != nil {
		prov = ollama
	} else if !ok || !s.boundTo(prov) {
		m.stopLocked()
		return errors.New("provider configuration changed, reconnect in Settings")
	}

	mcp := map[string]any{}
	if m.mcpConfig != nil {
		got, err := m.mcpConfig()
		if err != nil {
			log.Printf("managed: integrations config failed: %T", err)
			return errors.New("couldn't load integrations; the agent was not restarted")
		}
		if got != nil {
			mcp = got
		}
	}
	cfg, err := m.hermesConfig(prov, s.Model, s.Effort, mcp)
	if err != nil {
		return err
	}
	if m.beforeRun != nil {
		m.beforeRun()
	}

	m.stopLocked()
	if m.plans != nil {
		if err := m.plans.prepare(s.Provider); err != nil {
			m.setErr("Reconnect the provider in AI model settings.")
			return errors.New("reconnect the provider in AI model settings")
		}
	}
	err = m.pinSettings(cfg)
	if err == nil {
		err = as(m.user, func() error { return writePrivateFile(filepath.Join(m.hermesHome, "config.yaml"), cfg) })
	}
	if err != nil {
		log.Printf("managed: write config: %v", err)
		m.setErr(msgNoRoom)
		m.tryAgain()
		return errors.New("couldn't write the agent's config")
	}
	m.refreshInstructions()
	m.dropLeases()
	p, err := m.spawn(prov, s)
	if err != nil {
		m.setErr("The agent couldn't start. Check the server log.")
		return errors.New("couldn't start the agent")
	}
	base := &url.URL{Scheme: "http", Host: net.JoinHostPort("127.0.0.1", strconv.Itoa(m.gatewayPort))}
	b := newHermesBackend(config{HermesBase: base, HermesKey: s.GatewayKey, HermesModel: defaultModel})
	m.mu.Lock()
	m.proc, m.backend, m.ready, m.lastErr, m.live = p, b, false, trouble, s
	m.mu.Unlock()
	go m.watch(p)
	m.announce()
	go m.awaitReady(p)
	return nil
}

// tryAgain starts an agent that could not write its settings once there may be
// room for them. Any other start before that replaces it. Caller holds opMu.
func (m *managedRuntime) tryAgain() {
	var t *time.Timer
	t = time.AfterFunc(cmp.Or(m.roomWait, 20*time.Second), func() {
		m.opMu.Lock()
		defer m.opMu.Unlock()
		if m.again == t {
			_ = m.launchLocked("") // it says itself what went wrong
		}
	})
	m.again = t
}

const (
	startPatience = 2 * time.Minute
	msgNoRoom     = "Couldn't write the agent's settings. Check that this computer has free disk space. The agent starts by itself when there is room."
	msgSilent     = "The agent started but doesn't answer. Restart it. If that doesn't help, look at its log."
	msgCrashing   = "The agent keeps stopping on its own. Azaris keeps trying to start it."
	msgFull       = "The agent can't run because there is no free disk space for it. Make some, and it starts by itself."
)

// awaitReady tells open pages when a new gateway answers, and when it takes
// so long that something must be wrong. It goes on looking after that.
func (m *managedRuntime) awaitReady(p *managedProc) {
	patience := cmp.Or(m.patience, startPatience)
	every, late := min(time.Second, patience), false
	for pause(m.ctx, every) && !p.exited() {
		ctx, cancel := context.WithTimeout(m.ctx, 5*time.Second)
		ok := m.Connected(ctx)
		cancel()
		if ok {
			return // Connected announced it
		}
		if late || time.Since(p.started) < patience {
			continue
		}
		late, every = true, min(5*time.Second, patience)
		m.mu.Lock()
		if m.proc != p {
			m.mu.Unlock()
			return
		}
		if m.lastErr == "" {
			m.lastErr = msgSilent
		}
		m.mu.Unlock()
		m.announce()
	}
}

// hermesConfig renders config.yaml. JSON is valid YAML, so no YAML encoder is
// needed; every value is either a constant or already validated.
func (m *managedRuntime) hermesConfig(prov managedProvider, model, effort string, mcp map[string]any) ([]byte, error) {
	cfg := map[string]any{
		"_config_version": liveConfigVersion,
		"model": map[string]any{
			"provider": prov.Hermes,
			"base_url": prov.BaseURL,
			"default":  model,
		},
		"platform_toolsets": map[string]any{"api_server": managedToolsets, "cli": managedToolsets},
		// The owner may take a while to see a question or an approval.
		"agent":     map[string]any{"disabled_toolsets": managedDisabledToolsets, "clarify_timeout": promptTimeout},
		"approvals": map[string]any{"timeout": promptTimeout, "gateway_timeout": promptTimeout},
		// Hermes puts this value after "Write the title in".
		"auxiliary":   map[string]any{"title_generation": map[string]any{"language": "the same language as the user's message, using 2 to 4 words and at most 28 characters"}},
		"memory":      map[string]any{"memory_enabled": true, "user_profile_enabled": true, "memory_char_limit": memoryLimit, "user_char_limit": userProfileLimit},
		"mcp_servers": mcp,
		// The image has the plugins this app uses, at versions it checked.
		"plugins": map[string]any{"auto_update_check_hours": 0, "auto_apply": false},
	}
	if prov.ID == chatgptID {
		cfg["model"].(map[string]any)["supports_vision"] = true // all of these see pictures, and Hermes can't look it up
	}
	if m.recallFrom != "" {
		cfg["memory"].(map[string]any)["provider"] = toolServer // learned_plugin.py
	}
	if m.computer != nil {
		m.addComputer(cfg, prov)
	}
	if m.timeZone != nil {
		if zone := m.timeZone(); zone != "" {
			cfg["timezone"] = zone
		}
	}
	if effort != "" {
		cfg["agent"].(map[string]any)["reasoning_effort"] = effort
	}
	if prov.ID == "claude-plan" {
		cfg["auth"] = map[string]any{"adopt_external_logins": false}
		cfg["plugins"].(map[string]any)["entries"] = map[string]any{claudePlugin: map[string]any{"settings": map[string]any{
			"claude_config_dir": m.claudeHome(), "extra_usage": "stop", "max_concurrent": 1,
		}}}
	}
	if m.memory != nil {
		cfg["_config_version"] = localConfigVersion
		// Honcho supplies recall. Keep the editable Hermes notebook as context,
		// but avoid duplicate model-driven writes and history lookups.
		cfg["platform_toolsets"] = map[string]any{"api_server": []string{}}
		delete(cfg, "auxiliary")
		delete(cfg, "approvals")
		delete(cfg, "plugins")
		cfg["agent"] = map[string]any{
			"disabled_toolsets": append(managedDisabledToolsets, managedToolsets...),
			"reasoning_effort":  "none", // Llama 3.2 rejects thinking requests.
		}
	}
	if m.memory == nil {
		m.addTiers(cfg, mcp)
	}
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		log.Printf("managed: integrations config is not serializable: %T", err)
		return nil, errors.New("integrations config could not be written")
	}
	return append(b, '\n'), nil
}

func (m *managedRuntime) childEnv(prov managedProvider, s *managedSettingsFile) []string {
	env := []string{}
	for _, k := range []string{
		"PATH", "LANG", "LC_ALL", "TZ", "SSL_CERT_FILE", "SSL_CERT_DIR",
		"HERMES_PYTHON", "HERMES_RUNTIME_DIR", "PLAYWRIGHT_BROWSERS_PATH",
		"HERMES_WEB_DIST", "HERMES_TUI_DIR",
		"PYTHONUNBUFFERED", "PYTHONDONTWRITEBYTECODE",
	} {
		if v, ok := os.LookupEnv(k); ok {
			env = append(env, k+"="+v)
		}
	}
	env = append(env, m.folderEnv()...)
	env = append(env,
		"HERMES_HOME="+m.hermesHome,
		"HERMES_DASHBOARD=0",
		"HERMES_DISABLE_LAZY_INSTALLS=1", // or it downloads its default plugins
		"HERMES_GATEWAY_MAX_STARTS=0",    // watch spaces out crashes; quick restarts here are the owner's changes
		"API_SERVER_HOST=127.0.0.1",
		"API_SERVER_PORT="+strconv.Itoa(m.gatewayPort),
		"API_SERVER_KEY="+s.GatewayKey,
	)
	if m.computer != nil {
		env = append(env, "HERMES_MANAGED_DIR="+m.pinsDir())
	}
	if prov.KeyEnv != "" {
		env = append(env, prov.KeyEnv+"="+s.APIKey)
	}
	if prov.ID == "claude-plan" {
		env = append(env, "CLAUDE_CONFIG_DIR="+m.claudeHome())
	}
	if prov.ID == chatgptID && m.plans != nil {
		env = append(env, "AZARIS_CHATGPT_URL="+m.plans.relay.url, "AZARIS_CHATGPT_KEY="+relayKey(s.GatewayKey))
	}
	if prov.ID == "custom" {
		env = append(env, "OPENAI_BASE_URL="+prov.BaseURL)
	}
	if m.recallFrom != "" {
		env = append(env, "AZARIS_RECALL="+m.recallFrom)
	}
	return append(env, m.extraEnv...)
}

func (m *managedRuntime) spawn(prov managedProvider, s *managedSettingsFile) (*managedProc, error) {
	cmd := exec.Command(m.hermesBin, "gateway", "run", "--no-supervise", "--external-supervisor", "--replace")
	cmd.Dir = m.hermesHome
	cmd.Env = m.childEnv(prov, s)
	cmd.Stdin = nil
	// Gateway output can include prompts, endpoint paths and third-party
	// credentials. Keep child output out of Compose logs, even on errors. The
	// last of it stays in memory for the agent's own log page.
	m.output.start()
	cmd.Stdout, cmd.Stderr = m.output, m.output
	cmd.WaitDelay = 5 * time.Second // a child of its own may keep the pipe open
	setProcessGroup(cmd)
	runAs(m.user, cmd)
	if err := cmd.Start(); err != nil {
		log.Printf("managed: spawn hermes: %T", err)
		return nil, err
	}
	p := &managedProc{cmd: cmd, done: make(chan struct{}), started: time.Now()}
	go func() {
		p.err = cmd.Wait()
		close(p.done)
	}()
	return p, nil
}

// watch restarts the gateway, with backoff, if it exits on its own.
func (m *managedRuntime) watch(p *managedProc) {
	select {
	case <-p.done:
	case <-m.ctx.Done():
		return
	}
	m.mu.Lock()
	if m.proc != p || p.stopping {
		m.mu.Unlock()
		return
	}
	if time.Since(p.started) > time.Minute || m.backoff == 0 {
		m.backoff = m.backoffMin
	} else if m.backoff < time.Minute {
		m.backoff *= 2
	}
	wait := m.backoff
	m.ready = false
	// Once can happen, and it is back in a moment. Again soon after is trouble.
	trouble := ""
	if wait > m.backoffMin {
		trouble = msgCrashing
		if !hasRoom(m.stateDir) {
			trouble = msgFull
		}
	}
	m.lastErr = trouble
	m.mu.Unlock()
	m.announce()
	log.Printf("managed: hermes exited (%v); restarting in %s", exitSummary(p.err), wait)

	select {
	case <-time.After(wait):
	case <-m.ctx.Done():
		return
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	still := m.proc == p
	m.mu.Unlock()
	if !still {
		return // someone else restarted or stopped it meanwhile
	}
	if err := m.launchLocked(trouble); err != nil {
		log.Printf("managed: restart: %v", err)
	}
}

func exitSummary(err error) string {
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return "exit " + strconv.Itoa(ee.ExitCode())
	}
	if err == nil {
		return "exit 0"
	}
	return fmt.Sprintf("%T", err)
}

func (m *managedRuntime) setErr(msg string) {
	m.mu.Lock()
	m.lastErr, m.ready = msg, false
	m.mu.Unlock()
	m.announce()
}

// stopLocked stops the gateway (and everything it spawned) and waits for it.
// Caller holds opMu.
func (m *managedRuntime) stopLocked() {
	m.mu.Lock()
	p := m.proc
	m.proc, m.backend, m.ready = nil, nil, false
	if p != nil {
		p.stopping = true
	}
	m.mu.Unlock()
	if p != nil {
		p.stop(managedStopGrace)
	}
}

func (m *managedRuntime) isOff() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.off
}

type managedProc struct {
	cmd      *exec.Cmd
	done     chan struct{}
	err      error
	started  time.Time
	stopping bool // guarded by managedRuntime.mu
}

func (p *managedProc) exited() bool {
	select {
	case <-p.done:
		return true
	default:
		return false
	}
}

func (p *managedProc) stop(grace time.Duration) {
	if p.exited() {
		return
	}
	signalGroup(p.cmd, false)
	select {
	case <-p.done:
	case <-time.After(grace):
		signalGroup(p.cmd, true)
		<-p.done
	}
}

// --- setup API ---

type setupProvider struct {
	Saved      bool   `json:"saved,omitempty"`
	SavedModel string `json:"savedModel,omitempty"`
	Kind       string `json:"kind,omitempty"`
	BaseURL    string `json:"baseUrl,omitempty"`
	ID         string `json:"id"`
	Name       string `json:"name"`
	Model      string `json:"model"`
}

type setupStatus struct {
	Managed    bool            `json:"managed"`
	Configured bool            `json:"configured"`
	Provider   string          `json:"provider"`
	Model      string          `json:"model"`
	Effort     string          `json:"effort,omitempty"`
	MaxEffort  bool            `json:"maxEffort,omitempty"` // the model has a "max" level
	Fast       *bool           `json:"fast,omitempty"`      // absent when the connection has no Fast mode
	Providers  []setupProvider `json:"providers"`
	// Extra, optional: "unconfigured" | "starting" | "ready" | "error", and a
	// user-safe message when something went wrong.
	State string `json:"state"`
	// Pending says that saved changes start once the agent has finished what
	// it is doing.
	Pending bool `json:"pending,omitempty"`
	// Following: it uses the main agent's connection and has none of its own.
	Following bool   `json:"following,omitempty"`
	Error     string `json:"error,omitempty"`
}

func (m *managedRuntime) status(ctx context.Context) setupStatus {
	st := setupStatus{Managed: true, Providers: make([]setupProvider, 0, len(managedProviders))}
	providers := append(apiProviders(), planProviders...)
	if m.plans != nil && len(m.plans.native) > 0 {
		providers = append(providers, nativeProviders...)
	}
	if m.memory != nil {
		providers = []managedProvider{ollama}
	}
	for _, p := range providers {
		st.Providers = append(st.Providers, m.describeProvider(p))
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	ready := m.Connected(cctx)

	m.mu.Lock()
	defer m.mu.Unlock()
	st.Pending = m.pending
	if m.settings != nil {
		st.Following = m.settings.Follow
	}
	if m.settings != nil && m.settings.Provider != "" {
		st.Configured, st.Provider, st.Model, st.Effort = true, m.settings.Provider, m.settings.Model, m.settings.Effort
		st.MaxEffort = supportsMaxEffort(st.Model)
		if st.Provider == fastProvider {
			fast := m.settings.Fast
			st.Fast = &fast
		}
	}
	switch {
	case !st.Configured:
		st.State = "unconfigured"
	case ready:
		st.State = "ready"
	case m.lastErr != "":
		st.State, st.Error = "error", m.lastErr
	default:
		st.State = "starting"
	}
	return st
}

type setupRequest struct {
	Action   string  `json:"action,omitempty"`
	Provider *string `json:"provider"`
	Model    *string `json:"model"`
	APIKey   *string `json:"apiKey"`
	Effort   *string `json:"effort,omitempty"`
	Fast     *bool   `json:"fast,omitempty"`
}

// ServeHTTP handles GET and POST /api/setup. The caller has already applied
// the server's loopback, Host and Origin checks.
func (m *managedRuntime) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path != "/api/setup" {
		writeError(w, http.StatusNotFound, "Not found.")
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		writeJSON(w, http.StatusOK, m.status(r.Context()))
	case http.MethodPost:
		if m.memory != nil {
			writeError(w, 403, "This workspace uses local Ollama only.")
			return
		}
		m.handleSave(w, r)
	default:
		w.Header().Set("Allow", "GET, HEAD, POST")
		writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
	}
}

func (m *managedRuntime) handleSave(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Origin") == "" {
		writeError(w, http.StatusForbidden, "Origin header required.")
		return
	}
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json.")
		return
	}
	var req setupRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "Request body must be JSON: {provider, model, apiKey}.")
		return
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "Request body must be a single JSON object.")
		return
	}
	if req.Provider == nil {
		writeError(w, http.StatusBadRequest, "provider is required.")
		return
	}
	if req.Action != "disconnect" && req.Action != "effort" && req.Action != "fast" && req.Action != "" {
		writeError(w, 400, "Unknown action.")
		return
	}
	m.opMu.Lock()
	code, message := m.changeConnection(req)
	m.opMu.Unlock()
	if code != 200 {
		writeError(w, code, message)
		return
	}
	writeJSON(w, http.StatusOK, m.status(r.Context()))
}
