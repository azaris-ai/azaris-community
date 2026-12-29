package main

// What stands between an agent and the ChatGPT plan. Hermes calls this with a
// key that works only here and only while its agent runs on the plan. The relay
// adds the owner's sign-in, leaves out what OpenAI doesn't take from a plan
// (https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations),
// and puts OpenAI's refusals in words the chat knows. Nothing is kept or logged.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	relayBody       = 64 << 20
	relayTools      = "azaris" // the namespace the agent's tools go in
	chatgptModelTTL = 10 * time.Minute
)

// What a request to a plan may have.
var relayFields = []string{"model", "input", "instructions", "tools", "tool_choice", "parallel_tool_calls", "reasoning", "include", "text", "prompt_cache_key", "context_management"}

// chatgptRelay listens where only this computer's own programs reach it.
type chatgptRelay struct {
	url    string
	server *http.Server
}

func (s *planSessions) startRelay() error {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	s.relay = &chatgptRelay{
		url: "http://" + listener.Addr().String() + "/v1",
		server: &http.Server{Handler: http.HandlerFunc(s.serveRelay), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 64 << 10,
			BaseContext: func(net.Listener) context.Context { return s.ctx }},
	}
	go func() { _ = s.relay.server.Serve(listener) }()
	return nil
}

func relayKey(gatewayKey string) string { return memorySecret(gatewayKey, "chatgpt") }

// relayCaller is the agent that owns the key, if it runs on the plan.
func (s *planSessions) relayCaller(r *http.Request) *managedRuntime {
	key, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	for _, m := range s.everyone() {
		now := m.settingsNow()
		if now.GatewayKey != "" && subtle.ConstantTimeCompare([]byte(key), []byte(relayKey(now.GatewayKey))) == 1 && (now.Provider == chatgptID || m.runsOn(chatgptID)) {
			return m
		}
	}
	return nil
}

func relayError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"type": code, "code": code, "message": message}})
}

func (s *planSessions) serveRelay(w http.ResponseWriter, r *http.Request) {
	m := s.relayCaller(r)
	if m == nil {
		relayError(w, 401, "invalid_api_key", "This agent doesn't run on the ChatGPT plan.")
		return
	}
	switch r.Method + " " + r.URL.Path {
	case "GET /v1/models":
		list := []map[string]any{}
		for _, model := range s.chatgpt.catalog(r.Context()) {
			list = append(list, map[string]any{"id": model.Slug, "object": "model", "context_length": model.Context, "efforts": model.efforts()})
		}
		writeJSON(w, 200, map[string]any{"object": "list", "data": list})
	case "POST /v1/responses":
		s.relayResponse(w, r, m)
	default:
		log.Printf("chatgpt: an agent asked for %.8s %.60q", r.Method, r.URL.Path)
		relayError(w, 404, "not_found", "Only /v1/models and /v1/responses are here.")
	}
}

func (s *planSessions) relayResponse(w http.ResponseWriter, r *http.Request, m *managedRuntime) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, relayBody))
	if err != nil {
		relayError(w, 413, "request_too_large", "This request is too large.")
		return
	}
	fast := m.settingsNow().Fast
	body, err := planRequestBody(raw, func(model string) bool { return fast && s.chatgpt.hasFast(r.Context(), model) })
	if err != nil {
		relayError(w, 400, "invalid_request_error", "This request can't be read.")
		return
	}
	resp, err := s.chatgpt.ask(r.Context(), "POST", "/responses", body)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		if errors.Is(err, errChatGPTEnded) {
			relayError(w, 401, "sign_in_expired", "Your ChatGPT sign-in has expired. Sign in again in Azaris.")
			return
		}
		log.Printf("chatgpt: no answer: %T", err)
		relayError(w, 503, "provider_unreachable", "Service unavailable: OpenAI can't be reached right now.")
		return
	}
	defer resp.Body.Close()
	for _, name := range []string{"X-Request-Id", "Retry-After", "Openai-Processing-Ms"} {
		if v := resp.Header.Get(name); v != "" {
			w.Header().Set(name, v)
		}
	}
	if resp.StatusCode != 200 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
		code, message := readRefusal(raw)
		relayError(w, resp.StatusCode, code, refusalWords(resp.StatusCode, code, message))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(200)
	relayStream(w, resp.Body)
}

