package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const (
	sid1   = "0b6f0a2e-5a8c-4f7e-9a51-3c1d2e4f5a6b"
	sid2   = "1c7a1b3f-6b9d-4a8f-8b62-4d2e3f5a6b7c"
	apiKey = "test-secret-key-123"
)

// harness runs the real handler on a real loopback listener so Host, Origin,
// streaming and disconnects behave as they do in a browser.
type harness struct {
	t      *testing.T
	ts     *httptest.Server
	host   string // 127.0.0.1:port
	origin string
	srv    *server
}

func newHarness(t *testing.T, cfg config, b backend) *harness {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Port = ln.Addr().(*net.TCPAddr).Port
	if cfg.WebDir == "" {
		cfg.WebDir = t.TempDir()
	}
	s := newServer(cfg, b)
	ts := httptest.NewUnstartedServer(owner(s))
	ts.Listener.Close()
	ts.Listener = ln
	ts.Start()
	t.Cleanup(ts.Close)
	host := ln.Addr().String()
	return &harness{t: t, ts: ts, host: host, origin: "http://" + host, srv: s}
}

func (h *harness) post(body string, mutate ...func(*http.Request)) *http.Response {
	h.t.Helper()
	req, _ := http.NewRequest(http.MethodPost, h.ts.URL+"/api/chat", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", h.origin)
	for _, m := range mutate {
		m(req)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	return resp
}

func chatBody(msg, sid string) string {
	b, _ := json.Marshal(map[string]string{"message": msg, "sessionId": sid, "turnId": newUUID()})
	return string(b)
}

func decodeError(t *testing.T, resp *http.Response) string {
	t.Helper()
	defer resp.Body.Close()
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("error content-type %q", ct)
	}
	var e struct{ Error string }
	if err := json.NewDecoder(resp.Body).Decode(&e); err != nil || e.Error == "" {
		t.Fatalf("expected {error}, got err=%v", err)
	}
	return e.Error
}

// ---------- replay ----------

func TestReplaySummaryAndFollowUp(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	defer s.agents.shutdown()
	first := say(t, s, sid1, "Summarize the meeting")
	if first.Text != strings.TrimSpace(replaySummary) || first.Error != nil || len(first.Suggestions) != 2 {
		t.Fatalf("first reply: %+v", first)
	}
	if len(first.Steps) != 2 || first.Steps[0].Kind != "thinking" || first.Steps[1].Tool != "read_file" || first.Steps[1].Status != "done" {
		t.Fatalf("steps: %+v", first.Steps)
	}
	second := say(t, s, sid1, "Who owns item two?")
	if second.Text != strings.TrimSpace(replayItemTwo) || second.Error != nil {
		t.Fatalf("follow-up mismatch: %+v", second)
	}
	if !strings.Contains(replayItemTwo, "Marcus Bell") || !strings.Contains(replaySummary, "Marcus") {
		t.Fatal("follow-up should name item two's owner from the summary")
	}
	eventually(t, "a written title", func() bool { return openChat(t, s, "", sid1).Chat.Title == "Planning sync summary" })
}

func TestReplayIsDeterministic(t *testing.T) {
	a, b := replayChunks(replaySummary), replayChunks(replaySummary)
	if strings.Join(a, "") != replaySummary || fmt.Sprint(a) != fmt.Sprint(b) {
		t.Fatal("chunks must be stable and lossless")
	}
}

func TestReplayErrorAndInterrupt(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	defer s.agents.shutdown()
	if m := say(t, s, sid1, "/error"); m.Error == nil || m.Error.Message != replayErrorMessage || m.Text == "" {
		t.Fatalf("want part of a reply and an error, got %+v", m)
	}
	if m := say(t, s, sid1, "/interrupt"); m.Error == nil || m.Error.Code != "interrupted" || m.Text == "" {
		t.Fatalf("want interrupted, got %+v", m)
	}
	// Not exact: a normal message that merely contains the word.
	if m := say(t, s, sid1, "what does /error do"); m.Error != nil {
		t.Fatalf("non-exact command should reply normally, got %+v", m)
	}
}

func TestReplayStatus(t *testing.T) {
	h := newHarness(t, config{}, replayBackend{})
	req, _ := http.NewRequest(http.MethodGet, h.ts.URL+"/api/status", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var st struct {
		Mode      string
		Connected bool
	}
	_ = json.NewDecoder(resp.Body).Decode(&st)
	if resp.StatusCode != 200 || st.Mode != "replay" || !st.Connected {
		t.Fatalf("got %d %+v", resp.StatusCode, st)
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("must not send CORS headers")
	}
}

// ---------- request validation ----------

func TestChatValidation(t *testing.T) {
	h := newHarness(t, config{}, replayBackend{})
	cases := []struct {
		name   string
		body   string
		mut    func(*http.Request)
		status int
	}{
		{"no origin", chatBody("hi", sid1), func(r *http.Request) { r.Header.Del("Origin") }, 403},
		{"foreign origin", chatBody("hi", sid1), func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }, 403},
		{"other loopback port", chatBody("hi", sid1), func(r *http.Request) { r.Header.Set("Origin", "http://127.0.0.1:1") }, 403},
		{"cross-site fetch", chatBody("hi", sid1), func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") }, 403},
		{"form content type", chatBody("hi", sid1), func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }, 415},
		{"not json", "{nope", nil, 400},
		{"model without a provider", `{"message":"hi","sessionId":"` + sid1 + `","turnId":"` + sid2 + `","model":"x"}`, nil, 400},
		{"array", `[]`, nil, 400},
		{"missing session", `{"message":"hi"}`, nil, 400},
		{"bad session", chatBody("hi", "../../etc"), nil, 400},
		{"missing message", `{"sessionId":"` + sid1 + `","turnId":"` + sid2 + `"}`, nil, 400},
		{"missing turn", `{"message":"hi","sessionId":"` + sid1 + `"}`, nil, 400},
		{"unknown attachment", `{"message":"hi","sessionId":"` + sid1 + `","turnId":"` + sid2 + `","attachments":["../x"]}`, nil, 400},
		{"blank message", chatBody("   ", sid1), nil, 400},
		{"message wrong type", `{"message":5,"sessionId":"` + sid1 + `"}`, nil, 400},
		{"body too large", chatBody(strings.Repeat("a", chatBodyLimit), sid1), nil, 413},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var muts []func(*http.Request)
			if c.mut != nil {
				muts = append(muts, c.mut)
			}
			resp := h.post(c.body, muts...)
			if resp.StatusCode != c.status {
				t.Fatalf("want %d got %d", c.status, resp.StatusCode)
			}
			decodeError(t, resp)
		})
	}

	req, _ := http.NewRequest(http.MethodGet, h.ts.URL+"/api/chat", nil)
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != 405 {
		t.Fatalf("GET /api/chat want 405 got %d", resp.StatusCode)
	}
	decodeError(t, resp)

	req, _ = http.NewRequest(http.MethodGet, h.ts.URL+"/api/nope", nil)
	resp, _ = http.DefaultClient.Do(req)
	if resp.StatusCode != 404 {
		t.Fatalf("unknown api want 404 got %d", resp.StatusCode)
	}
	decodeError(t, resp)
}

