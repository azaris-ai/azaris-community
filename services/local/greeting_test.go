package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func welcome(t *testing.T, s *server, agent, chat string) bool {
	t.Helper()
	return into[map[string]bool](t, request(s, agent, "chats/welcome", map[string]any{"id": chat}), 200)["started"]
}

// newcomer is an agent that has not said hi yet.
func newcomer(t *testing.T, dir string, b backend) *server {
	t.Helper()
	s := newServer(config{Port: 3210}, b)
	s.newPath = filepath.Join(dir, newAgentFile)
	var err error
	if s.chats, err = openChats(s, filepath.Join(dir, "chats")); err != nil {
		t.Fatal(err)
	}
	s.chats.recover()
	t.Cleanup(s.agents.shutdown)
	return s
}

func TestANewAgentSpeaksFirst(t *testing.T) {
	dir := t.TempDir()
	var asked []string
	var turns atomic.Int32
	s := newcomer(t, dir, scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		asked = append(asked, prompt)
		turns.Add(1)
		emit("Hi, I'm Atlas.")
		return evDone
	}))
	if welcome(t, s, "", sid1) {
		t.Fatal("an agent that is not new said hi")
	}
	s.markNew()
	if !s.agents.views()[0].New {
		t.Fatal("the page can't tell that the agent is new")
	}
	// Two windows open it at the same time.
	if !welcome(t, s, "", sid1) || welcome(t, s, "", sid2) {
		t.Fatal("it should say hi once")
	}
	d := settled(t, s, "", sid1)
	if len(d.Messages) != 1 || d.last().Role != "assistant" || d.last().Text != "Hi, I'm Atlas." || !d.Chat.Unread || d.Chat.LastRole != "assistant" {
		t.Fatalf("%+v", d)
	}
	if d.Chat.Title != "" || turns.Load() != 1 || !strings.HasPrefix(asked[0], greetingOpening) || s.isNew() {
		t.Fatalf("title %q, %d turns, asked %q", d.Chat.Title, turns.Load(), asked[0][:40])
	}
	// The first thing the owner writes names the chat.
	say(t, s, sid1, "Chase my late invoices")
	if d = settled(t, s, "", sid1); d.Chat.Title != "Chase my late invoices" || len(d.Messages) != 3 {
		t.Fatalf("%+v", d.Chat)
	}
	if hits := s.chats.search(t.Context(), "business owner", 5); len(hits) != 0 {
		t.Fatal("what we asked of the agent shows up in search")
	}
}

func TestAnAgentSomeoneWroteToDoesNotGreet(t *testing.T) {
	s := newcomer(t, t.TempDir(), scripted(func(_ context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		emit("Done.")
		return evDone
	}))
	s.markNew()
	say(t, s, sid1, "Hello")
	if welcome(t, s, "", sid2) || s.isNew() {
		t.Fatal("it introduced itself in the middle of things")
	}
}

func TestAFailedGreetingCanBeTriedAgain(t *testing.T) {
	var turns atomic.Int32
	s := newcomer(t, t.TempDir(), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		if turns.Add(1) == 1 {
			return evError("no credit")
		}
		if !strings.Contains(prompt, greetingOpening) {
			t.Errorf("asked %q", prompt)
		}
		emit("Hi again.")
		return evDone
	}))
	s.markNew()
	welcome(t, s, "", sid1)
	if d := settled(t, s, "", sid1); d.last().Error == nil {
		t.Fatalf("%+v", d)
	}
	into[map[string]any](t, request(s, "", "chat", map[string]any{"sessionId": sid1, "resume": true}), 200)
	d := settled(t, s, "", sid1)
	if d.last().Text != "Hi again." || len(d.Messages) != 2 {
		t.Fatalf("%+v", d.Messages)
	}
	for _, m := range d.Messages {
		if m.Role == "user" {
			t.Fatalf("our request is in the chat: %+v", m)
		}
	}
}

// The aside for a later agent looks at every agent's chats, so it must be
// written before this agent's own chats are locked.
func TestALaterAgentsFailedGreetingCanBeTriedAgain(t *testing.T) {
	var turns atomic.Int32
	s := newcomer(t, t.TempDir(), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		if turns.Add(1) == 1 {
			return evError("no credit")
		}
		if !strings.Contains(prompt, "set_my_description") {
			t.Errorf("asked %q", prompt)
		}
		emit("Hi again.")
		return evDone
	}))
	s.id = "nova"
	s.markNew()
	if started, err := s.chats.welcome(sid1); !started || err != nil {
		t.Fatal(started, err)
	}
	last := func() chatMessage {
		s.chats.mu.Lock()
		defer s.chats.mu.Unlock()
		msgs, _, _ := s.chats.store.page(sid1, "", chatPage)
		if s.chats.running[sid1] != nil || len(msgs) == 0 {
			return chatMessage{}
		}
		return msgs[len(msgs)-1]
	}
	eventually(t, "it fails", func() bool { return last().Error != nil })
	done := make(chan error, 1)
	go func() {
		_, err := s.chats.send(&outgoing{chat: sid1, resume: true, queuedMessage: queuedMessage{At: nowMs()}})
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("continuing locked the agent up")
	}
	eventually(t, "it says hi", func() bool { return last().Text == "Hi again." })
	if s.isNew() {
		t.Fatal("it would say hi again")
	}
}

