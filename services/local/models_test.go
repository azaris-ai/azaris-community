package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func rowIDs(rows []modelRow, provider string) string {
	var ids []string
	for _, r := range rows {
		if r.Provider == provider {
			ids = append(ids, r.ID)
		}
	}
	return strings.Join(ids, ",")
}

func TestModelNames(t *testing.T) {
	for id, want := range map[string]string{
		"claude-haiku-5-5": "Claude Haiku 5.5", "claude-opus-4-20250514": "Claude Opus 4", "gpt-6.1-terra": "GPT-6.1 Terra",
		"gemini-4-hydrogen": "Gemini 4 Hydrogen", "grok-4.6": "Grok 4.6", "glm-5.3": "GLM 5.3",
	} {
		if got := modelName(id); got != want {
			t.Errorf("%s = %q, want %q", id, got, want)
		}
	}
}

func TestModelListCoversSavedConnections(t *testing.T) {
	created := time.Now().Add(-time.Hour).Unix()
	f := withFakeProvider(t, func(r *http.Request) (*http.Response, error) {
		switch r.URL.Host + r.URL.Path {
		case "api.openai.com/v1/models":
			return jsonResp(200, `{"data":[{"id":"gpt-6.2-sol"},{"id":"gpt-6.4-nova"},{"id":"gpt-6.4-nova-2026-12-01"},{"id":"gpt-4o"},{"id":"gpt-realtime"},{"id":"gpt-5-image"},{"id":"text-embedding-3-small"},{"id":"gpt-6..x"}]}`), nil
		case "openrouter.ai/api/v1/models":
			model := `{"id":%q,"name":%q,"created":%d,"context_length":200000,"architecture":{"input_modalities":["text","image"],"output_modalities":["text"]},"pricing":{"prompt":"0.000002","completion":"0.00001"},"supported_parameters":[%s]}`
			return jsonResp(200, `{"data":[`+strings.Join([]string{
				fmt.Sprintf(model, "openai/gpt-6.2-sol", "OpenAI: GPT-6.2 Sol", created, `"tools","reasoning"`),
				fmt.Sprintf(model, "qwen/qwen4-max", "Qwen: Qwen 4 Max", created, `"tools"`),
				fmt.Sprintf(model, "qwen/qwen4-max:free", "Free", created, `"tools"`),
				fmt.Sprintf(model, "qwen/qwen4-9b", "Small", created, `"tools"`),
				fmt.Sprintf(model, "qwen/qwen4-no-tools", "No tools", created, ``),
				fmt.Sprintf(model, "someone/else", "Unknown vendor", created, `"tools"`),
			}, ",")+`]}`), nil
		case "api.anthropic.com/v1/models":
			return jsonResp(401, `{}`), nil
		}
		t.Errorf("unexpected request to %s", r.URL)
		return jsonResp(404, `{}`), nil
	})
	m := &managedRuntime{settings: &managedSettingsFile{Provider: "openai", Model: "my-tuned-model", APIKey: testSavedKey, Effort: "high",
		Connections: map[string]savedCredential{
			"openrouter": {Model: "openai/gpt-6.2-sol", APIKey: testSavedKey}, "anthropic": {Model: "claude-opus-5-6", APIKey: testSavedKey}}}}
	w := httptest.NewRecorder()
	m.serveModels(w, httptest.NewRequest("GET", "/api/models", nil))
	if w.Code != 200 || strings.Contains(w.Body.String(), testSavedKey) {
		t.Fatal("wrong status or a key in the response")
	}
	var got modelList
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Provider != "openai" || got.Model != "my-tuned-model" || got.Effort != "high" {
		t.Errorf("current = %+v", got)
	}
	if ids := rowIDs(got.Models, "openai"); ids != "gpt-6.2-sol,gpt-6.4-nova,my-tuned-model" {
		t.Errorf("OpenAI = %s", ids)
	}
	// The active connection has GPT-6.2 Sol. OpenRouter also offers it as a switch.
	if ids := rowIDs(got.Models, "openrouter"); ids != "openai/gpt-6.2-sol,qwen/qwen4-max" {
		t.Errorf("OpenRouter = %s", ids)
	}
	if ids := rowIDs(got.Models, "anthropic"); !strings.HasPrefix(ids, "claude-opus-5-6,") {
		t.Errorf("a refused list must fall back to the catalog, got %s", ids)
	}
	for _, r := range got.Models {
		if r.ID == "qwen/qwen4-max" && (r.Name != "Qwen 4 Max" || r.Cost != "$$" || r.Input != 2 || r.ContextK != 200 || !r.Vision || r.Reasoning || !r.New) {
			t.Errorf("live details = %+v", r)
		}
		if r.ID == "gpt-6.2-sol" && (r.Name != "GPT-6.2 Sol" || !r.Recommended || !r.MaxEffort || r.Source != "OpenAI key") {
			t.Errorf("catalog details = %+v", r)
		}
	}
	before := len(f.reqs)
	m.listModels(t.Context())
	if len(f.reqs) != before {
		t.Error("lists were not cached")
	}
	m.settings.APIKey = testTypedKey
	m.listModels(t.Context())
	if len(f.reqs) != before+1 {
		t.Error("a new key must read its own list")
	}
	w = httptest.NewRecorder()
	if m.serveModels(w, httptest.NewRequest("POST", "/api/models", nil)); w.Code != 405 {
		t.Error("POST accepted")
	}
}