// relayStream passes the events on as they come. A refusal in the middle is
// put in our words, like one at the start.
func relayStream(w http.ResponseWriter, body io.Reader) {
	flush := http.NewResponseController(w)
	in := bufio.NewReaderSize(body, 64<<10)
	for {
		line, err := in.ReadBytes('\n')
		if bytes.Contains(line, []byte(refusalMark)) {
			line = rewordEvent(line)
		}
		if _, werr := w.Write(line); werr != nil {
			return
		}
		if in.Buffered() == 0 || len(bytes.TrimSpace(line)) == 0 {
			_ = flush.Flush()
		}
		if err != nil {
			return
		}
	}
}

const refusalMark = `"subscription_sharing_`

func rewordEvent(line []byte) []byte {
	data, ok := bytes.CutPrefix(line, []byte("data: "))
	var event map[string]any
	if !ok || json.Unmarshal(data, &event) != nil {
		return line
	}
	reword := func(in any) {
		if e, _ := in.(map[string]any); e != nil {
			code, _ := e["code"].(string)
			message, _ := e["message"].(string)
			if strings.HasPrefix(code, refusalMark[1:]) {
				e["message"] = refusalWords(0, code, message)
			}
		}
	}
	reword(event)
	reword(event["error"])
	if response, _ := event["response"].(map[string]any); response != nil {
		reword(response["error"])
	}
	out, err := json.Marshal(event)
	if err != nil {
		return line
	}
	return append(append([]byte("data: "), out...), '\n')
}

// readRefusal takes {"error":{"code","message"}} and {"detail":"…"}.
func readRefusal(raw []byte) (code, message string) {
	var said struct {
		Error struct {
			Code, Type, Message, Param string
		}
		Detail json.RawMessage
	}
	_ = json.Unmarshal(raw, &said)
	code, message = said.Error.Code, said.Error.Message
	if code == "" {
		code = said.Error.Type
	}
	if message == "" {
		_ = json.Unmarshal(said.Detail, &message)
	}
	if code == "" {
		code = "error"
	}
	if said.Error.Param != "" {
		message += " (" + said.Error.Param + ")"
	}
	return code, message
}

// refusalWords are matched by chat_errors.go.
func refusalWords(status int, code, message string) string {
	switch code {
	case "subscription_sharing_usage_limit_exceeded":
		return "The usage limit of your ChatGPT plan has been reached."
	case "subscription_sharing_user_not_eligible":
		return "This ChatGPT plan can't be used here."
	case "subscription_sharing_invalid_user":
		return "Your ChatGPT sign-in has expired."
	case "chatpass_v2_scope_not_authorized", "chatpass_v2_invalid_authorization_context":
		return "Your ChatGPT sign-in has expired. Azaris isn't allowed to use the plan any more."
	case "subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable":
		return "Service unavailable: OpenAI can't check your ChatGPT plan right now."
	}
	if status == 401 {
		return "Your ChatGPT sign-in has expired. " + message
	}
	if message == "" {
		return "OpenAI turned the request down."
	}
	return message
}

// ask sends a request with the owner's sign-in. One that OpenAI doesn't take
// any more is renewed once.
func (c *chatgptLogin) ask(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
	refused := ""
	for {
		token, err := c.token(ctx, refused)
		if err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, method, c.api+path, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("User-Agent", "Azaris")
		if method == "POST" {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Accept", "text/event-stream")
		}
		resp, err := c.client.Do(req)
		if err != nil || resp.StatusCode != 401 || refused != "" {
			return resp, err
		}
		resp.Body.Close()
		refused = token
	}
}

// planRequestBody makes Hermes' request one that a plan takes.
func planRequestBody(raw []byte, fast func(model string) bool) ([]byte, error) {
	var in map[string]json.RawMessage
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, err
	}
	out := map[string]any{"store": false, "stream": true}
	for _, name := range relayFields {
		if v, ok := in[name]; ok && !bytes.Equal(v, []byte("null")) {
			out[name] = v
		}
	}
	var model string
	_ = json.Unmarshal(in["model"], &model)

	tools, names, err := planTools(in["tools"])
	if err != nil {
		return nil, err
	}
	delete(out, "tools")
	if len(tools) > 0 {
		out["tools"] = tools
		if fast(model) {
			// Only a turn has tools. Titles and summaries aren't waited for.
			out["service_tier"] = "priority"
		}
	} else {
		delete(out, "tool_choice")
		delete(out, "parallel_tool_calls")
	}
	var choice string
	if v, ok := out["tool_choice"].(json.RawMessage); ok && json.Unmarshal(v, &choice) != nil {
		out["tool_choice"] = "required" // it named one tool
	}
	if out["input"], err = planInput(in["input"], names); err != nil {
		return nil, err
	}
	if v, ok := in["reasoning"]; ok {
		reasoning := map[string]any{}
		_ = json.Unmarshal(v, &reasoning)
		if reasoning["effort"] == "none" {
			reasoning["effort"] = "low" // most of these models always think, and refuse it
		}
		if reasoning["effort"] != nil && reasoning["context"] == nil {
			reasoning["context"] = "all_turns" // or the thinking of earlier turns is dropped
		}
		out["reasoning"] = reasoning
	}
	return json.Marshal(out)
}