func TestHostAndOriginChecks(t *testing.T) {
	h := newHarness(t, config{DevOrigin: "http://127.0.0.1:5173"}, replayBackend{})
	get := func(host, origin string) int {
		req, _ := http.NewRequest(http.MethodGet, h.ts.URL+"/api/status", nil)
		req.Host = host
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	port := strings.Split(h.host, ":")[1]
	if c := get(h.host, ""); c != 200 {
		t.Fatalf("own host: %d", c)
	}
	if c := get("localhost:"+port, "http://localhost:"+port); c != 200 {
		t.Fatalf("localhost alias: %d", c)
	}
	if c := get(h.host, "http://127.0.0.1:5173"); c != 200 {
		t.Fatalf("configured dev origin: %d", c)
	}
	for _, bad := range []string{"evil.example", "evil.example:" + port, "127.0.0.1", "127.0.0.1:1", "0.0.0.0:" + port} {
		if c := get(bad, ""); c != 403 {
			t.Fatalf("host %q: want 403 got %d", bad, c)
		}
	}
	if c := get(h.host, "http://evil.example"); c != 403 {
		t.Fatalf("foreign origin on status: %d", c)
	}
	if c := get(h.host, "null"); c != 403 {
		t.Fatalf("null origin on status: %d", c)
	}
}

func TestNonLoopbackPeerRejected(t *testing.T) {
	s := newServer(config{Port: 3210, WebDir: t.TempDir()}, replayBackend{})
	req := httptest.NewRequest(http.MethodGet, "/api/status", nil)
	req.Host = "127.0.0.1:3210"
	req.RemoteAddr = "192.168.1.20:5555"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 403 {
		t.Fatalf("want 403 got %d", rec.Code)
	}
}

// ---------- static ----------

func TestStaticServing(t *testing.T) {
	dir := t.TempDir()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(dir, "assets"), 0o755))
	must(os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html><title>app</title>"), 0o644))
	must(os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("console.log(1)"), 0o644))
	must(os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=1"), 0o644))
	outside := filepath.Join(t.TempDir(), "outside.txt")
	must(os.WriteFile(outside, []byte("outside"), 0o644))
	must(os.Symlink(outside, filepath.Join(dir, "link.txt")))

	h := newHarness(t, config{WebDir: dir}, replayBackend{})
	get := func(p string) (int, string, http.Header) {
		req, _ := http.NewRequest(http.MethodGet, h.ts.URL+p, nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b), resp.Header
	}

	if c, body, hdr := get("/"); c != 200 || !strings.Contains(body, "<title>app") || !strings.HasPrefix(hdr.Get("Content-Type"), "text/html") {
		t.Fatalf("index: %d %q", c, body)
	}
	if c, body, hdr := get("/assets/app.js"); c != 200 || body != "console.log(1)" || !strings.Contains(hdr.Get("Content-Type"), "javascript") {
		t.Fatalf("asset: %d %q %q", c, body, hdr.Get("Content-Type"))
	}
	if c, body, _ := get("/chat/some-route"); c != 200 || !strings.Contains(body, "<title>app") {
		t.Fatalf("SPA fallback: %d", c)
	}
	if c, _, hdr := get("/"); c != 200 || hdr.Get("X-Frame-Options") != "DENY" || hdr.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("missing security headers")
	}
	for _, p := range []string{"/missing.js", "/.env", "/assets/../.env", "/link.txt", "/%2e%2e/outside.txt", "/assets/"} {
		if c, body, _ := get(p); c != 404 || strings.Contains(body, "SECRET") || strings.Contains(body, "outside") {
			t.Fatalf("%s: want 404 got %d %q", p, c, body)
		}
	}

	req, _ := http.NewRequest(http.MethodPost, h.ts.URL+"/", nil)
	resp, _ := http.DefaultClient.Do(req)
	resp.Body.Close()
	if resp.StatusCode != 405 {
		t.Fatalf("POST static want 405 got %d", resp.StatusCode)
	}
}

