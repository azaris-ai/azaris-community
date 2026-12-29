package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
)

type recordingModel struct {
	replayBackend
	prompt string
}

func (m *recordingModel) Reply(_ context.Context, _ string, prompt string, emit func(string) error) event {
	m.prompt = prompt
	emit("Model reply")
	return evDone
}

func TestInstalledCommands(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	defer s.agents.shutdown()
	other := newAgent(t, s, "Other", 201)
	for _, skill := range curatedSkills {
		if skillExamples[skill.ID] == "" {
			t.Errorf("no example for %s", skill.ID)
		}
		result, err := s.runRoutine(t.Context(), skill.Command+" Test")
		if err != nil || !strings.Contains(result, skill.Name) {
			t.Fatalf("missing replay for %s: %v", skill.ID, err)
		}
	}
	agentRequest(t, s, "", "skills", map[string]string{"action": "remove", "dir": "operations/store-briefing"}, 200, "replay")
	if _, err := s.runRoutine(t.Context(), "/store-briefing"); err == nil {
		t.Fatal("used a removed skill")
	}
	slot := s.agents.acquire(other)
	defer slot.use.RUnlock()
	if _, err := slot.server.runRoutine(t.Context(), "/store-briefing"); err != nil {
		t.Error("removing a skill crossed agents")
	}
}

func TestACommandUsesAnySkillAsItIsNow(t *testing.T) {
	m := &recordingModel{}
	s := newServer(config{Port: 3210}, m)
	home := t.TempDir()
	s.workspace.skills = newSkillStore(newProfileStore(home, "managed", nil))
	writeSkill(t, home, "garden/seed-order", "Call the shop.")
	result, err := s.runRoutine(t.Context(), "/seed-order Monday summary")
	if err != nil || result != "Model reply" || !strings.Contains(m.prompt, "Call the shop.") || !strings.HasSuffix(m.prompt, "Monday summary") {
		t.Fatalf("skill not applied: %q", m.prompt)
	}
	if err := os.RemoveAll(home + "/skills"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.runRoutine(t.Context(), "/seed-order"); err != nil || m.prompt != "/seed-order" {
		t.Fatalf("an unknown word after a slash goes to the agent as it is: %q", m.prompt)
	}
	m.prompt = ""
	if _, err := s.runRoutine(t.Context(), "/decision-brief"); err == nil || m.prompt != "" {
		t.Fatal("sent a missing skill's command to the provider")
	}
}

// A note about what came before must not hide the command from the app, nor
// count as the owner's words.
func TestCommandsRunAfterAStoppedReply(t *testing.T) {
	var prompts []string
	s := chatServer(t, t.TempDir(), scripted(func(ctx context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		prompts = append(prompts, prompt)
		emit("ok")
		switch len(prompts) {
		case 1:
			<-ctx.Done()
		case 2:
			return evInterrupted
		}
		return evDone
	}))
	home := t.TempDir()
	s.workspace.skills = newSkillStore(newProfileStore(home, "managed", nil))
	skill := curatedSkills[0]
	writeSkill(t, home, "operations/store-briefing", skill.Content)
	send(t, s, "", sid1, "one")
	send(t, s, "", sid1, skill.Command+" Monday", map[string]any{"steer": true})
	settled(t, s, "", sid1)
	into[map[string]any](t, request(s, "", "chat", map[string]any{"sessionId": sid1, "resume": true}), 200)
	settled(t, s, "", sid1)
	for i, note := range []string{stoppedNote, continueNote} {
		if p := prompts[i+1]; !strings.HasPrefix(p, note) || !strings.Contains(p, skill.Content) || !strings.HasSuffix(p, "User request:\nMonday") {
			t.Fatalf("prompt %d: %q", i+1, p)
		}
	}
	// Replay answers with the skill's own example.
	r := newServer(config{Port: 3210}, replayBackend{})
	defer r.agents.shutdown()
	send(t, r, "", sid1, "/ask")
	if send(t, r, "", sid1, "/decision-brief", map[string]any{"steer": true}); !strings.Contains(settled(t, r, "", sid1).last().Text, "Decision Brief") {
		t.Fatal("the command did not run after a stop")
	}
}

func TestLocalMemoryLearnsOnlyTheOwnersWords(t *testing.T) {
	const words = "I like spinach."
	h := newLocalMemory(localMemoryURL, "testing", strings.Repeat("b", 64))
	var queries, learned []string
	h.client.Transport = memoryTransport(func(r *http.Request) (int, string) {
		var body struct {
			Query    string
			Messages []struct{ Content string }
		}
		json.NewDecoder(r.Body).Decode(&body)
		if body.Query != "" {
			queries = append(queries, body.Query)
		}
		for _, m := range body.Messages {
			learned = append(learned, m.Content)
		}
		return 200, "[]"
	})
	var input string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/runs":
			var body struct{ Input string }
			json.NewDecoder(r.Body).Decode(&body)
			input = body.Input
			fmt.Fprintln(w, `{"run_id":"r1"}`)
		case "/v1/runs/r1/events":
			fmt.Fprint(w, `data: {"event":"run.completed","output":"Noted."}`+"\n\n")
		}
	}))
	defer upstream.Close()
	base, _ := url.Parse(upstream.URL)
	started := &managedSettingsFile{Provider: "ollama", Model: "llama3.2:3b"}
	s := chatServer(t, t.TempDir(), &managedRuntime{memory: h, settings: started, live: started,
		backend: newHermesBackend(config{HermesBase: base, HermesKey: "fixture"}), proc: &managedProc{done: make(chan struct{})}, closed: true})
	rec := &chatRecord{chatSummary: chatSummary{ID: sid1, Source: chatSourceWeb}, Cut: true} // stopped before
	s.chats.store.chats[sid1] = rec
	say(t, s, sid1, words)
	if input != stoppedNote+"\n\n"+words || strings.Join(learned, "|") != words || len(queries) == 0 ||
		slices.ContainsFunc(queries, func(q string) bool { return q != words }) {
		t.Fatalf("input %q\nlearned %q\nqueries %q", input, learned, queries)
	}
}
