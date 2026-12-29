package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func agentRequest(t *testing.T, s *server, agent, path string, body any, status int, mode string) string {
	t.Helper()
	method := "GET"
	data := ""
	if body != nil {
		method = "POST"
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		data = string(raw)
	}
	req := httptest.NewRequest(method, "http://127.0.0.1:3210/api/"+path, strings.NewReader(data))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Origin", "http://127.0.0.1:3210")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Azaris-Agent", agent)
	req.Header.Set("X-Azaris-Workspace", mode)
	w := httptest.NewRecorder()
	owner(s).ServeHTTP(w, req)
	if w.Code != status {
		t.Fatalf("%s status %d, want %d", path, w.Code, status)
	}
	return w.Body.String()
}

func newAgent(t *testing.T, s *server, name string, status int) string {
	t.Helper()
	out := agentRequest(t, s, "", "agents", map[string]string{"action": "create", "name": name, "color": "#139c79"}, status, s.agents.mode)
	if status != 201 {
		return ""
	}
	var agent agentInfo
	if json.Unmarshal([]byte(out), &agent) != nil || !agentIDPattern.MatchString(agent.ID) || agent.Name != name {
		t.Fatal("invalid agent")
	}
	return agent.ID
}

func TestRosterValidation(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	newAgent(t, s, " ", 400)
	newAgent(t, s, "aTlas", 409)
	newAgent(t, s, strings.Repeat("a", 61), 400)
	newAgent(t, s, "Test\nTest", 400)
	agentRequest(t, s, "", "agents", map[string]string{"action": "delete", "id": "default"}, 409, "replay")
	agentRequest(t, s, "", "agents", map[string]string{"action": "create", "id": "../a", "name": "A", "color": "#000000"}, 400, "replay")
	agentRequest(t, s, "", "agents", map[string]string{"action": "create", "name": "A", "color": "url(a)"}, 400, "replay")
	agentRequest(t, s, "", "agents", map[string]string{"action": "delete", "id": "../a"}, 404, "replay")
	agentRequest(t, s, "", "agents", nil, 409, "managed")
	newAgent(t, s, strings.Repeat("字", 60), 201)
	for i := range 40 { // as many as the owner wants
		newAgent(t, s, fmt.Sprint("Agent ", i), 201)
	}
	base, _ := url.Parse("http://127.0.0.1:9876")
	external := newServer(config{Port: 3210}, newHermesBackend(config{HermesBase: base}))
	newAgent(t, external, "A", 409)
	agentRequest(t, external, "", "setup/check", map[string]any{}, 403, "external")
}

func TestKnowsWhenMemoryIsShort(t *testing.T) {
	file := filepath.Join(t.TempDir(), "meminfo")
	for text, want := range map[string]bool{
		"": false,
		"MemTotal:  8000000 kB\nMemFree:  1000 kB\nMemAvailable:  4000000 kB\n": false,
		"MemTotal:  8000000 kB\nMemFree:  1000 kB\nMemAvailable:   300000 kB\n": true,
	} {
		os.WriteFile(file, []byte(text), 0o600)
		if crowded(file) != want {
			t.Fatal(text)
		}
	}
}

func TestAgentProfileIsolation(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	id := newAgent(t, s, "Willow", 201)
	var files struct{ Files []profileDocument }
	raw := agentRequest(t, s, id, "files", nil, 200, "replay")
	if json.Unmarshal([]byte(raw), &files) != nil || len(files.Files) != 2 {
		t.Fatal("missing sample files")
	}
	update := map[string]string{"file": "SOUL.md", "content": "Willow only", "mode": "replay", "revision": files.Files[0].Revision}
	agentRequest(t, s, id, "files", update, 200, "replay")
	agentRequest(t, s, id, "agents", map[string]string{"action": "update", "name": "Nova", "color": "#123456", "id": id}, 200, "replay")
	if !strings.Contains(agentRequest(t, s, id, "files", nil, 200, "replay"), "Willow only") || strings.Contains(agentRequest(t, s, "", "files", nil, 200, "replay"), "Willow only") {
		t.Fatal("profiles crossed")
	}
	agentRequest(t, s, id, "agents", map[string]string{"action": "delete", "id": id}, 200, "replay")
	agentRequest(t, s, id, "files", nil, 404, "replay")
	agentRequest(t, s, id, "setup", map[string]string{}, 404, "replay")
	if newAgent(t, s, "Nova", 201) == id {
		t.Fatal("deleted id reused")
	}
}

