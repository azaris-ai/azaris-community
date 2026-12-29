package main

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"testing"
)

func TestCustomProviderCatalog(t *testing.T) {
	for _, raw := range []string{
		"", "http://models.example.com/v1", "https://models.example.com:8080/v1", "https://models.example.com:/v1",
		"https://127.0.0.1/v1", "https://[::1]/v1", "https://localhost/v1", "https://agent.local/v1",
		"https://0x7f.0x0.0x0.0x1/v1", "https://169.254.169.254/", "https://metadata.google.internal/v1",
		"https://user:pass@models.example.com/v1", "https://models.example.com/v1?key=private",
		"https://models.example.com/v1?", "https://models.example.com/v1#fragment", "https://models.example.com/v1#",
		"https://models.example.com/v1//", "https://models.example.com/v1/../other", "https://models.example.com/v1/%2f",
		"https://models.example.com/${TOKEN}", "https://models.example.com/\n", "https://models.example.com/\\test",
	} {
		t.Setenv("AZARIS_CUSTOM_BASE_URL", raw)
		if _, ok := findManagedProvider("custom"); ok {
			t.Errorf("accepted invalid endpoint %q", raw)
		}
	}
	t.Setenv("AZARIS_CUSTOM_BASE_URL", "https://Models.Example.COM:443/api/v1/")
	p, ok := findManagedProvider("custom")
	if !ok || p.BaseURL != "https://models.example.com/api/v1" || p.KeyEnv != "OPENAI_API_KEY" || p.Hermes != "custom" || p.Model != "" {
		t.Errorf("custom provider: %+v", p)
	}
}

func TestCatalogHermesConfiguration(t *testing.T) {
	t.Setenv("AZARIS_CUSTOM_BASE_URL", "https://models.example.com/v1")
	t.Setenv("OPENAI_BASE_URL", "https://unrelated.example.org")
	m := &managedRuntime{hermesHome: t.TempDir()}
	for _, p := range additionalProviders() {
		model := p.Model
		if model == "" {
			model = "organization/model"
		}
		raw, err := m.hermesConfig(p, model, "", nil)
		var cfg struct {
			Model map[string]any `json:"model"`
		}
		if err != nil || json.Unmarshal(raw, &cfg) != nil || cfg.Model["provider"] != p.Hermes || cfg.Model["default"] != model || cfg.Model["base_url"] != p.BaseURL {
			t.Fatalf("wrong Hermes config for %s", p.ID)
		}
		env := m.childEnv(p, &managedSettingsFile{APIKey: testTypedKey})
		keys := 0
		paired := false
		for _, e := range env {
			if strings.Contains(e, testTypedKey) {
				keys++
				if e != p.KeyEnv+"="+testTypedKey {
					t.Errorf("unexpected key destination for %s", p.ID)
				}
			}
			if strings.HasPrefix(e, "OPENAI_BASE_URL=") {
				if p.ID != "custom" || e != "OPENAI_BASE_URL="+p.BaseURL {
					t.Errorf("base URL override for %s", p.ID)
				}
				paired = true
			}
		}
		if keys != 1 || (p.ID == "custom" && !paired) {
			t.Errorf("missing credentials for %s", p.ID)
		}
	}
}

func TestCatalogMetadataRequests(t *testing.T) {
	t.Setenv("AZARIS_CUSTOM_BASE_URL", "https://models.example.com/api/v1")
	for _, tc := range []struct{ id, model, host, path, body string }{
		{"anthropic", "claude-sonnet-5-5", "api.anthropic.com", "/v1/models/claude-sonnet-5-5", `{"id":"claude-sonnet-5-5"}`},
		{"xai", "grok-4.7", "api.grok.com", "/v1/models/grok-4.7", `{"id":"grok-4.7"}`},
		{"custom", "organization/model", "models.example.com", "/api/v1/models", `{"data":[{"id":"other"},{"id":"organization/model"}]}`},
	} {
		t.Run(tc.id, func(t *testing.T) {
			f := withFakeProvider(t, func(r *http.Request) (*http.Response, error) {
				if r.Method != "GET" || r.URL.Scheme != "https" || r.URL.Host != tc.host || r.URL.EscapedPath() != tc.path || r.URL.RawQuery != "" || r.URL.User != nil || r.Body != nil {
					t.Fatal("unexpected request")
				}
				if tc.id == "anthropic" {
					if r.Header.Get("Authorization") != "" || r.Header.Get("x-api-key") != testTypedKey || r.Header.Get("anthropic-version") != "2023-06-01" {
						t.Error("wrong Anthropic auth")
					}
				} else if r.Header.Get("Authorization") != "Bearer "+testTypedKey || r.Header.Get("x-api-key") != "" {
					t.Error("wrong bearer auth")
				}
				return jsonResp(200, tc.body), nil
			})
			req := `{"provider":"` + tc.id + `","model":"` + tc.model + `","apiKey":"` + testTypedKey + `"}`
			code, out, raw := checkReq(t, &managedRuntime{}, req, nil)
			if code != 200 || len(f.reqs) != 1 || out["ok"] != true || out["modelListed"] != true || out["kind"] != "metadata" || strings.Contains(raw, testTypedKey) {
				t.Fatalf("unexpected response %d %s", code, raw)
			}
			if tc.id == "custom" && out["keyValid"] != nil {
				t.Fatal("a public listing cannot prove the key is valid")
			}
		})
	}
}