func TestStaticMissingBuild(t *testing.T) {
	h := newHarness(t, config{WebDir: filepath.Join(t.TempDir(), "nope")}, replayBackend{})
	resp, err := http.Get(h.ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 503 {
		t.Fatalf("want 503 got %d", resp.StatusCode)
	}
}

// ---------- live mode against a mock Hermes ----------

type mockHermes struct {
	*httptest.Server
	handler   atomic.Value // func(http.ResponseWriter, *http.Request)
	lastReq   atomic.Value // *http.Request
	lastBody  atomic.Value // []byte
	healthy   atomic.Bool
	ctxClosed chan struct{}
}

func newMockHermes(t *testing.T) *mockHermes {
	m := &mockHermes{ctxClosed: make(chan struct{}, 4)}
	m.healthy.Store(true)
	m.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+apiKey {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/health":
			if m.healthy.Load() {
				w.Write([]byte(`{"status":"ok"}`))
			} else {
				w.WriteHeader(503)
			}
		case "/v1/chat/completions":
			body, _ := io.ReadAll(r.Body)
			m.lastReq.Store(r)
			m.lastBody.Store(body)
			m.handler.Load().(func(http.ResponseWriter, *http.Request))(w, r)
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(m.Close)
	return m
}

func (m *mockHermes) on(f func(http.ResponseWriter, *http.Request)) { m.handler.Store(f) }

func sseChunk(content string) string {
	b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{"content": content}}}})
	return "data: " + string(b) + "\n\n"
}

const sseFinish = `data: {"choices":[{"delta":{},"finish_reason":"stop"}]}` + "\n\n"

func liveHarness(t *testing.T, m *mockHermes) *harness {
	cfg, err := loadConfig(func(k string) string {
		return map[string]string{"HERMES_BASE_URL": m.URL, "HERMES_API_KEY": apiKey}[k]
	})
	if err != nil {
		t.Fatal(err)
	}
	return newHarness(t, cfg, newHermesBackend(cfg))
}