func TestOtherConnectionsListAModelOnce(t *testing.T) {
	row := func(provider, id string) modelRow { return describeModel(provider, id) }
	rows := arrange([][]modelRow{
		{row("openrouter", "openai/gpt-6.2-sol"), row("openrouter", "anthropic/claude-opus-5.6")},
		{row("openai", "gpt-6.2-sol")},
		{row("chatgpt", "gpt-6.2-sol")},
		{row("anthropic", "claude-opus-5-6")},
	}, "anthropic", "claude-opus-5-6")
	if rowIDs(rows, "chatgpt") != "gpt-6.2-sol" || rowIDs(rows, "openai") != "" || rowIDs(rows, "anthropic") != "claude-opus-5-6" ||
		rowIDs(rows, "openrouter") != "anthropic/claude-opus-5.6" {
		t.Errorf("rows = %+v", rows)
	}
	if rows[0].Vendor != "openai" || rows[0].Input != 0 {
		t.Error("a plan has no price per token, and OpenAI comes first")
	}
}

func TestPlanModels(t *testing.T) {
	claude, _ := planProvider("claude-plan")
	chatgpt, _ := planProvider("chatgpt")
	if rows := planRows(claude, []string{"claude-opus-5-5", "claude-opus-5-5", "gpt-6-sol", "claude-haiku-4-5-20251001"}); rowIDs(rows, "claude-plan") != "claude-opus-5-5,claude-haiku-4-5-20251001" {
		t.Errorf("Claude plan = %+v", rows)
	}
	if rows := planRows(chatgpt, nil); rowIDs(rows, "chatgpt") != chatgpt.Model {
		t.Errorf("unread plan list = %+v", rows)
	}
	if !planModel(chatgpt, "gpt-6.2-sol") || planModel(chatgpt, "claude-opus-5-5") || planModel(chatgpt, "gpt-6..2") || !planModel(claude, "claude-opus-5-5") {
		t.Error("a plan takes only its own vendor's models")
	}

	m := newTestManaged(t, t.TempDir(), nil)
	signedIn(t, m.plans)
	connectionChange(t, m, `{"provider":"chatgpt","model":"claude-opus-5-5"}`, 400)
	connectionChange(t, m, `{"action":"fast","provider":"chatgpt","fast":true}`, 409)
	connectionChange(t, m, `{"provider":"chatgpt","model":"gpt-6.2-sol"}`, 200)
	_, proc := m.current()
	for _, body := range []string{
		`{"action":"fast","provider":"openai","fast":true}`, `{"action":"fast","provider":"chatgpt"}`,
		`{"provider":"chatgpt","model":"gpt-6.2-sol","fast":true}`,
	} {
		connectionChange(t, m, body, 400)
	}
	if st := connectionChange(t, m, `{"action":"fast","provider":"chatgpt","fast":true}`, 200); st["fast"] != true {
		t.Errorf("fast mode = %v", st)
	}
	if _, same := m.current(); same != proc {
		t.Error("Fast mode restarted the agent")
	}
	waitConnected(t, m)
	got := m.listModels(t.Context())
	if got.Model != "gpt-6.2-sol" || rowIDs(got.Models, "chatgpt") != "gpt-6.2-sol,gpt-6-sol" || got.Models[0].ContextK != 500 {
		t.Errorf("gateway list = %+v", got)
	}
	m.Shutdown()
	if again := newTestManaged(t, m.dir, nil); again.status(t.Context()).Model != "gpt-6.2-sol" {
		t.Error("the plan's model was lost on restart")
	}
}

