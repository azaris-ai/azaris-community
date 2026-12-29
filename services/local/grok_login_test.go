//go:build unix

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeGrokHermes stands in for the image's `hermes` CLI. FAKE_MODE picks the
// sign-in outcome; every call appends its argv to $HERMES_HOME/fake-calls.
const fakeGrokHermes = `#!/bin/sh
echo "$*" >> "$HERMES_HOME/fake-calls"
env > "$HERMES_HOME/fake-env"
if [ "$1 $2" = "auth logout" ]; then
  [ "$FAKE_LOGOUT" = "fail" ] && exit 1
  printf '{"version":1,"providers":{},"credential_pool":{},"active_provider":null}' > "$HERMES_HOME/auth.json"
  echo "Logged out of xAI Grok."
  exit 0
fi
echo "Signing in to xAI Grok..."
case "$FAKE_MODE" in
  fail429)
    echo "Login failed: xAI is rate-limiting login requests (HTTP 429). secret-detail-xyz"
    exit 1 ;;
esac
printf '  1. Open: https://auth.x.ai/activate?user_code=WXYZ-12345\n  2. If prompted, enter code: WXYZ-12345\n'
echo "Waiting for sign-in... (press Ctrl+C to cancel)"
case "$FAKE_MODE" in
  hang) exec sleep 600 ;;
  nosave) exit 0 ;;
esac
while [ ! -f "$HERMES_HOME/go" ]; do sleep 0.05; done
printf '{"version":1,"active_provider":"xai-oauth","providers":{},"credential_pool":{"xai-oauth":[{"id":"a1","access_token":"eyJSECRETACCESS","refresh_token":"SECRETREFRESH"}]}}' > "$HERMES_HOME/auth.json"
chmod 644 "$HERMES_HOME/auth.json"
echo 'Added xai-oauth OAuth credential #1: "azaris"'
`

func newTestGrok(t *testing.T, env ...string) (*grokLogin, string) {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "hermes")
	if err := os.WriteFile(bin, []byte(fakeGrokHermes), 0o700); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "agent")
	ctx, cancel := context.WithCancel(context.Background())
	c := newGrokLogin(ctx, dir)
	c.hermesBin = bin
	c.extraEnv = env
	t.Cleanup(func() {
		cancel()
		c.Close()
	})
	return c, dir
}

