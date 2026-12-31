package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// tempDir is t.TempDir for tests whose workspace can still be writing in the
// background as they end. It tries the removal again, where t.TempDir fails.
func tempDir(t testing.TB) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "azaris-test-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		err := os.RemoveAll(dir)
		for end := time.Now().Add(5 * time.Second); err != nil && time.Now().Before(end); err = os.RemoveAll(dir) {
			time.Sleep(20 * time.Millisecond)
		}
		if err != nil {
			t.Error(err)
		}
	})
	return dir
}

// The test binary doubles as a fake `hermes gateway run`: it records its argv
// and env, then serves /health and a one-chunk chat stream on API_SERVER_PORT
// behind API_SERVER_KEY.
func TestMain(m *testing.M) {
	if os.Getenv("AZARIS_FAKE_HERMES") == "1" {
		fakeHermes()
		return
	}
	os.Exit(m.Run())
}

func fakeHermes() {
	home := os.Getenv("HERMES_HOME")
	if len(os.Args) > 1 && os.Args[1] == "sessions" { // refresh-prompts
		_ = os.WriteFile(filepath.Join(home, "refreshed"), nil, 0o600)
		return
	}
	rec, _ := json.Marshal(map[string]any{"args": os.Args[1:], "env": os.Environ()})
	_ = os.WriteFile(filepath.Join(home, "fake-run.json"), rec, 0o600)
	if os.Getenv("AZARIS_FAKE_HERMES_EXIT") == "1" {
		os.Exit(3)
	}
	key := os.Getenv("API_SERVER_KEY")
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\ndata: [DONE]\n\n"))
	})
	mux.HandleFunc("/api/model/options", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key || r.URL.Query().Get("include_unconfigured") != "false" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"providers":[{"slug":"xai-oauth","models":["grok-4.7"]}]}`))
	})
	if os.Getenv("AZARIS_FAKE_HERMES_BUSY") == "1" { // every run goes on until it is stopped
		started := filepath.Join(home, "runs")
		mux.HandleFunc("POST /v1/runs", func(w http.ResponseWriter, r *http.Request) {
			f, _ := os.OpenFile(started, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			f.WriteString("x")
			f.Close()
			_, _ = w.Write([]byte(`{"run_id":"r1"}`))
		})
		mux.HandleFunc("GET /v1/runs/r1/events", func(w http.ResponseWriter, r *http.Request) {
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		})
		mux.HandleFunc("GET /v1/runs/r1", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"status":"running"}`)) })
		mux.HandleFunc("POST /v1/runs/r1/stop", func(http.ResponseWriter, *http.Request) {})
	}
	addr := net.JoinHostPort(os.Getenv("API_SERVER_HOST"), os.Getenv("API_SERVER_PORT"))
	_ = http.ListenAndServe(addr, mux)
	os.Exit(1)
}

// freePort picks below the ports that systems hand out by themselves (from
// 32768 on Linux, 49152 on macOS). One of those could go to another test
// running alongside before the fake gateway, started later, listens on it.
func freePort(t *testing.T) int {
	t.Helper()
	for range 100 {
		l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(20000+rand.IntN(12000))))
		if err != nil {
			continue
		}
		defer l.Close()
		return l.Addr().(*net.TCPAddr).Port
	}
	t.Fatal("no free port")
	return 0
}

type fakeMCP struct{ servers map[string]any }

func (f *fakeMCP) get() (map[string]any, error) { return f.servers, nil }

func newTestManaged(t *testing.T, dir string, mcp func() (map[string]any, error), extra ...string) *managedRuntime {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	m := &managedRuntime{
		dir:         dir,
		stateDir:    filepath.Join(dir, managedStateDir),
		hermesHome:  filepath.Join(dir, managedHermesDir),
		mcpConfig:   mcp,
		hermesBin:   os.Args[0],
		gatewayPort: freePort(t),
		extraEnv:    append([]string{"AZARIS_FAKE_HERMES=1"}, extra...),
		backoffMin:  50 * time.Millisecond,
		ctx:         ctx,
	}
	if err := m.init(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		m.Shutdown()
	})
	if m.settings != nil {
		if err := m.Restart(); err != nil {
			t.Fatal(err)
		}
	}
	return m
}

