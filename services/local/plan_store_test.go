//go:build unix

package main

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// signOutHermes stands in for `hermes auth logout <provider>`.
func signOutHermes(t *testing.T) string {
	path := filepath.Join(t.TempDir(), "hermes")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n[ \"$1 $2\" = 'auth logout' ] || exit 1\nprintf '{\"version\":1}' > \"$HERMES_HOME/auth.json\"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	return path
}

func fakeAgent(t *testing.T, s *server, agent string) *managedRuntime {
	slot := s.agents.acquire(agent)
	defer slot.use.RUnlock()
	m := slot.server.backend.(*managedRuntime)
	m.hermesBin, m.extraEnv, m.gatewayPort = os.Args[0], []string{"AZARIS_FAKE_HERMES=1"}, freePort(t)
	return m
}

func planRequest(m *managedRuntime, plan, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/api/subscriptions/"+plan, strings.NewReader(body))
	r.Header.Set("Origin", "http://127.0.0.1")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	m.servePlan(w, r)
	return w
}

func TestOneSignInServesEveryAgent(t *testing.T) {
	s := liveServer(t, t.TempDir())
	names := map[string]string{"follower": newAgent(t, s, "Second", 201), "own": newAgent(t, s, "Third", 201)}
	first, second, third := fakeAgent(t, s, defaultAgent), fakeAgent(t, s, names["follower"]), fakeAgent(t, s, names["own"])
	set := func(m *managedRuntime, body string) {
		t.Helper()
		if code, got := setupReq(t, m, "POST", body); code != 200 {
			t.Fatal(got)
		}
	}
	runs := func(m *managedRuntime) string {
		now := m.settingsNow()
		return strings.TrimSpace(now.Provider + " " + now.Model)
	}
	set(first, `{"provider":"openai","model":"gpt-6-sol","apiKey":"test-only-main-key"}`)
	set(third, `{"provider":"anthropic","model":"claude-opus-5-6","apiKey":"test-only-own-key"}`)
	eventually(t, "the second agent follows", func() bool { return runs(second) == "openai gpt-6-sol" })
	if got := parsed[sharedConnection](t, agentRequest(t, s, defaultAgent, "setup/shared", nil, 200, "managed")).Followers; !slices.Equal(got, []string{"Second"}) {
		t.Fatal(got)
	}

	// Signed in once, every agent can pick the plan and choose its own model.
	signedIn(t, first.plans)
	os.WriteFile(first.plans.grok.authPath(), []byte(authFile("a", "r", "")), 0o600)
	for _, m := range []*managedRuntime{first, second, third} {
		if raw, err := os.ReadFile(filepath.Join(m.hermesHome, "auth.json")); err != nil || !strings.Contains(string(raw), "refresh") {
			t.Fatal("its Hermes doesn't see the sign-in", err)
		}
	}
	set(first, `{"provider":"chatgpt","model":"gpt-6-astra"}`)
	set(third, `{"provider":"chatgpt","model":"gpt-6.1-sol"}`)
	eventually(t, "a follower goes to the plan too", func() bool { return runs(second) == "chatgpt gpt-6-astra" })
	if runs(third) != "chatgpt gpt-6.1-sol" {
		t.Fatal(runs(third))
	}
	if got := parsed[sharedConnection](t, agentRequest(t, s, names["own"], "setup/shared", nil, 200, "managed")); got.Following || !got.CanFollow || got.MainProvider != "chatgpt" {
		t.Fatalf("%+v", got)
	}

	// Signing out anywhere is for all of them. Another plan takes over, a
	// key that is billed by use does not.
	n := &nativeSession{cli: filepath.Join(t.TempDir(), "plan"), provider: "claude-plan"}
	os.WriteFile(n.cli, []byte("#!/bin/sh\nif [ $1 = disconnect ]; then echo offline > $0.out; fi\ncat $0.out 2>/dev/null || echo 0\n"), 0o700)
	first.plans.native = map[string]*nativeSession{"claude-plan": n}
	if err := n.check(t.Context(), "status"); err != nil {
		t.Fatal(err)
	}
	first.plans.grok.replaceSession(nil)
	if w := planRequest(third, "chatgpt", `{"action":"disconnect"}`); w.Code != 200 || first.plans.connected(chatgptID) {
		t.Fatal(w.Code, w.Body)
	}
	for _, m := range []*managedRuntime{first, second, third} {
		if got := runs(m); !strings.HasPrefix(got, "claude-plan") {
			t.Fatal(got)
		}
	}
	if !second.follows() || third.follows() {
		t.Fatal("signing out changed who follows")
	}
	if w := planRequest(first, "claude-plan", `{"action":"disconnect"}`); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	for _, m := range []*managedRuntime{first, second, third} {
		if m.configured() {
			t.Fatal("it went on without being asked", runs(m))
		}
	}
	if third.settingsNow().Connections["anthropic"].APIKey != "test-only-own-key" {
		t.Fatal("a saved key is gone")
	}
}

// Releases before this one had every agent sign in by itself.
func TestAgentsBringTheirOwnSignIns(t *testing.T) {
	dir := t.TempDir()
	s := liveServer(t, dir)
	second := newAgent(t, s, "Second", 201)
	s.agents.shutdown()

	homes := []string{dir, filepath.Join(dir, "agents", second)}
	put := func(path, body string) {
		t.Helper()
		os.MkdirAll(filepath.Dir(path), 0o700)
		os.Remove(path)
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	os.RemoveAll(filepath.Join(dir, plansDir))
	auth := func(plan, name string) string {
		return `"` + plan + `":[{"access_token":"` + name + `-access","refresh_token":"` + name + `-refresh"}]`
	}
	put(filepath.Join(homes[0], "hermes/auth.json"), `{"version":1,"credential_pool":{`+auth(grokProviderID, "main")+`,`+auth("openai-codex", "old")+`,"openrouter":[{"access_token":"key"}]}}`)
	put(filepath.Join(homes[1], "hermes/auth.json"), `{"version":1,"credential_pool":{`+auth(grokProviderID, "second")+`}}`)
	put(filepath.Join(homes[1], "azaris/claude/.credentials.json"), claudeFile("second", time.Now().Add(5*time.Hour)))
	put(filepath.Join(homes[1], "azaris/claude/.claude.json"), `{"numStartups":3,"oauthAccount":{"accountUuid":"u"}}`)
	put(filepath.Join(homes[1], "azaris/settings.json"), `{"provider":"openai","model":"gpt-6-sol","apiKey":"test-only-main-key","gatewayKey":"test-only-gateway-key","follow":true,"kept":true}`)
	put(filepath.Join(homes[0], "azaris/settings.json"), `{"provider":"chatgpt","model":"gpt-6-astra","gatewayKey":"test-only-gateway-key"}`)

	for range 2 { // and again: nothing changes any more
		s = liveServer(t, dir)
		main, other := fakeAgent(t, s, defaultAgent), fakeAgent(t, s, second)
		raw, _ := os.ReadFile(main.plans.shared(authStore))
		if got := string(raw); !strings.Contains(got, "main-refresh") || strings.Contains(got, `"key"`) || strings.Contains(got, "second-refresh") || strings.Contains(got, "old-refresh") {
			t.Fatal(got)
		}
		for _, m := range []*managedRuntime{main, other} {
			for name, rel := range storeLinks {
				if to, err := os.Readlink(filepath.Join(m.hermesHome, rel)); err != nil || to != m.plans.shared(name) {
					t.Fatal(rel, to, err)
				}
			}
			if pass, _ := os.ReadFile(filepath.Join(m.claudeHome(), claudeLogin)); !strings.Contains(string(pass), "second-access") || strings.Contains(string(pass), "second-refresh") {
				t.Fatalf("%s", pass)
			}
			if who := readState(m.claudeHome())["oauthAccount"]; !strings.Contains(string(who), `"u"`) {
				t.Fatalf("%s", who)
			}
		}
		if raw, _ := os.ReadFile(filepath.Join(main.plans.claudeHome(), claudeLogin)); !strings.Contains(string(raw), "second-refresh") {
			t.Fatalf("%s", raw)
		}
		if string(readState(other.claudeHome())["numStartups"]) != "3" {
			t.Fatal("Claude Code's own notes are gone")
		}
		// The old ChatGPT sign-in is gone, and the agents wait for a new one.
		eventually(t, "it follows the main agent to its plan", func() bool { return other.settingsNow().Provider == "chatgpt" })
		s.agents.shutdown()
	}
}

func claudeFile(name string, ends time.Time) string {
	raw, _ := json.Marshal(map[string]any{"mcpOAuth": "private", "claudeAiOauth": map[string]any{
		"accessToken": name + "-access", "refreshToken": name + "-refresh", "expiresAt": ends.UnixMilli(), "scopes": []string{"user:inference"}, "subscriptionType": "max"}})
	return string(raw)
}

func TestClaudePassesAreRenewedInOnePlace(t *testing.T) {
	s := liveServer(t, t.TempDir())
	ids := []string{defaultAgent, newAgent(t, s, "Second", 201)}
	agents := []*managedRuntime{fakeAgent(t, s, ids[0]), fakeAgent(t, s, ids[1])}
	plans := agents[0].plans
	home := plans.claudeHome()
	log := filepath.Join(t.TempDir(), "log")
	cli := filepath.Join(t.TempDir(), "azaris-plan")
	next := filepath.Join(t.TempDir(), "next")
	os.WriteFile(next, []byte(claudeFile("new", time.Now().Add(8*time.Hour))), 0o600)
	os.WriteFile(cli, []byte("#!/bin/sh\necho $1 >> "+log+"\nif [ $1 = disconnect ]; then rm "+home+"/.credentials.json; echo offline; exit; fi\ncp "+next+" "+home+"/.credentials.json; echo 0\n"), 0o700)
	plans.native = map[string]*nativeSession{"claude-plan": {cli: cli, provider: "claude-plan"}}
	sees := func(want string) {
		t.Helper()
		for _, m := range agents {
			path := filepath.Join(m.claudeHome(), claudeLogin)
			raw, err := os.ReadFile(path)
			if want == "" {
				if !os.IsNotExist(err) || readState(m.claudeHome())["oauthAccount"] != nil {
					t.Fatal("it kept its pass", err)
				}
				continue
			}
			info, _ := os.Stat(path)
			if err != nil || !strings.Contains(string(raw), want) || strings.Contains(string(raw), "refresh") || strings.Contains(string(raw), "private") || info.Mode() != fs.FileMode(0o600) {
				t.Fatalf("%s %v", raw, err)
			}
		}
	}
	asked := func() string { raw, _ := os.ReadFile(log); return strings.TrimSpace(string(raw)) }

	os.WriteFile(filepath.Join(home, claudeAccount), []byte(`{"oauthAccount":{"accountUuid":"u"}}`), 0o600)
	os.WriteFile(filepath.Join(home, claudeLogin), []byte(claudeFile("old", time.Now().Add(time.Hour))), 0o600)
	plans.keepPass()
	sees("old-access")
	if asked() != "" {
		t.Fatal("renewed too early")
	}
	os.WriteFile(filepath.Join(home, claudeLogin), []byte(claudeFile("old", time.Now().Add(time.Minute))), 0o600)
	plans.keepPass()
	sees("new-access")
	plans.keepPass()
	if asked() != "status" {
		t.Fatal(asked())
	}
	// A renewal that fails is tried again, but not at once.
	os.WriteFile(next, []byte(claudeFile("old", time.Now().Add(-time.Minute))), 0o600)
	plans.renewed = time.Time{}
	os.WriteFile(filepath.Join(home, claudeLogin), []byte(claudeFile("old", time.Now().Add(-time.Minute))), 0o600)
	plans.keepPass()
	plans.keepPass()
	if asked() != "status\nstatus" {
		t.Fatal(asked())
	}
	if w := planRequest(agents[1], "claude-plan", `{"action":"disconnect"}`); w.Code != http.StatusOK {
		t.Fatal(w.Code, w.Body)
	}
	sees("")
}