func grokDo(t *testing.T, c *grokLogin, method, body string) (int, grokStatus, string) {
	t.Helper()
	var r *http.Request
	if body == "" {
		r = httptest.NewRequest(method, grokAPIPath, nil)
	} else {
		r = httptest.NewRequest(method, grokAPIPath, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", "http://127.0.0.1:3210")
	}
	w := httptest.NewRecorder()
	c.ServeHTTP(w, r)
	var st grokStatus
	_ = json.Unmarshal(w.Body.Bytes(), &st)
	return w.Code, st, w.Body.String()
}

func waitGrok(t *testing.T, c *grokLogin, ok func(grokStatus) bool) grokStatus {
	t.Helper()
	deadline := time.Now().Add(40 * time.Second)
	for {
		st := c.status()
		if ok(st) {
			return st
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out; last status %+v", st)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func calls(t *testing.T, dir string) []string {
	b, _ := os.ReadFile(filepath.Join(dir, managedHermesDir, "fake-calls"))
	s := strings.TrimSpace(string(b))
	if s == "" {
		return nil
	}
	return strings.Split(s, "\n")
}

func TestGrokUnavailableWithoutDir(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for _, dir := range []string{"", "relative/dir"} {
		c := newGrokLogin(ctx, dir)
		code, st, _ := grokDo(t, c, http.MethodGet, "")
		if code != 200 || st.Available || st.Connected || st.State != "idle" {
			t.Fatalf("%q GET: %d %+v", dir, code, st)
		}
		code, st, _ = grokDo(t, c, http.MethodPost, `{"action":"start"}`)
		if code != http.StatusConflict || st.Available || c.Connected() {
			t.Fatalf("%q start: %d %+v", dir, code, st)
		}
		c.Close()
		c.Close()
	}
}

func TestGrokSignInConnects(t *testing.T) {
	c, dir := newTestGrok(t)
	var mu sync.Mutex
	var changes []bool
	c.onChange = func(v bool) { mu.Lock(); changes = append(changes, v); mu.Unlock() }

	code, st, _ := grokDo(t, c, http.MethodGet, "")
	if code != 200 || !st.Available || st.Connected || st.State != "idle" {
		t.Fatalf("initial: %d %+v", code, st)
	}
	code, _, _ = grokDo(t, c, http.MethodPost, `{"action":"start"}`)
	if code != 200 {
		t.Fatalf("start: %d", code)
	}
	st = waitGrok(t, c, func(s grokStatus) bool { return s.Code != "" && s.URL != "" })
	if st.State != "pending" || st.URL != "https://auth.x.ai/activate?user_code=WXYZ-12345" || st.Code != "WXYZ-12345" || st.Connected {
		t.Fatalf("pending: %+v", st)
	}
	// A second start while pending does not spawn another login.
	if code, st2, _ := grokDo(t, c, http.MethodPost, `{"action":"start"}`); code != 200 || st2.Code != st.Code {
		t.Fatalf("restart: %d %+v", code, st2)
	}
	if got := calls(t, dir); len(got) != 1 || got[0] != "auth add xai-oauth --type oauth --no-browser --label azaris" {
		t.Fatalf("calls = %q", got)
	}

	home := filepath.Join(dir, managedHermesDir)
	_ = os.WriteFile(filepath.Join(home, "go"), nil, 0o600)
	waitGrok(t, c, func(s grokStatus) bool { return s.State == "connected" })
	code, st, body := grokDo(t, c, http.MethodGet, "")
	if code != 200 || !st.Connected || st.URL != "" || st.Code != "" {
		t.Fatalf("connected: %d %+v", code, st)
	}
	if strings.Contains(body, "SECRET") || strings.Contains(body, "eyJ") {
		t.Fatalf("response leaks a token: %s", body)
	}
	if !c.Connected() {
		t.Fatal("Connected() = false")
	}

	// Private storage: dirs 0700, auth store tightened to 0600.
	for _, p := range []string{dir, home} {
		fi, _ := os.Stat(p)
		if fi.Mode().Perm() != 0o700 {
			t.Fatalf("%s mode %v", p, fi.Mode().Perm())
		}
	}
	if fi, _ := os.Stat(filepath.Join(home, "auth.json")); fi.Mode().Perm() != 0o600 {
		t.Fatalf("auth.json mode %v", fi.Mode().Perm())
	}
	env, _ := os.ReadFile(filepath.Join(home, "fake-env"))
	for _, want := range []string{"HERMES_HOME=" + home, "HOME=" + home, "PYTHONUNBUFFERED=1"} {
		if !strings.Contains(string(env), want+"\n") {
			t.Fatalf("env missing %s", want)
		}
	}
	if strings.Contains(string(env), "OPENAI_API_KEY") || strings.Contains(string(env), "API_SERVER_KEY") {
		t.Fatal("login env carries unrelated secrets")
	}

	// Start when connected is a no-op.
	if code, st, _ := grokDo(t, c, http.MethodPost, `{"action":"start"}`); code != 200 || st.State != "connected" || len(calls(t, dir)) != 1 {
		t.Fatalf("start when connected: %d %+v", code, st)
	}

	// Disconnect runs Hermes' logout once; repeating it is a no-op.
	code, st, _ = grokDo(t, c, http.MethodPost, `{"action":"disconnect"}`)
	if code != 200 || st.Connected || st.State != "idle" || c.Connected() {
		t.Fatalf("disconnect: %d %+v", code, st)
	}
	if code, st, _ = grokDo(t, c, http.MethodPost, `{"action":"disconnect"}`); code != 200 || st.State != "idle" {
		t.Fatalf("disconnect again: %d %+v", code, st)
	}
	if got := calls(t, dir); len(got) != 2 || got[1] != "auth logout xai-oauth" {
		t.Fatalf("calls = %q", got)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(changes) != 2 || !changes[0] || changes[1] {
		t.Fatalf("onChange = %v", changes)
	}
}

func TestGrokCancelStopsLogin(t *testing.T) {
	c, _ := newTestGrok(t, "FAKE_MODE=hang")
	grokDo(t, c, http.MethodPost, `{"action":"start"}`)
	waitGrok(t, c, func(s grokStatus) bool { return s.Code != "" })
	c.mu.Lock()
	run := c.run
	c.mu.Unlock()
	start := time.Now()
	code, st, _ := grokDo(t, c, http.MethodPost, `{"action":"cancel"}`)
	if code != 200 || st.State != "idle" || st.Code != "" || st.URL != "" {
		t.Fatalf("cancel: %d %+v", code, st)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("cancel did not stop the login promptly")
	}
	select {
	case <-run.done:
	default:
		t.Fatal("login process still running")
	}
	if code, st, _ := grokDo(t, c, http.MethodPost, `{"action":"cancel"}`); code != 200 || st.State != "idle" {
		t.Fatalf("cancel again: %d %+v", code, st)
	}
	time.Sleep(100 * time.Millisecond) // the waiter must not resurrect an error
	if st := c.status(); st.State != "idle" {
		t.Fatalf("after cancel: %+v", st)
	}
}

func TestGrokCloseStopsLogin(t *testing.T) {
	c, _ := newTestGrok(t, "FAKE_MODE=hang")
	grokDo(t, c, http.MethodPost, `{"action":"start"}`)
	waitGrok(t, c, func(s grokStatus) bool { return s.Code != "" })
	c.Close()
	c.Close()
	if st := c.status(); st.State != "idle" {
		t.Fatalf("after Close: %+v", st)
	}
	if code, _ := c.start(); code != http.StatusServiceUnavailable {
		t.Fatalf("start after Close: %d", code)
	}
}

func TestGrokFailuresAreSafeMessages(t *testing.T) {
	c, _ := newTestGrok(t, "FAKE_MODE=fail429")
	grokDo(t, c, http.MethodPost, `{"action":"start"}`)
	st := waitGrok(t, c, func(s grokStatus) bool { return s.State == "error" })
	if !strings.Contains(st.Message, "rate-limiting") || strings.Contains(st.Message, "secret-detail") || st.Connected {
		t.Fatalf("429: %+v", st)
	}
	// Cancel clears the error.
	if _, st, _ := grokDo(t, c, http.MethodPost, `{"action":"cancel"}`); st.State != "idle" {
		t.Fatalf("cancel after error: %+v", st)
	}

	c2, _ := newTestGrok(t, "FAKE_MODE=nosave")
	grokDo(t, c2, http.MethodPost, `{"action":"start"}`)
	st = waitGrok(t, c2, func(s grokStatus) bool { return s.State == "error" })
	if st.Connected || !strings.Contains(st.Message, "no Grok session") {
		t.Fatalf("nosave: %+v", st)
	}

	c3, _ := newTestGrok(t, "FAKE_MODE=hang")
	c3.loginTimeout = 300 * time.Millisecond
	grokDo(t, c3, http.MethodPost, `{"action":"start"}`)
	st = waitGrok(t, c3, func(s grokStatus) bool { return s.State == "error" })
	if !strings.Contains(st.Message, "timed out") {
		t.Fatalf("timeout: %+v", st)
	}

	c4, _ := newTestGrok(t, "FAKE_LOGOUT=fail")
	grokDo(t, c4, http.MethodPost, `{"action":"start"}`)
	waitGrok(t, c4, func(s grokStatus) bool { return s.Code != "" })
	_ = os.WriteFile(filepath.Join(c4.hermesHome, "go"), nil, 0o600)
	waitGrok(t, c4, func(s grokStatus) bool { return s.State == "connected" })
	code, st, _ := grokDo(t, c4, http.MethodPost, `{"action":"disconnect"}`)
	if code != http.StatusInternalServerError || !st.Connected {
		t.Fatalf("failed logout must not report disconnected: %d %+v", code, st)
	}
}

func TestGrokConnectedRejectsOddStores(t *testing.T) {
	c, dir := newTestGrok(t)
	home := filepath.Join(dir, managedHermesDir)
	if err := c.ensurePrivate(); err != nil {
		t.Fatal(err)
	}
	auth := filepath.Join(home, "auth.json")
	for name, data := range map[string]string{
		"garbage":       "not json",
		"empty":         `{"providers":{},"credential_pool":{}}`,
		"other":         `{"credential_pool":{"anthropic":[{"access_token":"a","refresh_token":"b"}]}}`,
		"no refresh":    `{"providers":{"xai-oauth":{"tokens":{"access_token":"a"}}}}`,
		"empty entries": `{"credential_pool":{"xai-oauth":[{}]}}`,
	} {
		_ = os.WriteFile(auth, []byte(data), 0o600)
		if c.Connected() {
			t.Fatalf("%s: Connected() = true", name)
		}
	}
	_ = os.WriteFile(auth, []byte(`{"providers":{"xai-oauth":{"tokens":{"access_token":"a","refresh_token":"b"}}}}`), 0o600)
	if !c.Connected() {
		t.Fatal("singleton session not seen")
	}
	// A symlinked store is never trusted.
	real := filepath.Join(t.TempDir(), "elsewhere.json")
	_ = os.Rename(auth, real)
	_ = os.Symlink(real, auth)
	if c.Connected() {
		t.Fatal("symlinked auth.json trusted")
	}
	if err := c.ensurePrivate(); err == nil {
		t.Fatal("ensurePrivate accepted a symlinked auth store")
	}
}

func TestGrokHTTPValidation(t *testing.T) {
	c, _ := newTestGrok(t)
	post := func(ct, origin, body string) int {
		r := httptest.NewRequest(http.MethodPost, grokAPIPath, strings.NewReader(body))
		if ct != "" {
			r.Header.Set("Content-Type", ct)
		}
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		c.ServeHTTP(w, r)
		return w.Code
	}
	o := "http://127.0.0.1:3210"
	cases := []struct {
		ct, origin, body string
		want             int
	}{
		{"application/json", "", `{"action":"start"}`, 403},
		{"text/plain", o, `{"action":"start"}`, 415},
		{"application/json", o, `{"action":"nope"}`, 400},
		{"application/json", o, `{"action":"start","url":"x"}`, 400},
		{"application/json", o, `{"action":"start"}{}`, 400},
		{"application/json", o, `nope`, 400},
	}
	for _, tc := range cases {
		if got := post(tc.ct, tc.origin, tc.body); got != tc.want {
			t.Fatalf("%+v: got %d", tc, got)
		}
	}
	w := httptest.NewRecorder()
	c.ServeHTTP(w, httptest.NewRequest(http.MethodDelete, grokAPIPath, nil))
	if w.Code != 405 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("DELETE: %d", w.Code)
	}
	w = httptest.NewRecorder()
	c.ServeHTTP(w, httptest.NewRequest(http.MethodGet, grokAPIPath+"/x", nil))
	if w.Code != 404 {
		t.Fatalf("bad path: %d", w.Code)
	}
}

// Opt-in check against the real pinned image, offline:
//
//	GOOS=linux go test -c -o grok.test && docker run --rm --network none --user hermes \
//	  -v "$PWD/grok.test:/t:ro" -e AZARIS_GROK_REAL_HERMES=1 --entrypoint /t \
//	  nousresearch/hermes-agent:v0.23.5 -test.run GrokRealHermesOffline -test.v
func TestGrokRealHermesOffline(t *testing.T) {
	if os.Getenv("AZARIS_GROK_REAL_HERMES") != "1" {
		t.Skip("set AZARIS_GROK_REAL_HERMES=1 inside the Hermes image with --network none")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c := newGrokLogin(ctx, filepath.Join(t.TempDir(), "agent"))
	defer c.Close()
	if code, st, _ := grokDo(t, c, http.MethodPost, `{"action":"start"}`); code != 200 || st.State != "pending" {
		t.Fatalf("start: %d %+v", code, st)
	}
	st := waitGrok(t, c, func(s grokStatus) bool { return s.State != "pending" })
	if st.State != "error" || st.Connected || !strings.Contains(st.Message, "Couldn't reach xAI") {
		t.Fatalf("offline sign-in: %+v", st)
	}
	if code, st, _ := grokDo(t, c, http.MethodPost, `{"action":"disconnect"}`); code != 200 || st.State != "idle" {
		t.Fatalf("disconnect: %d %+v", code, st)
	}
}

func TestGrokDeviceCode(t *testing.T) {
	login, _ := newTestGrok(t)
	script := `#!/bin/sh
[ "$3" = xai-oauth ] || exit 1
printf '  1. Open: https://auth.x.ai/activate?user_code=ABCD-1234\n  2. If prompted, enter code: ABCD-1234\n'
exec sleep 60
`
	if err := os.WriteFile(login.hermesBin, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/subscriptions/supergrok", strings.NewReader(`{"action":"start"}`))
	r.Header.Set("Origin", "http://127.0.0.1:3210")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	login.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	status := waitGrok(t, login, func(st grokStatus) bool { return st.Code != "" })
	if status.Code != "ABCD-1234" || status.URL != "https://auth.x.ai/activate?user_code=ABCD-1234" {
		t.Fatal("incorrect Grok challenge")
	}
	login.cancel()
	for _, u := range []string{"https://auth.x.ai.bad.example/", "https://auth.x.ai@elsewhere.test", "http://auth.x.ai", "https://auth.x.ai/path?token=hidden"} {
		if grokVerificationLink(u) != "" {
			t.Fatal("unsafe URL")
		}
	}
}