func TestAgentEffort(t *testing.T) {
	dir := t.TempDir()
	m := newTestManaged(t, dir, nil)
	connectionChange(t, m, `{"action":"effort","provider":"openai","effort":"high"}`, 409)
	connectionChange(t, m, `{"provider":"openai","model":"gpt-5","apiKey":"fixture-key-first"}`, 200)
	if _, set := readConfig(t, m)["agent"].(map[string]any)["reasoning_effort"]; set {
		t.Fatal("effort must be left to Hermes until chosen")
	}
	for _, body := range []string{
		`{"action":"effort","provider":"openai"}`, `{"action":"effort","provider":"openai","effort":"none"}`,
		`{"action":"effort","provider":"openai","effort":"high","model":"x"}`, `{"provider":"openai","model":"gpt-5","effort":"high"}`,
	} {
		connectionChange(t, m, body, 400)
	}
	st := connectionChange(t, m, `{"action":"effort","provider":"openai","effort":"high"}`, 200)
	if st["effort"] != "high" || st["model"] != "gpt-5" || readConfig(t, m)["agent"].(map[string]any)["reasoning_effort"] != "high" {
		t.Fatalf("effort not applied: %v", st)
	}
	_, proc := m.current()
	connectionChange(t, m, `{"action":"effort","provider":"openai","effort":"high"}`, 200)
	if _, same := m.current(); same != proc {
		t.Error("an unchanged effort restarted the agent")
	}
	connectionChange(t, m, `{"provider":"openai","model":"gpt-5.5"}`, 200)
	m.Shutdown()
	if next := newTestManaged(t, dir, nil); next.status(t.Context()).Effort != "high" {
		t.Error("effort lost after a model change and restart")
	}
}