func setupReq(t *testing.T, m *managedRuntime, method, body string) (int, map[string]any) {
	t.Helper()
	r := httptest.NewRequest(method, "/api/setup", strings.NewReader(body))
	if method == http.MethodPost {
		r.Header.Set("Origin", "http://127.0.0.1:3210")
		r.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("bad JSON %q", w.Body.String())
	}
	return w.Code, out
}

func waitConnected(t *testing.T, m *managedRuntime) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if m.Connected(context.Background()) {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatal("gateway never became ready")
}

func fakeRun(t *testing.T, m *managedRuntime) (args []string, env map[string]string) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(m.hermesHome, "fake-run.json"))
	if err != nil {
		t.Fatal(err)
	}
	var rec struct {
		Args []string
		Env  []string
	}
	_ = json.Unmarshal(b, &rec)
	env = map[string]string{}
	for _, kv := range rec.Env {
		k, v, _ := strings.Cut(kv, "=")
		env[k] = v
	}
	return rec.Args, env
}

func readConfig(t *testing.T, m *managedRuntime) map[string]any {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(m.hermesHome, "config.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var cfg map[string]any
	if err := json.Unmarshal(b, &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func mode(t *testing.T, path string) os.FileMode {
	t.Helper()
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return fi.Mode().Perm()
}

const testKey = "demo-model-0000"

func TestManagedUnconfigured(t *testing.T) {
	t.Setenv("AZARIS_CUSTOM_BASE_URL", "")
	m := newTestManaged(t, tempDir(t), nil)
	if m.Mode() != "live" || m.Connected(context.Background()) {
		t.Fatal("unconfigured runtime must be live and disconnected")
	}
	ev := m.Reply(context.Background(), "s", "hello", func(string) error { return nil })
	if ev.Type != "error" || ev.Message != msgNotSetUp {
		t.Fatalf("reply = %+v", ev)
	}
	code, st := setupReq(t, m, http.MethodGet, "")
	if code != 200 || st["managed"] != true || st["configured"] != false || st["provider"] != "" || st["state"] != "unconfigured" {
		t.Fatalf("status = %d %v", code, st)
	}
	provs := st["providers"].([]any)
	ids := []string{}
	for _, p := range provs {
		pm := p.(map[string]any)
		ids = append(ids, pm["id"].(string))
		if pm["name"] == "" || pm["model"] == "" {
			t.Fatalf("provider %v", pm)
		}
		if _, ok := pm["baseUrl"]; ok {
			t.Fatal("base URLs must not be exposed")
		}
	}
	if strings.Join(ids, ",") != "openrouter,openai,anthropic,xai,chatgpt,supergrok" {
		t.Fatalf("providers = %v", ids)
	}
	for _, d := range []string{m.dir, m.stateDir, m.hermesHome} {
		if got := mode(t, d); got != 0o700 {
			t.Fatalf("%s mode %o", d, got)
		}
	}
}

func TestManagedSaveRejects(t *testing.T) {
	m := newTestManaged(t, tempDir(t), nil)
	for _, body := range []string{
		`{"provider":"evil","model":"x","apiKey":"` + testKey + `"}`,
		`{"provider":"openai","model":"bad model","apiKey":"` + testKey + `"}`,
		`{"provider":"openai","model":"gpt-x"}`,
		`{"provider":"openai","model":"gpt-x","apiKey":"short"}`,
		`{"provider":"openai","model":"gpt-x","apiKey":"has space in it ok"}`,
		`{"provider":"openai","model":"gpt-x","apiKey":"` + testKey + `","baseUrl":"http://evil.example"}`,
		`{"provider":"openai","model":"gpt-x","apiKey":"` + testKey + `"} {}`,
		`not json`,
	} {
		code, out := setupReq(t, m, http.MethodPost, body)
		if code != http.StatusBadRequest || out["error"] == "" {
			t.Fatalf("%s -> %d %v", body, code, out)
		}
		if strings.Contains(out["error"].(string), testKey) {
			t.Fatal("error echoes the key")
		}
	}
	// No Origin / wrong content type.
	r := httptest.NewRequest(http.MethodPost, "/api/setup", strings.NewReader(`{}`))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	if w.Code != http.StatusForbidden {
		t.Fatalf("no origin -> %d", w.Code)
	}
	r = httptest.NewRequest(http.MethodPost, "/api/setup", strings.NewReader(`{}`))
	r.Header.Set("Origin", "http://127.0.0.1:3210")
	r.Header.Set("Content-Type", "text/plain")
	w = httptest.NewRecorder()
	m.ServeHTTP(w, r)
	if w.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("text/plain -> %d", w.Code)
	}
	if _, err := os.Stat(filepath.Join(m.stateDir, managedSettings)); !os.IsNotExist(err) {
		t.Fatal("rejected saves must not write settings")
	}
}

func TestManagedSaveStartsHermes(t *testing.T) {
	mcp := &fakeMCP{servers: map[string]any{"azaris": map[string]any{"url": "http://127.0.0.1:9/mcp"}}}
	m := newTestManaged(t, tempDir(t), mcp.get)

	code, st := setupReq(t, m, http.MethodPost,
		`{"provider":"openrouter","model":"anthropic/claude-sonnet-4.5","apiKey":"`+testKey+`"}`)
	if code != 200 || st["configured"] != true || st["provider"] != "openrouter" || st["model"] != "anthropic/claude-sonnet-4.5" {
		t.Fatalf("save = %d %v", code, st)
	}
	raw, _ := json.Marshal(st)
	if bytes.Contains(raw, []byte(testKey)) {
		t.Fatal("status leaks the key")
	}
	waitConnected(t, m)
	if _, st := setupReq(t, m, http.MethodGet, ""); st["state"] != "ready" {
		t.Fatalf("state = %v", st["state"])
	}

	settingsPath := filepath.Join(m.stateDir, managedSettings)
	if got := mode(t, settingsPath); got != 0o600 {
		t.Fatalf("settings mode %o", got)
	}
	if got := mode(t, filepath.Join(m.hermesHome, "config.yaml")); got != 0o600 {
		t.Fatalf("config mode %o", got)
	}
	s, err := readManagedSettings(settingsPath)
	if err != nil || s.APIKey != testKey || len(s.GatewayKey) != 64 {
		t.Fatalf("settings %v %+v", err, s)
	}

	args, env := fakeRun(t, m)
	if strings.Join(args, " ") != "gateway run --no-supervise --external-supervisor --replace" {
		t.Fatalf("args %v", args)
	}
	want := map[string]string{
		"HERMES_HOME":        m.hermesHome,
		"HOME":               m.hermesHome,
		"API_SERVER_HOST":    "127.0.0.1",
		"API_SERVER_PORT":    strconv.Itoa(m.gatewayPort),
		"API_SERVER_KEY":     s.GatewayKey,
		"OPENROUTER_API_KEY": testKey,
	}
	for k, v := range want {
		if env[k] != v {
			t.Fatalf("env %s = %q, want %q", k, env[k], v)
		}
	}
	if _, ok := env["OPENAI_API_KEY"]; ok {
		t.Fatal("key must only go to the chosen provider's variable")
	}

	cfg := readConfig(t, m)
	model := cfg["model"].(map[string]any)
	if model["provider"] != "openrouter" || model["base_url"] != "https://openrouter.ai/api/v1" || model["default"] != "anthropic/claude-sonnet-4.5" {
		t.Fatalf("model cfg %v", model)
	}
	if _, ok := model["api_key"]; ok {
		t.Fatal("key must not be written to config.yaml")
	}
	ts := cfg["platform_toolsets"].(map[string]any)["api_server"].([]any)
	for _, x := range ts {
		if x == "terminal" || x == "file" || x == "code_execution" {
			t.Fatalf("dangerous toolset %v", x)
		}
	}
	dis, _ := json.Marshal(cfg["agent"].(map[string]any)["disabled_toolsets"])
	for _, x := range []string{"terminal", "file", "code_execution", "browser", "delegation"} {
		if !bytes.Contains(dis, []byte(`"`+x+`"`)) {
			t.Fatalf("%s not disabled: %s", x, dis)
		}
	}
	if srv := cfg["mcp_servers"].(map[string]any); srv["azaris"] == nil || len(srv) != 1 {
		t.Fatalf("mcp_servers %v", srv)
	}

	var got strings.Builder
	ev := m.Reply(context.Background(), "s1", "hello", func(s string) error { got.WriteString(s); return nil })
	if ev.Type != "done" || got.String() != "hi" {
		t.Fatalf("reply %+v %q", ev, got.String())
	}

	// Restart re-reads integrations; the gateway key survives.
	mcp.servers = map[string]any{"other": map[string]any{"command": "x"}}
	if err := m.Restart(); err != nil {
		t.Fatal(err)
	}
	waitConnected(t, m)
	if srv := readConfig(t, m)["mcp_servers"].(map[string]any); srv["other"] == nil || srv["azaris"] != nil {
		t.Fatalf("mcp_servers after restart %v", srv)
	}

	// Same provider, new model, no key: keeps the key and the gateway key.
	code, st = setupReq(t, m, http.MethodPost, `{"provider":"openrouter","model":"openai/gpt-5"}`)
	if code != 200 || st["model"] != "openai/gpt-5" {
		t.Fatalf("model change %d %v", code, st)
	}
	s2, _ := readManagedSettings(settingsPath)
	if s2.APIKey != testKey || s2.GatewayKey != s.GatewayKey {
		t.Fatal("key or gateway key changed")
	}
	// Different provider without a key is refused (key never follows to another host).
	if code, _ := setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"gpt-5"}`); code != 400 {
		t.Fatalf("provider switch without key -> %d", code)
	}
	// With a key it switches.
	code, _ = setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"","apiKey":"demo-model-1111"}`)
	if code != 200 {
		t.Fatalf("switch -> %d", code)
	}
	waitConnected(t, m)
	_, env = fakeRun(t, m)
	if env["OPENAI_API_KEY"] != "demo-model-1111" || env["OPENROUTER_API_KEY"] != "" {
		t.Fatal("provider switch env wrong")
	}
	if c := readConfig(t, m)["model"].(map[string]any); c["provider"] != "custom" || c["base_url"] != "https://api.openai.com/v1" || c["default"] != "gpt-6-astra" {
		t.Fatalf("switch cfg %v", c)
	}
}

