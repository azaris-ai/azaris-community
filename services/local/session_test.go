package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const ownerToken = "test-owner-token-test-owner-token-test-owne"

// owner is s as its signed-in owner sees it.
func owner(s *server) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.sessions.mu.Lock()
		s.sessions.seen[hashToken(ownerToken)] = time.Now().UnixMilli()
		s.sessions.mu.Unlock()
		r.AddCookie(&http.Cookie{Name: s.sessions.cookieName(), Value: ownerToken})
		s.ServeHTTP(w, r)
	})
}

func ask(s *server, method, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://127.0.0.1:3210"+path, strings.NewReader(body))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Origin", "http://127.0.0.1:3210")
	r.Header.Set("Content-Type", "application/json")
	for _, c := range cookies {
		r.AddCookie(c)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}

// liveServer is a managed workspace that has no model connected.
func liveServer(t *testing.T, dir string) *server {
	t.Helper()
	s := newServer(config{Port: 3210}, replayBackend{})
	if err := s.configureManaged(t.Context(), dir, 18642); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.agents.shutdown)
	if err := s.agents.restore(t.Context(), dir); err != nil {
		t.Fatal(err)
	}
	if err := s.sessions.open(filepath.Join(dir, managedStateDir)); err != nil {
		t.Fatal(err)
	}
	return s
}

// Everything a feature registers is private unless it says otherwise.
func TestEveryRouteNeedsSignIn(t *testing.T) {
	s := liveServer(t, t.TempDir())
	open := map[string]bool{"/api/hello": true, "/api/session": true,
		// The app proves itself another way: see TestOnlyTheAppReachesTheMac.
		macLinkPath: true, macAnswerPath: true, macFilePath: true}
	for path, rt := range routes {
		if rt.open != open[path] {
			t.Errorf("%s: open is %v", path, rt.open)
		}
		if rt.open {
			continue
		}
		for _, method := range []string{"GET", "HEAD", "POST", "PUT", "DELETE"} {
			wrong := &http.Cookie{Name: "azaris_3210", Value: strings.Repeat("a", 43)}
			for _, w := range []*httptest.ResponseRecorder{ask(s, method, path, "{}"), ask(s, method, path+"?agent=default", "{}", wrong)} {
				if w.Code != http.StatusUnauthorized {
					t.Errorf("%s %s without sign-in: %d", method, path, w.Code)
				}
			}
		}
	}
	for _, page := range []string{"/", "/index.html", "/app/settings", "/enter"} {
		if w := ask(s, "GET", page, ""); !strings.Contains(w.Body.String(), "sign-in link") {
			t.Errorf("%s shows the app without sign-in", page)
		}
	}
	if w := ask(s, "GET", "/api/unknown", ""); w.Code != http.StatusUnauthorized {
		t.Errorf("unknown route: %d", w.Code)
	}
	var hello map[string]any
	json.Unmarshal(ask(s, "GET", "/api/hello", "").Body.Bytes(), &hello)
	if len(hello) != 4 || hello["app"] != "azaris-community" || hello["kind"] != "live" || hello["version"] != version || hello["signedIn"] != false {
		t.Errorf("hello says %v", hello)
	}
}

func code(t *testing.T, link string) string {
	t.Helper()
	_, code, ok := strings.Cut(link, "/enter#")
	if !ok || !codePattern.MatchString(code) {
		t.Fatalf("bad link %q", link)
	}
	return code
}

