package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func connectionChange(t *testing.T, m *managedRuntime, body string, want int) map[string]any {
	t.Helper()
	code, data := setupReq(t, m, "POST", body)
	raw, _ := json.Marshal(data)
	if code != want || bytes.Contains(raw, []byte("fixture-key-")) || bytes.Contains(raw, []byte("gatewayKey")) {
		t.Fatalf("unsafe or wrong setup response: got %d want %d", code, want)
	}
	return data
}

func TestSavedConnectionsAndNoFallback(t *testing.T) {
	dir := t.TempDir()
	m := newTestManaged(t, dir, nil)
	connectionChange(t, m, `{"provider":"openai","model":"first","apiKey":"fixture-key-first"}`, 200)
	waitConnected(t, m)
	connectionChange(t, m, `{"provider":"anthropic","model":"second","apiKey":"fixture-key-second"}`, 200)
	waitConnected(t, m)
	m.Shutdown()
	m = newTestManaged(t, dir, nil)
	waitConnected(t, m)
	st := m.status(t.Context())
	models := map[string]string{}
	for _, p := range st.Providers {
		if p.Saved {
			models[p.ID] = p.SavedModel
		}
	}
	if len(models) != 2 || models["openai"] != "first" || models["anthropic"] != "second" {
		t.Fatal("inactive key lost after restart")
	}
	connectionChange(t, m, `{"provider":"openai","model":"new-model","apiKey":""}`, 200)
	waitConnected(t, m)
	_, env := fakeRun(t, m)
	if env["OPENAI_API_KEY"] != "fixture-key-first" || env["ANTHROPIC_API_KEY"] != "" {
		t.Fatal("wrong credential after switch")
	}
	st2 := connectionChange(t, m, `{"action":"disconnect","provider":"openai"}`, 200)
	if st2["configured"] != false || m.configured() || m.Connected(t.Context()) {
		t.Fatal("active disconnect must stop, not fall back")
	}
	data, _ := os.ReadFile(filepath.Join(m.stateDir, managedSettings))
	if bytes.Contains(data, []byte("fixture-key-first")) || !bytes.Contains(data, []byte("fixture-key-second")) {
		t.Fatal("wrong key removed")
	}
	m.Shutdown()
	m = newTestManaged(t, dir, nil)
	if m.configured() {
		t.Fatal("restarted on a different connection")
	}
	connectionChange(t, m, `{"provider":"openai","model":"gpt-5"}`, 400)
	connectionChange(t, m, `{"provider":"anthropic","model":"second"}`, 200)
	waitConnected(t, m)
	connectionChange(t, m, `{"provider":"xai","model":"test","apiKey":"fixture-key-third"}`, 200)
	waitConnected(t, m)
	_, proc := m.current()
	connectionChange(t, m, `{"action":"disconnect","provider":"anthropic"}`, 200)
	if _, next := m.current(); proc != next || !m.configured() {
		t.Fatal("removing an inactive key disrupted active agent")
	}
	connectionChange(t, m, `{"action":"disconnect","provider":"anthropic"}`, 404)
	connectionChange(t, m, `{"action":"delete","provider":"xai"}`, 400)
}

func TestCustomEndpointCannotInheritKey(t *testing.T) {
	t.Setenv("AZARIS_CUSTOM_BASE_URL", "https://first.example.com/v1")
	dir := t.TempDir()
	m := newTestManaged(t, dir, nil)
	connectionChange(t, m, `{"provider":"openai","apiKey":"fixture-key-openai"}`, 200)
	connectionChange(t, m, `{"provider":"custom","model":"model","apiKey":"fixture-key-private"}`, 200)
	waitConnected(t, m)
	_, env := fakeRun(t, m)
	if env["OPENAI_BASE_URL"] != "https://first.example.com/v1" || env["OPENAI_API_KEY"] != "fixture-key-private" {
		t.Fatal("wrong custom configuration")
	}
	m.Shutdown()
	t.Setenv("AZARIS_CUSTOM_BASE_URL", "https://other.example.com/v1")
	next := newTestManaged(t, dir, nil)
	if next.configured() {
		t.Fatal("endpoint changed but the model started")
	}
	connectionChange(t, next, `{"provider":"custom","model":"model"}`, 400)
	connectionChange(t, next, `{"provider":"openai","model":"model"}`, 200)
	waitConnected(t, next)
	_, env = fakeRun(t, next)
	if env["OPENAI_BASE_URL"] != "" || env["OPENAI_API_KEY"] != "fixture-key-openai" {
		t.Fatal("custom credentials crossed providers")
	}
}