func TestManagedResumesSavedSettings(t *testing.T) {
	dir := tempDir(t)
	m := newTestManaged(t, dir, nil)
	if code, _ := setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"gpt-5","apiKey":"`+testKey+`"}`); code != 200 {
		t.Fatal(code)
	}
	waitConnected(t, m)
	m.Shutdown()
	if m.Connected(context.Background()) || m.Restart() == nil {
		t.Fatal("shut down runtime must stay down")
	}

	m2 := newTestManaged(t, dir, nil)
	waitConnected(t, m2)
	if _, st := setupReq(t, m2, http.MethodGet, ""); st["configured"] != true || st["model"] != "gpt-5" {
		t.Fatalf("resume %v", st)
	}
}

func TestManagedStartsByItselfOnceThereIsRoom(t *testing.T) {
	m := newTestManaged(t, tempDir(t), nil)
	m.roomWait = 50 * time.Millisecond
	if code, _ := setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"gpt-5","apiKey":"`+testKey+`"}`); code != 200 {
		t.Fatal(code)
	}
	waitConnected(t, m)
	// A folder in the way fails the write as a full disk does.
	path := filepath.Join(m.hermesHome, "config.yaml")
	if err := errors.Join(os.Remove(path), os.MkdirAll(filepath.Join(path, "x"), 0o755)); err != nil {
		t.Fatal(err)
	}
	if m.Restart() == nil {
		t.Fatal("started without its settings")
	}
	if _, st := setupReq(t, m, http.MethodGet, ""); st["error"] != msgNoRoom {
		t.Errorf("it says %v", st["error"])
	}
	time.Sleep(200 * time.Millisecond) // more than one more try
	if m.Connected(context.Background()) {
		t.Fatal("started without its settings")
	}
	if err := os.RemoveAll(path); err != nil {
		t.Fatal(err)
	}
	waitConnected(t, m)
}