func TestLiveStreamsAndSendsContract(t *testing.T) {
	m := newMockHermes(t)
	m.on(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, ": keepalive\n\n")
		io.WriteString(w, sseChunk("Hello"))
		io.WriteString(w, "event: hermes.tool.progress\ndata: {\"tool\":\"search\"}\n\n") // ignored side event
		io.WriteString(w, sseChunk(", **world**"))
		io.WriteString(w, sseFinish)
		io.WriteString(w, "data: [DONE]\n\n")
	})
	h := liveHarness(t, m)

	if m := say(t, h.srv, sid1, "hi there"); m.Text != "Hello, **world**" || m.Error != nil {
		t.Fatalf("got %+v", m)
	}

	r := m.lastReq.Load().(*http.Request)
	if r.Method != "POST" || r.Header.Get("X-Hermes-Session-Id") != sid1 || r.Header.Get("Authorization") != "Bearer "+apiKey {
		t.Fatalf("bad upstream request headers: %v", r.Header)
	}
	var body struct {
		Stream   bool
		Model    string
		Messages []struct{ Role, Content string }
	}
	if err := json.Unmarshal(m.lastBody.Load().([]byte), &body); err != nil {
		t.Fatal(err)
	}
	if !body.Stream || body.Model == "" || len(body.Messages) != 2 || body.Messages[0].Role != "system" || body.Messages[1].Role != "user" || body.Messages[1].Content != "hi there" {
		t.Fatalf("bad upstream body: %+v", body)
	}
}

func TestLiveStatus(t *testing.T) {
	m := newMockHermes(t)
	h := liveHarness(t, m)
	status := func() (string, bool) {
		resp, err := http.Get(h.ts.URL + "/api/status")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var st struct {
			Mode      string
			Connected bool
		}
		json.NewDecoder(resp.Body).Decode(&st)
		return st.Mode, st.Connected
	}
	if mode, ok := status(); mode != "live" || !ok {
		t.Fatalf("healthy: %s %v", mode, ok)
	}
	m.healthy.Store(false)
	if mode, ok := status(); mode != "live" || ok {
		t.Fatalf("unhealthy: %s %v", mode, ok)
	}
	m.Close()
	if _, ok := status(); ok {
		t.Fatal("down: should be disconnected")
	}
}