func TestCatalogErrorsAndRedaction(t *testing.T) {
	t.Setenv("AZARIS_CUSTOM_BASE_URL", "https://models.example.com/api/v1")
	var logs bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(prev) })
	for _, tc := range []struct {
		id           string
		code         int
		body, status string
	}{
		{"anthropic", 401, `{"error":"private-provider-message"}`, "invalid_key"},
		{"xai", 404, `{"error":"private-provider-message"}`, "model_not_found"},
		{"custom", 200, `{"data":[{"id":"private-provider-message"}]}`, "model_not_found"},
		{"custom", 200, `{"error":"private-provider-message"}`, "error"},
		{"custom", 404, `{}`, "error"},
		{"custom", 302, `{}`, "error"},
	} {
		f := withFakeProvider(t, func(*http.Request) (*http.Response, error) {
			res := jsonResp(tc.code, tc.body)
			res.Header.Set("Location", "https://other.example.org/")
			return res, nil
		})
		code, out, raw := checkReq(t, &managedRuntime{}, `{"provider":"`+tc.id+`","model":"test","apiKey":"`+testTypedKey+`"}`, nil)
		if code != 200 || len(f.reqs) != 1 || out["ok"] != false || out["status"] != tc.status {
			t.Fatalf("%s: unexpected %d %s", tc.id, code, raw)
		}
		for _, private := range []string{testTypedKey, "private-provider-message", "models.example.com", "other.example.org"} {
			if strings.Contains(raw, private) || strings.Contains(logs.String(), private) {
				t.Errorf("%s: returned sensitive metadata", tc.id)
			}
		}
	}
}

func TestCheckCustomNoEndpointOverride(t *testing.T) {
	withFakeProvider(t, func(*http.Request) (*http.Response, error) { t.Fatal("unexpected network call"); return nil, nil })
	t.Setenv("AZARIS_CUSTOM_BASE_URL", "https://models.example.com/api/v1")
	for _, body := range []string{
		`{"provider":"custom","apiKey":"` + testTypedKey + `"}`,
		`{"provider":"custom","model":"demo","baseUrl":"https://other.example.org","apiKey":"` + testTypedKey + `"}`,
		`{"provider":"custom","model":"demo","apiKey":""}`,
		`{"provider":"chatgpt","model":"demo","apiKey":"` + testTypedKey + `"}`,
	} {
		if code, _, _ := checkReq(t, savedRuntime("openai"), body, nil); code != 400 {
			t.Errorf("status = %d", code)
		}
	}
}

func TestCheckSavedCustomOnlyForOriginalBase(t *testing.T) {
	const base = "https://models.example.com/api/v1"
	m := savedRuntime("openai")
	m.settings.Connections = map[string]savedCredential{
		"custom": {BaseURL: base, Model: "demo", APIKey: testTypedKey},
	}
	req := `{"provider":"custom","model":"demo"}`
	t.Setenv("AZARIS_CUSTOM_BASE_URL", base)
	f := withFakeProvider(t, func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer "+testTypedKey || r.URL.String() != base+"/models" {
			t.Fatal("wrong credential or destination")
		}
		return jsonResp(200, `{"data":[{"id":"demo"}]}`), nil
	})
	if code, out, _ := checkReq(t, m, req, nil); code != 200 || out["ok"] != true || out["keySource"] != "saved" {
		t.Fatal("unable to check an inactive saved connection")
	}
	for _, changed := range []string{"https://models.example.com/other/v1", "https://other.example.com/api/v1", ""} {
		t.Setenv("AZARIS_CUSTOM_BASE_URL", changed)
		if code, _, _ := checkReq(t, m, req, nil); code != 400 {
			t.Errorf("expected refusal after endpoint change, got %d", code)
		}
	}
	if len(f.reqs) != 1 {
		t.Fatal("contacted a changed endpoint")
	}
}