func TestSignInLinkWorksOnce(t *testing.T) {
	dir := t.TempDir()
	s := liveServer(t, dir)
	env := func(k string) string { return map[string]string{"AZARIS_MANAGED_DIR": dir, "PORT": "3210"}[k] }
	var out strings.Builder
	if err := openLink(env, &out); err != nil {
		t.Fatal(err)
	}
	body := `{"code":"` + code(t, strings.TrimSpace(out.String())) + `"}`
	w := ask(s, "POST", "/api/session", body)
	cookies := w.Result().Cookies()
	if w.Code != 200 || len(cookies) != 1 || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode || cookies[0].Name != "azaris_3210" {
		t.Fatalf("sign-in: %d %v", w.Code, cookies)
	}
	if w := ask(s, "POST", "/api/session", body); w.Code != 403 {
		t.Errorf("a code worked twice: %d", w.Code)
	}
	if w := ask(s, "GET", "/api/status", "", cookies[0]); w.Code != 200 {
		t.Errorf("signed-in request: %d", w.Code)
	}
	// Neither secret is on disk.
	raw, err := os.ReadFile(filepath.Join(dir, "azaris", "sessions.json"))
	if err != nil || strings.Contains(string(raw), cookies[0].Value) || !strings.Contains(string(raw), hashToken(cookies[0].Value)) {
		t.Errorf("sessions.json: %s %v", raw, err)
	}
	// A restart keeps the browser signed in, and signing out ends it.
	again := newServer(config{Port: 3210}, replayBackend{})
	again.backend = s.backend
	if err := again.sessions.open(filepath.Join(dir, "azaris")); err != nil {
		t.Fatal(err)
	}
	if w := ask(again, "GET", "/api/status", "", cookies[0]); w.Code != 200 {
		t.Errorf("after a restart: %d", w.Code)
	}
	if w := ask(again, "POST", "/api/session", `{"signOut":true}`, cookies[0]); w.Code != 200 {
		t.Errorf("sign out: %d", w.Code)
	}
	if w := ask(again, "GET", "/api/status", "", cookies[0]); w.Code != 401 {
		t.Errorf("after signing out: %d", w.Code)
	}
}

func TestSignInCodesExpireAndGuessingIsLimited(t *testing.T) {
	dir := t.TempDir()
	s := liveServer(t, dir)
	link, err := s.sessions.link(-time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if w := ask(s, "POST", "/api/session", `{"code":"`+code(t, link)+`"}`); w.Code != 403 {
		t.Errorf("expired code: %d", w.Code)
	}
	last := 0
	for range badCodeLimit + 1 {
		last = ask(s, "POST", "/api/session", `{"code":"`+strings.Repeat("x", 43)+`"}`).Code
	}
	if last != 429 {
		t.Errorf("guessing: %d", last)
	}
	// Guessing never locks the owner out.
	link, _ = s.sessions.link(time.Minute)
	if w := ask(s, "POST", "/api/session", `{"code":"`+code(t, link)+`"}`); w.Code != 200 {
		t.Errorf("the owner's code after guesses: %d", w.Code)
	}
	for _, bad := range []string{`{"code":"../../settings.json"}`, `{}`, `{"code":"a","signOut":true}`} {
		if w := ask(s, "POST", "/api/session", bad); w.Code == 200 {
			t.Errorf("accepted %s", bad)
		}
	}
}

// A full disk still has room for an empty file, and none for a session. The
// owner may have to get in to make room.
func TestSignInWorksWithoutRoom(t *testing.T) {
	dir := t.TempDir()
	s := liveServer(t, dir)
	dir = filepath.Join(dir, managedStateDir)
	link, err := s.sessions.link(time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, "signin", hashToken(code(t, link))))
	if err != nil || info.Size() != 0 {
		t.Fatalf("a code takes room: %v %v", info, err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "sessions.json", "x"), 0o700); err != nil {
		t.Fatal(err)
	}
	w := ask(s, "POST", "/api/session", `{"code":"`+code(t, link)+`"}`)
	if w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatalf("no session to save, no sign-in: %d %s", w.Code, w.Body)
	}
	r := httptest.NewRequest("GET", "/api/status", nil)
	r.AddCookie(w.Result().Cookies()[0])
	if !s.sessions.valid(r) {
		t.Error("the session doesn't count")
	}
}

func TestReplayNeedsNoSignIn(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	if w := ask(s, "GET", "/api/status", ""); w.Code != 200 {
		t.Errorf("replay: %d", w.Code)
	}
}

func TestVersionMatchesTheDesktopApp(t *testing.T) {
	raw, err := os.ReadFile("../../apps/desktop/package.json")
	var pkg struct{ Version string }
	if err != nil || json.Unmarshal(raw, &pkg) != nil || pkg.Version != version {
		t.Fatalf("version.go says %s, the desktop app %s", version, pkg.Version)
	}
}
