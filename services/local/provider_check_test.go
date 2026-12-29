package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

const testSavedKey = "demo-saved-0000"
const testTypedKey = "demo-typed-1111"

type fakeProviderRT struct {
	mu    sync.Mutex
	reqs  []*http.Request
	reply func(r *http.Request) (*http.Response, error)
}

func (f *fakeProviderRT) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	f.reqs = append(f.reqs, r)
	f.mu.Unlock()
	return f.reply(r)
}

func jsonResp(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(strings.NewReader(body))}
}

func withFakeProvider(t *testing.T, reply func(r *http.Request) (*http.Response, error)) *fakeProviderRT {
	t.Helper()
	f := &fakeProviderRT{reply: reply}
	old := providerCheckTransport
	providerCheckTransport = f
	t.Cleanup(func() { providerCheckTransport = old })
	return f
}

func checkReq(t *testing.T, m *managedRuntime, body string, hdr map[string]string) (int, map[string]any, string) {
	t.Helper()
	r := httptest.NewRequest(http.MethodPost, "/api/setup/check", strings.NewReader(body))
	r.Header.Set("Origin", "http://127.0.0.1:3210")
	r.Header.Set("Content-Type", "application/json")
	for k, v := range hdr {
		if v == "" {
			r.Header.Del(k)
		} else {
			r.Header.Set(k, v)
		}
	}
	w := httptest.NewRecorder()
	m.checkProvider(w, r)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out, w.Body.String()
}

func savedRuntime(provider string) *managedRuntime {
	return &managedRuntime{settings: &managedSettingsFile{Provider: provider, Model: "m", APIKey: testSavedKey, GatewayKey: "demo-gw-2222"}}
}

func TestCheckProviderRejectsBadRequests(t *testing.T) {
	f := withFakeProvider(t, func(*http.Request) (*http.Response, error) {
		t.Fatal("no upstream call expected")
		return nil, nil
	})
	m := &managedRuntime{}
	cases := []struct {
		name string
		body string
		hdr  map[string]string
		code int
	}{
		{"no origin", `{"provider":"openai","apiKey":"` + testTypedKey + `"}`, map[string]string{"Origin": ""}, 403},
		{"not json", `{"provider":"openai"}`, map[string]string{"Content-Type": "text/plain"}, 415},
		{"unknown field", `{"provider":"openai","baseURL":"https://evil.example"}`, nil, 400},
		{"two objects", `{"provider":"openai"}{}`, nil, 400},
		{"no provider", `{}`, nil, 400},
		{"unknown provider", `{"provider":"evil"}`, nil, 400},
		{"bad model", `{"provider":"openai","model":"a b","apiKey":"` + testTypedKey + `"}`, nil, 400},
		{"traversal model", `{"provider":"openai","model":"../../x","apiKey":"` + testTypedKey + `"}`, nil, 400},
		{"no key and none saved", `{"provider":"openai","model":"gpt-5-mini"}`, nil, 400},
		{"short key", `{"provider":"openai","apiKey":"short"}`, nil, 400},
	}
	for _, c := range cases {
		code, _, _ := checkReq(t, m, c.body, c.hdr)
		if code != c.code {
			t.Errorf("%s: code %d, want %d", c.name, code, c.code)
		}
	}
	// A saved key never goes to another provider.
	code, _, _ := checkReq(t, savedRuntime("openrouter"), `{"provider":"openai","model":"gpt-5-mini"}`, nil)
	if code != 400 {
		t.Errorf("cross-provider saved key: code %d", code)
	}
	if len(f.reqs) != 0 {
		t.Fatalf("upstream called %d times", len(f.reqs))
	}

	r := httptest.NewRequest(http.MethodGet, "/api/setup/check", nil)
	w := httptest.NewRecorder()
	m.checkProvider(w, r)
	if w.Code != 405 {
		t.Errorf("GET: code %d", w.Code)
	}
}

func TestCheckOpenAIOK(t *testing.T) {
	f := withFakeProvider(t, func(r *http.Request) (*http.Response, error) {
		return jsonResp(200, `{"id":"gpt-5-mini","object":"model"}`), nil
	})
	code, out, raw := checkReq(t, &managedRuntime{}, `{"provider":"openai","model":"gpt-5-mini","apiKey":"`+testTypedKey+`"}`, nil)
	if code != 200 || out["ok"] != true || out["status"] != "ok" || out["kind"] != "metadata" || out["keySource"] != "entered" {
		t.Fatalf("got %d %s", code, raw)
	}
	if strings.Contains(raw, testTypedKey) {
		t.Fatal("key echoed")
	}
	if len(f.reqs) != 1 {
		t.Fatalf("%d requests", len(f.reqs))
	}
	r := f.reqs[0]
	if r.Method != http.MethodGet || r.URL.Scheme != "https" || r.URL.Host != "api.openai.com" || r.URL.EscapedPath() != "/v1/models/gpt-5-mini" {
		t.Fatalf("request %s %s", r.Method, r.URL)
	}
	if r.Header.Get("Authorization") != "Bearer "+testTypedKey {
		t.Fatal("missing auth")
	}
}