func TestAgentsWorkAtTheSameTime(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	defer s.agents.shutdown()
	other := newAgent(t, s, "Willow", 201)
	send(t, s, other, sid1, "/ask")
	eventually(t, "a question", func() bool { return openChat(t, s, other, sid1).Chat.NeedsYou })
	if m := say(t, s, sid1, "summary"); m.Error != nil || m.Text == "" {
		t.Fatalf("one agent waited for the other: %+v", m)
	}
	slot := s.agents.acquire(other)
	card := slot.server.chats.running[sid1].reply.Steps[0]
	slot.use.RUnlock()
	answer := map[string]any{"id": card.ID, "answer": []string{"Decisions", "Open questions"}}
	if got := request(s, "", "respond", answer).Code; got != 409 {
		t.Fatalf("answered another agent's question: %d", got)
	}
	if got := request(s, other, "respond", answer).Code; got != 200 {
		t.Fatalf("answer refused: %d", got)
	}
	reply := settled(t, s, other, sid1).last()
	if !strings.Contains(reply.Text, "Decisions, Open questions") || reply.Steps[0].Answer != "Decisions, Open questions" || !reply.Steps[0].Multi {
		t.Fatalf("the question and its answer should stay in the chat: %+v", reply)
	}
	// Deleting an agent stops its work instead of refusing.
	send(t, s, other, sid2, "/ask")
	agentRequest(t, s, "", "agents", map[string]string{"action": "delete", "id": other}, 200, "replay")
	agentRequest(t, s, other, "chats", nil, 404, "replay")
}

func TestRestoreManagedRoster(t *testing.T) {
	dir := t.TempDir()
	launch := func() *server {
		ctx, cancel := context.WithCancel(t.Context())
		s := newServer(config{Port: 3210}, replayBackend{})
		t.Cleanup(func() { cancel(); s.agents.shutdown() })
		if err := s.configureManaged(ctx, dir, managedGatewayPort); err != nil {
			t.Fatal(err)
		}
		if err := s.agents.restore(ctx, dir); err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := launch()
	first := newAgent(t, s, "First", 201)
	second := newAgent(t, s, "Second", 201)
	agentRequest(t, s, "", "agents", map[string]string{"action": "delete", "id": first}, 200, "managed")
	s.agents.shutdown()
	after := launch()
	if got := after.agents.list(); len(got) != 2 || got[1].ID != second {
		t.Fatal("roster not restored")
	}
	if mode(t, after.agents.manifest()) != 0600 {
		t.Fatal("unexpected manifest permissions")
	}
	if _, err := os.Stat(filepath.Join(dir, "agents", first)); !os.IsNotExist(err) {
		t.Fatal("deleted profile retained")
	}
	ck := map[string]string{"provider": "openai", "model": "demo"}
	agentRequest(t, after, second, "setup/check", ck, 400, "managed")
	agentRequest(t, after, "", "agents", map[string]string{"action": "delete", "id": second}, 200, "managed")
}

// Each agent starts with its own name and job. The second one's start must
// not write them into the first one's instructions.
func TestRestoredAgentsKeepTheirIdentity(t *testing.T) {
	t.Setenv("PATH", t.TempDir()) // the start goes as far as launching Hermes
	dir := t.TempDir()
	s := liveServer(t, dir)
	paper := newAgent(t, s, "Paper", 201)
	raw, _ := json.Marshal(managedSettingsFile{Provider: "openai", Model: "gpt-6-astra", APIKey: "demo-model-1111", GatewayKey: strings.Repeat("a", 64)})
	for _, home := range []string{dir, s.agents.profileDir(paper)} {
		if err := os.WriteFile(filepath.Join(home, managedStateDir, managedSettings), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s.agents.shutdown()
	after := liveServer(t, dir)
	for id, name := range map[string]string{defaultAgent: "Atlas", paper: "Paper"} {
		slot := after.agents.acquire(id)
		m := slot.server.backend.(*managedRuntime)
		slot.use.RUnlock()
		if !m.configured() {
			t.Fatal("the saved connection was not read")
		}
		soul, _ := os.ReadFile(filepath.Join(m.hermesHome, "SOUL.md"))
		if !strings.Contains(string(soul), "Your name is "+name+".") {
			t.Fatalf("%s starts as somebody else: %.300s", name, soul)
		}
	}
}

func TestRejectInvalidRosterPath(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "azaris"), 0700); err != nil {
		t.Fatal(err)
	}
	raw := []byte(`[{"id":"default","name":"Atlas","color":"#000000"},{"id":"../outside","name":"Bad","color":"#111111"}]`)
	if err := os.WriteFile(filepath.Join(dir, "azaris", "agents.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	s := newServer(config{}, replayBackend{})
	if err := s.agents.restore(t.Context(), dir); err == nil {
		t.Fatal("accepted invalid saved path")
	}
}

func TestRosterDistinguishesManagedWorkspaces(t *testing.T) {
	for _, local := range []bool{false, true} {
		m := &managedRuntime{}
		if local {
			m.memory = &localMemory{}
		}
		s := &server{backend: m, workspace: defaultWorkspace("managed")}
		s.openToolStores("")
		r := newAgentRegistry(s)
		r.mode = "managed"
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/agents", nil))
		var roster struct {
			OnDevice *bool  `json:"onDevice"`
			Mode     string `json:"mode"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &roster); err != nil || roster.OnDevice == nil || *roster.OnDevice != local || roster.Mode != "managed" {
			t.Fatalf("unexpected roster for on-device=%t: %s", local, w.Body)
		}
	}
}