func TestAnUnchangedFileIsNotWritten(t *testing.T) {
	dir := tempDir(t)
	path := filepath.Join(dir, "config.yaml")
	if err := putFile(path, []byte("a"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Nothing can be made in the folder, as on a full disk.
	if !hasRoom(dir) {
		t.Error("there is room")
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(dir, 0o700) })
	if err := putFile(path, []byte("a"), 0o644); err != nil {
		t.Errorf("the same again: %v", err)
	}
	if os.Geteuid() != 0 && (hasRoom(dir) || putFile(path, []byte("b"), 0o644) == nil || putFile(path, []byte("a"), 0o600) == nil) {
		t.Error("a change was not written, and nobody was told")
	}
}

func TestManagedMCPErrorKeepsGateway(t *testing.T) {
	fail := false
	mcp := func() (map[string]any, error) {
		if fail {
			return nil, os.ErrPermission
		}
		return nil, nil
	}
	m := newTestManaged(t, tempDir(t), mcp)
	if code, _ := setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"gpt-5","apiKey":"`+testKey+`"}`); code != 200 {
		t.Fatal(code)
	}
	waitConnected(t, m)
	fail = true
	if err := m.Restart(); err == nil {
		t.Fatal("want error")
	}
	if !m.Connected(context.Background()) {
		t.Fatal("running gateway should be left alone")
	}
}

func TestManagedCrashReportsAndRetries(t *testing.T) {
	m := newTestManaged(t, tempDir(t), nil, "AZARIS_FAKE_HERMES_EXIT=1")
	if code, _ := setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"gpt-5","apiKey":"`+testKey+`"}`); code != 200 {
		t.Fatal(code)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		_, st := setupReq(t, m, http.MethodGet, "")
		if st["state"] == "error" {
			if strings.Contains(st["error"].(string), testKey) {
				t.Fatal("error leaks key")
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("crash never reported")
}

func TestManagedSaysWhenTheGatewayNeverAnswers(t *testing.T) {
	m := newTestManaged(t, tempDir(t), nil)
	m.patience = 300 * time.Millisecond
	taken, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(m.gatewayPort)))
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	m.hermesBin = filepath.Join(tempDir(t), "hermes")
	os.WriteFile(m.hermesBin, []byte("#!/bin/sh\nexec sleep 60\n"), 0o700)
	setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"gpt-5","apiKey":"`+testKey+`"}`)
	if state, _ := m.powerState(); state != "starting" {
		t.Fatal(state)
	}
	eventually(t, "it gives up", func() bool { state, why := m.powerState(); return state == "failed" && why == msgSilent })
	if state, _ := m.powerState(); state != "failed" {
		t.Fatal("it changed its mind:", state)
	}
	// Late is not lost.
	taken.Close()
	m.mu.Lock()
	key := m.settings.GatewayKey
	m.mu.Unlock()
	late, err := net.Listen("tcp", taken.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key {
			w.WriteHeader(401)
		}
	})}
	go srv.Serve(late)
	defer srv.Close()
	eventually(t, "it is up after all", func() bool { state, _ := m.powerState(); return state == "running" })
}

func TestManagedCrashLoopStaysFailed(t *testing.T) {
	m := newTestManaged(t, tempDir(t), nil, "AZARIS_FAKE_HERMES_EXIT=1")
	setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"gpt-5","apiKey":"`+testKey+`"}`)
	eventually(t, "it is called trouble", func() bool { state, _ := m.powerState(); return state == "failed" })
	for end := time.Now().Add(700 * time.Millisecond); time.Now().Before(end); time.Sleep(time.Millisecond) {
		if state, why := m.powerState(); state != "failed" || why != msgCrashing {
			t.Fatal(state, why)
		}
	}
}

func TestNewManagedRequiresAbsoluteDir(t *testing.T) {
	if _, err := newManaged(context.Background(), "relative", nil); err == nil {
		t.Fatal("want error")
	}
}