func TestCheckOpenAIStatuses(t *testing.T) {
	cases := []struct {
		code   int
		status string
	}{
		{401, "invalid_key"}, {403, "invalid_key"}, {404, "model_not_found"}, {429, "rate_limited"},
		{402, "no_credits"}, {503, "unreachable"}, {418, "error"},
	}
	for _, c := range cases {
		withFakeProvider(t, func(*http.Request) (*http.Response, error) {
			return jsonResp(c.code, `{"error":{"message":"echo demo-typed-1111"}}`), nil
		})
		_, out, raw := checkReq(t, &managedRuntime{}, `{"provider":"openai","model":"gpt-x","apiKey":"`+testTypedKey+`"}`, nil)
		if out["status"] != c.status || out["ok"] != false {
			t.Errorf("%d: %s", c.code, raw)
		}
		if strings.Contains(raw, testTypedKey) {
			t.Errorf("%d: upstream body leaked", c.code)
		}
	}
}

func TestCheckRefusesRedirectsAndTransportErrors(t *testing.T) {
	f := withFakeProvider(t, func(r *http.Request) (*http.Response, error) {
		resp := jsonResp(302, "")
		resp.Header.Set("Location", "https://evil.example/steal")
		return resp, nil
	})
	_, out, raw := checkReq(t, &managedRuntime{}, `{"provider":"openai","apiKey":"`+testTypedKey+`"}`, nil)
	if out["status"] != "error" || len(f.reqs) != 1 {
		t.Fatalf("redirect: %s (%d reqs)", raw, len(f.reqs))
	}

	withFakeProvider(t, func(*http.Request) (*http.Response, error) {
		return nil, errors.New("dial tcp: connection refused")
	})
	_, out, raw = checkReq(t, &managedRuntime{}, `{"provider":"openai","apiKey":"`+testTypedKey+`"}`, nil)
	if out["status"] != "unreachable" || strings.Contains(raw, "dial tcp") {
		t.Fatalf("transport: %s", raw)
	}
}

func TestCheckUsesSavedKeyForSameProvider(t *testing.T) {
	f := withFakeProvider(t, func(r *http.Request) (*http.Response, error) {
		return jsonResp(200, `{"id":"gpt-5-mini"}`), nil
	})
	var logs bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(prev) })
	_, out, raw := checkReq(t, savedRuntime("openai"), `{"provider":"openai","model":"gpt-5-mini","apiKey":"  "}`, nil)
	if out["ok"] != true || out["keySource"] != "saved" {
		t.Fatalf("got %s", raw)
	}
	if f.reqs[0].Header.Get("Authorization") != "Bearer "+testSavedKey {
		t.Fatal("saved key not used")
	}
	if strings.Contains(raw, testSavedKey) || strings.Contains(logs.String(), testSavedKey) {
		t.Fatal("saved key leaked")
	}
}

func TestCheckOpenRouter(t *testing.T) {
	type tc struct {
		name     string
		key      func() *http.Response
		ep       func() *http.Response
		status   string
		requests int
	}
	cases := []tc{
		{"ok", func() *http.Response { return jsonResp(200, `{"data":{"limit_remaining":null}}`) },
			func() *http.Response { return jsonResp(200, `{"data":{"endpoints":[{"name":"x"}]}}`) }, "ok", 2},
		{"bad key", func() *http.Response { return jsonResp(401, `{}`) }, nil, "invalid_key", 1},
		{"no credit", func() *http.Response { return jsonResp(200, `{"data":{"limit_remaining":0}}`) }, nil, "no_credits", 1},
		{"unknown model", func() *http.Response { return jsonResp(200, `{"data":{}}`) },
			func() *http.Response { return jsonResp(404, `{}`) }, "model_not_found", 2},
		{"no endpoints", func() *http.Response { return jsonResp(200, `{"data":{}}`) },
			func() *http.Response { return jsonResp(200, `{"data":{"endpoints":[]}}`) }, "model_not_found", 2},
		{"garbage key info", func() *http.Response { return jsonResp(200, `nope`) }, nil, "error", 1},
	}
	for _, c := range cases {
		f := withFakeProvider(t, func(r *http.Request) (*http.Response, error) {
			if r.URL.Host != "openrouter.ai" || r.URL.Scheme != "https" || r.Method != http.MethodGet {
				t.Errorf("%s: unexpected %s %s", c.name, r.Method, r.URL)
			}
			switch r.URL.EscapedPath() {
			case "/api/v1/key":
				return c.key(), nil
			case "/api/v1/models/anthropic/claude-sonnet-4.5/endpoints":
				return c.ep(), nil
			}
			t.Errorf("%s: unexpected path %s", c.name, r.URL.EscapedPath())
			return jsonResp(500, ""), nil
		})
		_, out, raw := checkReq(t, &managedRuntime{}, `{"provider":"openrouter","model":"anthropic/claude-sonnet-4.5","apiKey":"`+testTypedKey+`"}`, nil)
		if out["status"] != c.status {
			t.Errorf("%s: %s", c.name, raw)
		}
		if len(f.reqs) != c.requests {
			t.Errorf("%s: %d requests", c.name, len(f.reqs))
		}
	}
}

func TestCheckEscapesModelSegments(t *testing.T) {
	f := withFakeProvider(t, func(r *http.Request) (*http.Response, error) {
		return jsonResp(200, `{}`), nil
	})
	checkReq(t, &managedRuntime{}, `{"provider":"openai","model":"ft:gpt-4o:org:x","apiKey":"`+testTypedKey+`"}`, nil)
	if got := f.reqs[0].URL; got.Host != "api.openai.com" || !strings.HasPrefix(got.Path, "/v1/models/ft:gpt-4o") {
		t.Fatalf("url %s", got)
	}
}

func TestProviderCheckTransportIgnoresProxy(t *testing.T) {
	tr, ok := providerCheckTransport.(*http.Transport)
	if !ok || tr.Proxy != nil {
		t.Fatal("check transport must not use a proxy")
	}
}