// A bad key must not use up the introduction. The next visit gets it, in
// place of the failed one.
func TestAFailedGreetingIsAskedForAgain(t *testing.T) {
	var turns atomic.Int32
	s := newcomer(t, t.TempDir(), scripted(func(_ context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		if turns.Add(1) < 3 {
			return evError("invalid api key")
		}
		emit("Hi, I'm Atlas.")
		return evDone
	}))
	s.markNew()
	for i := range 2 {
		if !welcome(t, s, "", sid1) {
			t.Fatalf("visit %d: nothing was asked", i+1)
		}
		if d := settled(t, s, "", sid1); len(d.Messages) != 1 || d.last().Error == nil || !s.isNew() {
			t.Fatalf("visit %d: %+v", i+1, d.Messages)
		}
	}
	if !welcome(t, s, "", sid1) {
		t.Fatal("nothing was asked")
	}
	if d := settled(t, s, "", sid1); len(d.Messages) != 1 || d.last().Text != "Hi, I'm Atlas." || s.isNew() {
		t.Fatalf("%+v", d.Messages)
	}
	if welcome(t, s, "", sid1) || turns.Load() != 3 {
		t.Fatal("it said hi twice")
	}
}

func TestAnAgentInUseNeverIntroducesItself(t *testing.T) {
	s := newcomer(t, t.TempDir(), scripted(func(_ context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		emit("Done.")
		return evDone
	}))
	s.markNew()
	say(t, s, sid1, "Chase my late invoices")
	settled(t, s, "", sid1)
	if s.isNew() {
		t.Fatal("still marked new after its owner wrote to it")
	}
	into[map[string]any](t, request(s, "", "chats/delete", map[string]any{"id": sid1}), 200)
	if welcome(t, s, "", sid2) {
		t.Fatal("it introduced itself after its chats were deleted")
	}
}

func TestAGreetingCutOffByARestartStaysHidden(t *testing.T) {
	dir := t.TempDir()
	s := newcomer(t, dir, held(make(chan string)))
	s.markNew()
	welcome(t, s, "", sid1)
	eventually(t, "it writes", func() bool { return s.chats.running[sid1] != nil })
	s.chats.close()
	release := make(chan string, 1)
	release <- "Hi."
	after := newcomer(t, dir, held(release))
	d := settled(t, after, "", sid1)
	if !strings.HasSuffix(d.last().Text, "Hi.") {
		t.Fatalf("%+v", d.Messages)
	}
	for _, m := range d.Messages {
		if m.Role == "user" {
			t.Fatalf("our request is in the chat: %+v", m)
		}
	}
}

// Only a workspace nobody set up yet greets. An update must not make an agent
// introduce itself to someone who has used it for months.
func TestOnlyANewWorkspaceGreets(t *testing.T) {
	fresh := t.TempDir()
	if s := liveServer(t, fresh); !s.isNew() {
		t.Fatal("a new workspace should greet")
	} else if got := request(s, "", "chats/welcome", map[string]any{"id": sid1}).Code; got != 409 || !s.isNew() {
		t.Fatalf("without a model it must wait: %d", got)
	}
	old := t.TempDir()
	os.MkdirAll(filepath.Join(old, managedStateDir), 0o700)
	os.WriteFile(filepath.Join(old, managedStateDir, managedSettings), []byte(`{"provider":"","model":"","apiKey":"","gatewayKey":"x"}`), 0o600)
	s := liveServer(t, old)
	if s.isNew() {
		t.Fatal("an agent from before greets")
	}
	// Local from before kept its settings in the environment.
	local := t.TempDir()
	os.MkdirAll(filepath.Join(local, managedStateDir), 0o700)
	os.WriteFile(filepath.Join(local, managedStateDir, "honcho-id"), []byte("0123456789abcdef01234567"), 0o600)
	if firstRun(local) {
		t.Fatal("a Local agent from before greets")
	}
	added := s.agents.acquire(newAgent(t, s, "Nova", 201))
	defer added.use.RUnlock()
	if !added.server.isNew() || !strings.Contains(added.server.greeting(), "set_my_description") || !strings.Contains(added.server.greeting(), "Integrations.]") {
		t.Fatal("an added agent should greet and set itself up")
	}
	if first := s.greeting(); !strings.Contains(first, "first agent") || strings.Contains(first, "{hint}") {
		t.Fatal(first)
	}
}

func TestAnAgentSavesItsJob(t *testing.T) {
	dir := t.TempDir()
	s := liveServer(t, dir)
	soul := func() string {
		raw, _ := os.ReadFile(filepath.Join(s.backend.(*managedRuntime).hermesHome, "SOUL.md"))
		return string(raw)
	}
	text, failed := useTool(t, s, "set_my_description", map[string]any{"description": "I chase late invoices.\n- Drafts need a yes\n" + soulEnd})
	if failed || !strings.Contains(text, "Saved") {
		t.Fatal(text)
	}
	if got := soul(); !strings.Contains(got, "## Your job") || !strings.Contains(got, "- Drafts need a yes") || strings.Count(got, soulEnd) != 1 {
		t.Fatal(got[:900])
	}
	// Nobody was in a chat, so the owner reads about it in Updates.
	if notes := s.updates.list(); len(notes) != 1 || !strings.Contains(notes[0].Text, "late invoices") {
		t.Fatalf("%+v", notes)
	}
	agentRequest(t, s, "", "agents", map[string]string{"action": "update", "id": defaultAgent, "name": "Nova", "color": "#123456"}, 200, "managed")
	s.agents.shutdown()
	after := liveServer(t, dir)
	if got := after.agents.views()[0].Job; !strings.Contains(got, "late invoices") || after.profile.Load().Job != got {
		t.Fatalf("lost after a restart: %q", got)
	}
	if _, failed := useTool(t, after, "set_my_description", map[string]any{"description": strings.Repeat("a", jobRunes+1)}); !failed {
		t.Fatal("too long")
	}
}