func TestLiveUpstreamErrorsAreSafe(t *testing.T) {
	m := newMockHermes(t)
	h := liveHarness(t, m)
	cases := []struct {
		name string
		fn   func(http.ResponseWriter, *http.Request)
		want string
	}{
		{"500 with leaky body", func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(500)
			io.WriteString(w, `{"error":"panic at /home/me/.hermes key=`+apiKey+`"}`)
		}, msgUpstream},
		{"401", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) }, msgAuth},
		{"429", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(429) }, msgBusy},
		{"redirect not followed", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://evil.example/steal", http.StatusTemporaryRedirect)
		}, msgUpstream},
		{"json instead of sse", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"choices":[]}`)
		}, msgUnreadable},
		{"malformed chunk", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: {not json\n\n")
		}, msgUnreadable},
		{"error mid-stream", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, sseChunk("partial"))
			io.WriteString(w, `data: {"error":{"message":"Model call failed `+apiKey+`"}}`+"\n\n")
		}, "Model call failed"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m.on(c.fn)
			reply := say(t, h.srv, sid1, "hi")
			raw := request(h.srv, "", "chats?id="+sid1, nil).Body.Bytes()
			if strings.Contains(string(raw), apiKey) || strings.Contains(string(raw), "/home/me") || strings.Contains(string(raw), m.URL) {
				t.Fatalf("leaked upstream detail: %s", raw)
			}
			if reply.Error == nil || reply.Error.Message != c.want {
				t.Fatalf("want error %q, got %+v", c.want, reply.Error)
			}
		})
	}
}

func TestLiveUnreachable(t *testing.T) {
	m := newMockHermes(t)
	h := liveHarness(t, m)
	m.Close()
	if reply := say(t, h.srv, sid1, "hi"); reply.Error == nil || reply.Error.Message != msgUnreachable || !strings.Contains(reply.Error.Fix, "gateway") || reply.Error.Action != nil {
		t.Fatalf("got %+v", reply.Error)
	}
	if v := into[appsView](t, request(h.srv, "", "apps", nil), 200); v.Available || strings.Contains(v.Reason, "demo") {
		t.Fatalf("apps: %+v", v)
	}
}

func TestLiveUpstreamInterruption(t *testing.T) {
	m := newMockHermes(t)
	h := liveHarness(t, m)

	// Clean EOF with no finish_reason and no [DONE].
	m.on(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, sseChunk("half a tho"))
	})
	if reply := say(t, h.srv, sid1, "hi"); reply.Text != "half a tho" || reply.Error == nil || reply.Error.Code != "interrupted" {
		t.Fatalf("early EOF: %+v", reply)
	}

	// Connection torn down mid-stream.
	m.on(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, sseChunk("partial"))
		w.(http.Flusher).Flush()
		panic(http.ErrAbortHandler)
	})
	if reply := say(t, h.srv, sid1, "hi"); reply.Error == nil || reply.Error.Code != "interrupted" {
		t.Fatalf("abort: %+v", reply)
	}

	// finish_reason without [DONE] still counts as done.
	m.on(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, sseChunk("ok"))
		io.WriteString(w, sseFinish)
	})
	if reply := say(t, h.srv, sid1, "hi"); reply.Text != "ok" || reply.Error != nil {
		t.Fatalf("finish without DONE: %+v", reply)
	}
}

func TestStopReachesTheModel(t *testing.T) {
	m := newMockHermes(t)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	m.on(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, sseChunk("thinking"))
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			m.ctxClosed <- struct{}{}
		case <-release:
		}
	})
	h := liveHarness(t, m)
	send(t, h.srv, "", sid1, "hi")
	next, leave := h.follow("chat/stream?sessionId=" + sid1)
	for e, ok := next(); e.Type != "delta"; e, ok = next() {
		if !ok {
			t.Fatal("no text")
		}
	}
	leave() // closing the page changes nothing
	if !openChat(t, h.srv, "", sid1).Chat.Running {
		t.Fatal("the reply ended with the page")
	}
	request(h.srv, "", "chat/stop", map[string]string{"sessionId": sid1})
	select {
	case <-m.ctxClosed:
	case <-time.After(3 * time.Second):
		t.Fatal("upstream request was not cancelled")
	}
	if reply := settled(t, h.srv, "", sid1).last(); !reply.Stopped || reply.Error != nil || reply.Text != "thinking" {
		t.Fatalf("a stop is not an error: %+v", reply)
	}
}

// ---------- config ----------

func TestLoadConfig(t *testing.T) {
	env := func(kv map[string]string) func(string) string { return func(k string) string { return kv[k] } }

	cfg, err := loadConfig(env(nil))
	if err != nil || cfg.mode() != "replay" || cfg.Port != 3210 || cfg.WebDir != defaultWebDir || cfg.DevOrigin != "" {
		t.Fatalf("defaults: %+v %v", cfg, err)
	}
	cfg, err = loadConfig(env(map[string]string{"PORT": "8080", "AZARIS_WEB_DIR": "/x", "AZARIS_DEV_ORIGIN": "http://localhost:5173/"}))
	if err != nil || cfg.Port != 8080 || cfg.WebDir != "/x" || cfg.DevOrigin != "http://localhost:5173" {
		t.Fatalf("overrides: %+v %v", cfg, err)
	}
	cfg, err = loadConfig(env(map[string]string{"HERMES_BASE_URL": "http://127.0.0.1:8642/", "HERMES_API_KEY": "k"}))
	if err != nil || cfg.mode() != "live" || cfg.HermesBase.String() != "http://127.0.0.1:8642" {
		t.Fatalf("live: %+v %v", cfg, err)
	}
	if u, _ := url.Parse("https://hermes.example/base"); true {
		cfg, err = loadConfig(env(map[string]string{"HERMES_BASE_URL": u.String(), "HERMES_API_KEY": "k"}))
		if err != nil || cfg.HermesBase.JoinPath("/v1/chat/completions").String() != "https://hermes.example/base/v1/chat/completions" {
			t.Fatalf("https base: %v", err)
		}
	}

	bad := []map[string]string{
		{"PORT": "80a"}, {"PORT": "0"}, {"PORT": "70000"}, {"PORT": " 3210"}, {"PORT": "-1"},
		{"AZARIS_DEV_ORIGIN": "https://evil.example"}, {"AZARIS_DEV_ORIGIN": "http://127.0.0.1"},
		{"HERMES_BASE_URL": "http://127.0.0.1:8642"}, // no key
		{"HERMES_BASE_URL": "http://10.0.0.5:8642", "HERMES_API_KEY": "k"},
		{"HERMES_BASE_URL": "ftp://127.0.0.1", "HERMES_API_KEY": "k"},
		{"HERMES_BASE_URL": "http://u:p@127.0.0.1:8642", "HERMES_API_KEY": "k"},
		{"HERMES_BASE_URL": "http://127.0.0.1:8642?x=1", "HERMES_API_KEY": "k"},
		{"HERMES_BASE_URL": "127.0.0.1:8642", "HERMES_API_KEY": "k"},
		{"HERMES_BASE_URL": "http://127.0.0.1:8642", "HERMES_API_KEY": "a b"},
		{"HERMES_BASE_URL": "http://127.0.0.1:8642", "HERMES_API_KEY": "k", "HERMES_MODEL": "bad model"},
	}
	for _, kv := range bad {
		if _, err := loadConfig(env(kv)); err == nil {
			t.Errorf("expected error for %v", kv)
		} else if strings.Contains(err.Error(), "a b") {
			t.Errorf("error echoes the key: %v", err)
		}
	}
}