// planTools puts the agent's own tools in a namespace, as a plan wants them.
// The answers name a tool without it, so Hermes sees no difference.
func planTools(raw json.RawMessage) (tools []any, names map[string]bool, err error) {
	var list []json.RawMessage
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &list); err != nil {
			return nil, nil, err
		}
	}
	own, names := []json.RawMessage{}, map[string]bool{}
	for _, tool := range list {
		var t struct{ Type, Name string }
		if err := json.Unmarshal(tool, &t); err != nil {
			return nil, nil, err
		}
		switch t.Type {
		case "function", "custom":
			own, names[t.Name] = append(own, tool), true
		case "web_search", "namespace":
			tools = append(tools, tool)
		}
	}
	if len(own) > 0 {
		tools = append([]any{map[string]any{"type": "namespace", "name": relayTools, "description": "The assistant's own tools.", "tools": own}}, tools...)
	}
	return tools, names, nil
}

func planInput(raw json.RawMessage, names map[string]bool) ([]any, error) {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return []any{map[string]any{"role": "user", "content": text}}, nil
	}
	var list []json.RawMessage
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	out := make([]any, 0, len(list))
	for _, item := range list {
		var t struct{ Type, Role, Name, Namespace string }
		if err := json.Unmarshal(item, &t); err != nil {
			return nil, err
		}
		call := (t.Type == "function_call" || t.Type == "custom_tool_call") && t.Namespace == "" && names[t.Name]
		if !call && t.Role != "system" {
			out = append(out, item)
			continue
		}
		fields := map[string]json.RawMessage{}
		if err := json.Unmarshal(item, &fields); err != nil {
			return nil, err
		}
		if call {
			fields["namespace"], _ = json.Marshal(relayTools)
		} else {
			fields["role"] = json.RawMessage(`"developer"`)
		}
		out = append(out, fields)
	}
	return out, nil
}

// --- the plan's models ---

type chatgptModel struct {
	Slug       string `json:"slug"`
	Name       string `json:"display_name"`
	Visibility string `json:"visibility"`
	Context    int    `json:"context_window"`
	Levels     []struct {
		Effort string `json:"effort"`
	} `json:"supported_reasoning_levels"`
	Tiers []chatgptTier `json:"service_tiers"`
}

type chatgptTier struct {
	ID string `json:"id"`
}

// efforts are the ones Azaris offers. "ultra" and "persistent" start agents
// and jobs of OpenAI's own.
func (m chatgptModel) efforts() []string {
	found := []string{}
	for _, level := range m.Levels {
		if efforts[level.Effort] && level.Effort != "" && !slices.Contains(found, level.Effort) {
			found = append(found, level.Effort)
		}
	}
	return found
}

type chatgptModels struct {
	mu   sync.Mutex // held while OpenAI is asked, so everyone shares one question
	last []chatgptModel
	next time.Time
}

func (l *chatgptModels) forget() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.last, l.next = nil, time.Time{}
}

// catalog lists what this account's plan runs. An older list stands in when
// OpenAI doesn't answer.
func (c *chatgptLogin) catalog(ctx context.Context) []chatgptModel {
	l := &c.models
	l.mu.Lock()
	defer l.mu.Unlock()
	if time.Now().Before(l.next) || !c.Connected() {
		return l.last
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	l.next = time.Now().Add(modelListRetry)
	resp, err := c.ask(ctx, "GET", "/models", nil)
	if err != nil {
		return l.last
	}
	defer resp.Body.Close()
	var got struct {
		Models []chatgptModel `json:"models"`
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, modelListMaxBody)).Decode(&got) != nil {
		return l.last
	}
	listed := []chatgptModel{}
	for _, m := range got.Models {
		if m.Visibility == "list" && validCredentialModel(m.Slug) {
			listed = append(listed, m)
		}
	}
	if len(listed) > 0 {
		l.last, l.next = listed, time.Now().Add(chatgptModelTTL)
	}
	return l.last
}

func (c *chatgptLogin) hasFast(ctx context.Context, model string) bool {
	for _, m := range c.catalog(ctx) {
		if m.Slug == model {
			return slices.Contains(m.Tiers, chatgptTier{"priority"})
		}
	}
	return false
}