func TestChatChoiceReachesHermes(t *testing.T) {
	var sent []map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/runs":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			sent = append(sent, body)
			fmt.Fprintln(w, `{"run_id":"r1"}`)
		case "/v1/runs/r1/events":
			fmt.Fprint(w, "data: "+`{"event":"run.completed","output":"hi"}`+"\n\n")
		}
	}))
	defer upstream.Close()
	base, _ := url.Parse(upstream.URL)
	backend := newHermesBackend(config{HermesBase: base, HermesKey: "fixture", HermesModel: defaultModel})
	proc := &managedProc{done: make(chan struct{})}
	started := &managedSettingsFile{Provider: "openai", Model: "gpt-5"}
	m := &managedRuntime{backend: backend, proc: proc, settings: started, live: started}
	run := func(c turnChoice) map[string]any {
		t.Helper()
		ctx := context.WithValue(t.Context(), activityKey{}, &activityStream{})
		if ev := m.Reply(context.WithValue(ctx, turnChoiceKey{}, c), sid1, "hello", func(string) error { return nil }); ev.Type != "done" {
			t.Fatalf("reply = %+v", ev)
		}
		return sent[len(sent)-1]
	}
	if body := run(turnChoice{}); body["model"] != defaultModel || body["model_options"] != nil {
		t.Errorf("default run = %v", body)
	}
	body := run(turnChoice{Provider: "openai", Model: "gpt-6.2-sol", Effort: "max"})
	if options, _ := body["model_options"].(map[string]any); body["model"] != "gpt-6.2-sol" || options["reasoning_effort"] != "max" {
		t.Errorf("chat run = %v", body)
	}
	if body := run(turnChoice{Provider: "openrouter", Model: "openai/gpt-5", Effort: "low"}); body["model"] != defaultModel || body["model_options"] == nil {
		t.Errorf("a model from another connection must be dropped: %v", body)
	}
	// A new default waits for the agent to be idle, but new replies use it.
	m.settings = &managedSettingsFile{Provider: "openai", Model: "gpt-6.2-sol", Effort: "high"}
	body = run(turnChoice{})
	if options, _ := body["model_options"].(map[string]any); body["model"] != "gpt-6.2-sol" || options["reasoning_effort"] != "high" {
		t.Errorf("run with a pending default = %v", body)
	}
	m.settings = &managedSettingsFile{Provider: "openrouter", Model: "x-ai/grok-5"}
	if body := run(turnChoice{}); body["model"] != defaultModel {
		t.Errorf("another provider's model reached the running one: %v", body)
	}
	m.memory = &localMemory{}
	if m.allowedChoice(turnChoice{Provider: "ollama", Model: "x", Effort: "high"}) != (turnChoice{}) {
		t.Error("the local model takes no choices")
	}
}

func TestChatRejectsBadChoices(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	defer s.agents.shutdown()
	send := func(extra map[string]string, want int) {
		t.Helper()
		body := map[string]string{"sessionId": sid1, "turnId": newUUID(), "message": "hello"}
		for k, v := range extra {
			body[k] = v
		}
		agentRequest(t, s, "", "chat", body, want, "replay")
	}
	send(map[string]string{"effort": "none"}, 400)
	send(map[string]string{"model": "gpt-5"}, 400)
	send(map[string]string{"modelProvider": "openai"}, 400)
	send(map[string]string{"model": "../x", "modelProvider": "openai"}, 400)
	send(map[string]string{"model": "gpt-5", "modelProvider": "openai", "effort": "xhigh"}, 200)
	agentRequest(t, s, "", "models", nil, 403, "replay")
}

// A spoken message the quick model can't answer is asked again the way the
// chat asks it.
func TestSpokenMessageFallsBack(t *testing.T) {
	var models []any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/runs":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			models = append(models, body["model"], r.Header.Get("Idempotency-Key"))
			fmt.Fprintf(w, `{"run_id":"r%d"}`, len(models)/2)
		case "/v1/runs/r1/events":
			fmt.Fprint(w, "data: "+`{"event":"run.failed","error":"The model does not exist or you do not have access to it."}`+"\n\n")
		case "/v1/runs/r2/events":
			fmt.Fprint(w, "data: "+`{"event":"run.completed","output":"hi"}`+"\n\n")
		default:
			fmt.Fprint(w, `{}`)
		}
	}))
	defer upstream.Close()
	base, _ := url.Parse(upstream.URL)
	saved := &managedSettingsFile{Provider: "openai", Model: "gpt-5", APIKey: "fixture-key-0000"}
	m := &managedRuntime{backend: newHermesBackend(config{HermesBase: base, HermesKey: "fixture", HermesModel: defaultModel}),
		proc: &managedProc{done: make(chan struct{})}, settings: saved, live: saved}
	s := newServer(config{Port: 3210}, m)
	text, err := s.chats.converseAs(t.Context(), "web", "k", "t", "hello", turnOptions{Voice: true, NoSuggestions: true})
	if err != nil || text != "hi" || len(models) != 4 || models[0] != "gpt-5.4-mini" || models[2] != defaultModel || models[1] == models[3] {
		t.Fatalf("%q, %v, %v", text, err, models)
	}
}
