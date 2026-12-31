package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

func TestAccountSignsInThroughTheBrowserAndOut(t *testing.T) {
	var got map[string]string
	status := http.StatusOK
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = nil
		_ = json.NewDecoder(r.Body).Decode(&got)
		if r.URL.Path != "/api/community-app/exchange" || r.Header.Get("Cookie") != "" {
			t.Errorf("asked %s", r.URL.Path)
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"id":"user-1","email":"owner@example.com"}`))
	}))
	defer site.Close()
	s := &server{agents: &agentRegistry{}}
	a := &s.agents.account
	post := func(action string) signInView {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/api/account", strings.NewReader(`{"action":"`+action+`"}`))
		r.Host = "127.0.0.1:4555" // a forwarded port
		s.handleAccount(w, r)
		var v signInView
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &v) != nil {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		return v
	}
	back := func(q url.Values) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.serveAccountReturn(w, httptest.NewRequest(http.MethodGet, accountReturn+"?"+q.Encode(), nil))
		return w
	}

	// Nothing to sign in to in a workspace without a folder of its own.
	w := httptest.NewRecorder()
	s.handleAccount(w, httptest.NewRequest(http.MethodPost, "/api/account", strings.NewReader(`{"action":"signin"}`)))
	if w.Code != 403 {
		t.Fatalf("started without a workspace: %d", w.Code)
	}

	dir := tempDir(t)
	a.open(dir)
	a.site = site.URL
	address, err := url.Parse(post("signin").URL)
	state := address.Query().Get("s")
	if err != nil || address.Path != "/desktop/signin" || !strings.HasPrefix(state, "acct_4555_") || len(state) != len("acct_4555_")+43 {
		t.Fatalf("sent the browser to %s", address)
	}
	if w := back(url.Values{"code": {"c"}, "s": {"acct_4555_other"}}); w.Code != 400 || got != nil {
		t.Fatalf("took a sign-in nobody started: %d", w.Code)
	}
	if w := back(url.Values{"code": {"c"}, "s": {state}}); w.Code != 303 || w.Header().Get("Location") != accountReturn {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	sum := sha256.Sum256([]byte(got["code_verifier"]))
	if got["code"] != "c" || !strings.HasSuffix(state, base64.RawURLEncoding.EncodeToString(sum[:])) {
		t.Fatalf("sent %v", got)
	}
	if w := back(url.Values{"code": {"c"}, "s": {state}}); w.Code != 400 {
		t.Fatalf("worked twice: %d", w.Code)
	}
	raw, _ := os.ReadFile(a.path)
	if string(raw) != `{"id":"user-1","email":"owner@example.com"}` {
		t.Fatalf("saved %s", raw)
	}
	var again accountStore
	if again.open(dir); again.saved.Email != "owner@example.com" {
		t.Fatal("forgot the account on a restart")
	}

	// A refused or late sign-in leaves the account as it was.
	status = http.StatusBadRequest
	next, _ := url.Parse(post("signin").URL)
	if w := back(url.Values{"code": {"c"}, "s": next.Query()["s"]}); w.Code != 400 || a.saved.ID != "user-1" {
		t.Fatalf("%d %v", w.Code, a.saved)
	}
	status = http.StatusOK
	next, _ = url.Parse(post("signin").URL)
	a.until = time.Now().Add(-time.Second)
	if w := back(url.Values{"code": {"c"}, "s": next.Query()["s"]}); w.Code != 400 {
		t.Fatalf("took a late one: %d", w.Code)
	}

	if v := post("signout"); v.Email != "" || !v.Available {
		t.Fatalf("%+v", v)
	}
	if _, err := os.Stat(a.path); !os.IsNotExist(err) {
		t.Fatalf("kept the file: %v", err)
	}
}
