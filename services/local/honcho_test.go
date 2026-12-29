package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const localSession = "1e7bf4b0-0112-42c7-9814-ab2dc207976a"

type memoryTransport func(*http.Request) (int, string)

func (f memoryTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	code, body := f(r)
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestLocalProfileIsolatedAndPersistent(t *testing.T) {
	secret := strings.Repeat("a", 64)
	t.Setenv("AZARIS_LOCAL_HONCHO_SECRET", secret)
	dir := t.TempDir()
	first := newTestManaged(t, dir, nil)
	id := first.memory.id
	first.Shutdown()
	m := newTestManaged(t, dir, nil)
	if m.settings.GatewayKey != first.settings.GatewayKey {
		t.Fatal("a chat that the restart cut off can't be let go with another key")
	}
	if m.memory.id != id || newTestManaged(t, t.TempDir(), nil).memory.id == id {
		t.Fatal("memory identity did not follow profile")
	}
	data, err := os.ReadFile(filepath.Join(m.hermesHome, "config.yaml"))
	if err != nil || !strings.Contains(string(data), "http://ollama.internal:11434/v1") {
		t.Fatal("wrong model target")
	}
	claims, err := base64.RawURLEncoding.DecodeString(strings.Split(m.memory.token, ".")[1])
	var scope map[string]any
	if err != nil || json.Unmarshal(claims, &scope) != nil || scope["w"] != id || scope["ad"] != nil {
		t.Fatal("incorrect token scope")
	}
	env := strings.Join(m.childEnv(ollama, m.settings), "\n")
	for _, value := range []string{secret, m.memory.token, "OPENROUTER_API_KEY", "AZARIS_LOCAL_HONCHO_SECRET"} {
		if strings.Contains(env, value) || strings.Contains(string(data), value) {
			t.Fatal("private configuration reached agent")
		}
	}
	s := newServer(config{Port: 3210}, m)
	s.workspace.setup = m
	defer s.agents.shutdown()
	for _, route := range []string{"setup", "setup/check"} {
		agentRequest(t, s, "", route, map[string]string{"provider": "openai"}, 403, "external")
	}
	status := agentRequest(t, s, "", "setup", nil, 200, "external")
	if !strings.Contains(status, "ollama") || strings.Contains(status, "openai") || strings.Contains(status, secret) {
		t.Fatal("unexpected setup options")
	}
}

func TestLocalRecallAndCapture(t *testing.T) {
	h := newLocalMemory(localMemoryURL, "testing", strings.Repeat("b", 64))
	const msg = "Suggest a breakfast menu."
	saved := 0
	h.client.Transport = memoryTransport(func(r *http.Request) (int, string) {
		if r.URL.Host != "honcho:8000" || r.Header.Get("Authorization") != "Bearer "+h.token {
			t.Fatal("unexpected destination or scope")
		}
		raw, _ := io.ReadAll(r.Body)
		switch r.URL.Path {
		case "/v3/workspaces":
			return 200, "{}"
		case "/v3/workspaces/testing/conclusions/query":
			if !strings.Contains(string(raw), msg) || !strings.Contains(string(raw), `"observed":"owner"`) {
				t.Fatal("wrong semantic query")
			}
			return 200, `[{"content":"Likes spinach."}]`
		case "/v3/workspaces/testing/search":
			return 200, `[{"content":"Scrambled eggs.","peer_id":"owner","workspace_id":"testing"},{"content":"unrelated","peer_id":"owner","workspace_id":"other"}]`
		case "/v3/workspaces/testing/sessions":
			return 201, "{}"
		case "/v3/workspaces/testing/sessions/" + localSession + "/messages":
			saved++
			var batch struct {
				Messages []struct {
					Content string
					Peer    string `json:"peer_id"`
				}
			}
			if json.Unmarshal(raw, &batch) != nil || len(batch.Messages) != 1 || batch.Messages[0].Content != msg || batch.Messages[0].Peer != "owner" {
				t.Fatal("recorded text other than original user message")
			}
			return 201, "{}"
		}
		t.Fatal("unexpected path")
		return 500, ""
	})
	model := &recordingModel{}
	docs := newDocumentStore(t.TempDir())
	defer docs.close()
	docUploadID(t, docs, "menu.md", "reference", []byte("Breakfast options include oatmeal."))
	docUploadID(t, docs, "garden.md", "reference", []byte("Spinach cultivation details."))
	withRefs := referenceBackend{backend: model, docs: docs, query: msg, questionLast: true}
	end := h.turn(t.Context(), withRefs, localSession, msg, func(string) error { return nil })
	if !strings.Contains(model.prompt, "oatmeal") || strings.Contains(model.prompt, "cultivation") {
		t.Fatal("retrieval must match the question, not recalled text")
	}
	if end != evDone || saved != 1 || !strings.Contains(model.prompt, "Likes spinach.") || !strings.Contains(model.prompt, "Scrambled eggs.") || strings.Contains(model.prompt, "unrelated") || !strings.HasSuffix(model.prompt, msg) {
		t.Fatal("missing context or capture")
	}
	h.turn(t.Context(), failedTurn{}, localSession, msg, func(string) error { return nil })
	if saved != 1 {
		t.Fatal("recorded failed turn")
	}
	h.client.Transport = memoryTransport(func(*http.Request) (int, string) { return 503, "private diagnostics" })
	if h.turn(t.Context(), model, localSession, msg, func(string) error { return nil }) != evDone || model.prompt != msg {
		t.Fatal("unavailable memory blocked or changed chat")
	}
}

type failedTurn struct{ replayBackend }

func (failedTurn) Reply(context.Context, string, string, func(string) error) event {
	return evInterrupted
}

func TestClearLocalMemory(t *testing.T) {
	t.Setenv("AZARIS_LOCAL_HONCHO_SECRET", strings.Repeat("c", 64))
	m := newTestManaged(t, t.TempDir(), nil)
	old := m.memory.id
	root := "/v3/workspaces/" + old
	sessionRemoved, workspaceRemoved := false, false
	m.memory.client.Transport = memoryTransport(func(r *http.Request) (int, string) {
		switch r.Method + " " + r.URL.Path {
		case "POST " + root + "/sessions/list":
			if sessionRemoved {
				return 200, `{"items":[]}`
			}
			return 200, `{"items":[{"id":"` + localSession + `"}]}`
		case "DELETE " + root + "/sessions/" + localSession:
			sessionRemoved = true
		case "DELETE " + root:
			workspaceRemoved = sessionRemoved
		default:
			t.Fatal("wrong deletion target")
		}
		return 202, ""
	})
	w := httptest.NewRecorder()
	m.serveMemory(w, httptest.NewRequest("POST", "/api/local-memory", strings.NewReader(`{"clear":true}`)))
	if w.Code != 200 || !workspaceRemoved || m.memory.id == old {
		t.Fatal("memory did not reset")
	}
}

func TestLearnedFactsListAndForget(t *testing.T) {
	t.Setenv("AZARIS_LOCAL_HONCHO_SECRET", strings.Repeat("c", 64))
	m := newTestManaged(t, t.TempDir(), nil)
	root, forgotten := "/v3/workspaces/"+m.memory.id, ""
	m.memory.client.Transport = memoryTransport(func(r *http.Request) (int, string) {
		switch {
		case r.Method == "POST" && r.URL.Path == root+"/conclusions/list" && r.URL.Query().Get("page") == "1":
			return 200, `{"items":[{"id":"fact_2-b","content":"Likes tea","created_at":"2026-01-02T00:00:00Z"}],"total":2}`
		case r.Method == "POST" && r.URL.Path == root+"/conclusions/list":
			return 200, `{"items":[{"id":"fact_1-a","content":"Lives in Oslo","created_at":"2026-01-01T00:00:00Z"}],"total":2}`
		case r.Method == "DELETE":
			forgotten = strings.TrimPrefix(r.URL.Path, root+"/conclusions/")
			return 204, ""
		}
		return 200, "{}"
	})
	call := func(method, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		m.serveMemory(w, httptest.NewRequest(method, "/api/local-memory", strings.NewReader(body)))
		return w
	}
	var got struct {
		Items []conclusion
		Total int
	}
	if w := call("GET", ""); json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Total != 2 || len(got.Items) != 2 || got.Items[1].ID != "fact_1-a" || got.Items[0].CreatedAt == "" {
		t.Fatalf("facts: %s", w.Body)
	}
	if w := call("POST", `{"forget":"fact_1-a"}`); w.Code != 200 || forgotten != "fact_1-a" {
		t.Fatalf("forget: %d %s", w.Code, forgotten)
	}
	for _, bad := range []string{`{}`, `{"forget":"../sessions"}`, `{"clear":true,"forget":"fact_1-a"}`} {
		if w := call("POST", bad); w.Code != 400 {
			t.Errorf("%s: %d", bad, w.Code)
		}
	}
}
