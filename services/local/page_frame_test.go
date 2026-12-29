package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPageFrameAddressHoldsNothingElse(t *testing.T) {
	dir := t.TempDir()
	for name, text := range map[string]string{"index.html": "the app", "page-frame.html": "empty frame", "app.js": "code"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s := newServer(config{Port: 3210, WebDir: dir}, replayBackend{})
	get := func(host, path string) (int, string, http.Header) {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.Host, r.RemoteAddr = host, "127.0.0.1:5000"
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w.Code, w.Body.String(), w.Header()
	}
	page := "page-0123456789abcdef01234567.localhost:3210"
	code, body, h := get(page, "/page-frame.html")
	csp := h.Get("Content-Security-Policy")
	if code != 200 || body != "empty frame" || h.Get("X-Frame-Options") != "" ||
		!strings.Contains(csp, "default-src 'none'") || !strings.Contains(csp, "form-action 'none'") || !strings.HasSuffix(csp, "frame-ancestors http://127.0.0.1:3210 http://localhost:3210") {
		t.Fatalf("frame: %d %q %v", code, body, h)
	}
	for _, path := range []string{"/", "/app.js", "/index.html", "/api/status", "/api/chats", "/enter", "/oauth/callback"} {
		if code, _, _ := get(page, path); code != 404 {
			t.Errorf("%s answers %d at a page's address", path, code)
		}
	}
	for _, host := range []string{"page-0123456789abcdef01234567.localhost:80", "page-1.localhost:3210", "evil.localhost:3210", "page-0123456789abcdef01234567.localhost.evil.example:3210", "page-0123456789abcdef01234567.evil.example:3210"} {
		if code, _, _ := get(host, "/page-frame.html"); code != 403 {
			t.Errorf("%s: %d", host, code)
		}
	}
	if code, _, _ := get("127.0.0.1:3210", "/page-frame.html"); code != 404 {
		t.Errorf("the app's own address serves the frame: %d", code)
	}
	// Through a tunnel it answers at [::1] too, and says so to the app alone.
	for origin, allowed := range map[string]string{"http://127.0.0.1:3210": "http://127.0.0.1:3210", "http://evil.example": "", "null": ""} {
		r := httptest.NewRequest(http.MethodGet, "/page-frame.html", nil)
		r.Host, r.RemoteAddr = "[::1]:3210", "127.0.0.1:5000"
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		if s.ServeHTTP(w, r); w.Code != 200 || w.Body.String() != "empty frame" || w.Header().Get("Access-Control-Allow-Origin") != allowed || w.Header().Get("X-Frame-Options") != "DENY" {
			t.Errorf("%s at [::1]: %d %v", origin, w.Code, w.Header())
		}
	}
	for _, path := range []string{"/", "/api/hello", "/enter"} {
		if code, _, _ := get("[::1]:3210", path); code != 403 {
			t.Errorf("%s answers %d at [::1]", path, code)
		}
	}
	if _, _, h := get("127.0.0.1:3210", "/"); h.Get("X-Frame-Options") != "DENY" || h.Get("Content-Security-Policy") != "frame-src 'self' http://*.localhost:3210; frame-ancestors 'none'" {
		t.Errorf("app headers: %v", h)
	}
}