func TestPlanActivation(t *testing.T) {
	for _, p := range planProviders {
		t.Run(p.ID, func(t *testing.T) {
			m := newTestManaged(t, t.TempDir(), nil)
			request := fmt.Sprintf(`{"provider":%q,"model":%q}`, p.ID, p.Model)
			connectionChange(t, m, request, 409)
			connectionChange(t, m, fmt.Sprintf(`{"provider":%q,"apiKey":"fixture-key-no"}`, p.ID), 400)
			if p.ID == chatgptID {
				signedIn(t, m.plans)
				p.BaseURL = m.plans.relay.url
			} else if err := writePrivateFile(m.plans.shared(authStore), []byte(authFile("a", "r", ""))); err != nil {
				t.Fatal(err)
			}
			connectionChange(t, m, request, 200)
			waitConnected(t, m)
			cfg := readConfig(t, m)["model"].(map[string]any)
			_, env := fakeRun(t, m)
			if cfg["provider"] != p.Hermes || cfg["base_url"] != p.BaseURL || env["OPENAI_API_KEY"] != "" || env["XAI_API_KEY"] != "" {
				t.Fatal("wrong subscription runtime settings")
			}
			for _, alt := range planProviders {
				if m.plans.connected(alt.ID) != (alt.ID == p.ID) {
					t.Fatal("unrelated sign-in marked connected")
				}
			}
			if key := env["AZARIS_CHATGPT_KEY"]; (key != "") != (p.ID == chatgptID) || strings.Contains(fmt.Sprint(env), "access-1") {
				t.Fatal("an agent holds the sign-in, or can't use it")
			}
			m.plans.grok.hermesBin = signOutHermes(t)
			for _, action := range []string{"cancel", "disconnect"} {
				still := action == "cancel"
				r := httptest.NewRequest("POST", "/api/subscriptions/"+p.ID, strings.NewReader(`{"action":"`+action+`"}`))
				r.Header.Set("Origin", "http://127.0.0.1")
				r.Header.Set("Content-Type", "application/json")
				w := httptest.NewRecorder()
				m.servePlan(w, r)
				if w.Code != 200 || m.configured() != still || m.plans.connected(p.ID) != still {
					t.Fatal(action, w.Code, w.Body)
				}
			}
		})
	}
}

func TestSubscriptionUsagePrivacy(t *testing.T) {
	out, err := readUsage(strings.NewReader(`{"provider":"p","title":"private email","windows":[{"label":"Weekly","used_percent":17,"resets_at":"2026-12-22T09:00:00Z"},{"label":"secret-cli-output","used_percent":48,"detail":"private"},{"label":"Session","used_percent":150}]}`), "p")
	raw, _ := json.Marshal(out)
	if err != nil || len(out.Windows) != 2 || out.Windows[0].Used != 17 || out.Windows[0].Label != "Weekly" || out.Windows[0].Reset == "" || bytes.Contains(raw, []byte("private")) || bytes.Contains(raw, []byte("secret")) {
		t.Fatal("unsafe usage output")
	}
}

func TestSubscriptionRoutesRequireLive(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	defer s.agents.shutdown()
	for _, id := range []string{"chatgpt", "supergrok", "limits"} {
		agentRequest(t, s, "", "subscriptions/"+id, nil, http.StatusForbidden, "replay")
		agentRequest(t, s, "", "subscriptions/"+id, map[string]string{"action": "start"}, 403, "replay")
	}
}

// Earlier builds could run an agent on Gemini. It waits for another choice.
func TestRemovedProviderIsForgotten(t *testing.T) {
	for _, id := range []string{"gemini", "google-ai-ultra"} {
		s := &managedSettingsFile{Provider: id, Model: "gemini-3.8-flash", GatewayKey: "fixture-key-gateway",
			Connections: map[string]savedCredential{"gemini": {Model: "gemini-3.8-flash", APIKey: "fixture-key-google"}, "openai": {Model: "gpt-6-sol", APIKey: "fixture-key-openai"}}}
		if id == "gemini" {
			s.APIKey = "fixture-key-google"
		}
		if err := s.validate(); err != nil || s.Provider != "" || s.APIKey != "" || len(s.Connections) != 1 || s.Connections["openai"].APIKey == "" {
			t.Fatalf("%s: %v %+v", id, err, s)
		}
	}
}
