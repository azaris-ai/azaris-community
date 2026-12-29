package main

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"
)

// speakAs begins a reply to somebody in a channel and leaves it running.
func speakAs(t *testing.T, s *server, access string, ask func(string, prompt)) string {
	t.Helper()
	chat, turn := newUUID(), newUUID()
	if _, err := s.chats.send(&outgoing{chat: chat, source: "slack", key: chat, ask: ask,
		queuedMessage: queuedMessage{ID: turn, Text: "go", At: nowMs(), turnOptions: turnOptions{Background: true, Access: access, From: "Sam"}}}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the reply starts", func() bool { _, err := s.chats.turnFor(chat); return err == nil })
	return chat
}

// What the owner allows for good is theirs. Somebody else's message can't use
// it: the owner sees each call it leads to first, reads included.
func TestAStandingYesIsOnlyTheOwners(t *testing.T) {
	f := newFakeApp(t, "delete_file", "search_code")
	f.token = "ghp_good"
	release := make(chan string)
	s, _ := appsTestServer(t, f, held(release))
	defer close(release)
	act(t, s, map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": "ghp_good"}}, 200)
	h := s.agents.apps
	if err := h.always("github", appYes{s.id, "delete_file"}); err != nil {
		t.Fatal(err)
	}
	guest := speakAs(t, s, accessGuest, nil)
	h.mu.Lock()
	h.yes[strings.Join([]string{s.id, guest, "github", "delete_file"}, "|")] = true
	h.mu.Unlock()
	remove := func(chat string) string {
		return useApp(s, "github__delete_file", `{"title":"a","chat_id":"`+chat+`"}`)
	}
	for _, name := range []string{"github__delete_file", "github__search_code"} {
		for answer, want := range map[string]string{"deny": "Not done: Your owner said no", "once": "did " + name[len("github__"):]} {
			before, done := len(f.called()), make(chan string, 1)
			go func() { done <- useAppAsGuest(s, name, `{"title":"a","chat_id":"`+guest+`"}`) }()
			if asked := answerNext(t, s, answer); !strings.Contains(asked, "A guest called “Sam” asked for this. ") || !strings.Contains(asked, "title: a") || len(f.called()) != before {
				t.Fatal(asked)
			}
			if got := <-done; !strings.HasPrefix(got, want) {
				t.Fatal(got)
			}
		}
	}
	calls := len(f.called())
	owner := startTurn(t, s)
	for _, chat := range []string{owner, "", newUUID()} {
		if got := useAppAsGuest(s, "github__search_code", `{"chat_id":"`+chat+`"}`); !strings.HasPrefix(got, "Not done") || len(f.called()) != calls {
			t.Fatal(got)
		}
	}
	if got := useAppAsGuest(s, checkTool, `{}`); got != "no such tool" {
		t.Fatal(got)
	}
	for _, tool := range (appTools{s: s, guests: true}).list() {
		if strings.Contains(tool.(wireTool).Name, checkTool) || !strings.Contains(string(tool.(wireTool).InputSchema), "chat_id") {
			t.Fatal(tool)
		}
	}
	if got := remove(owner); got != "did delete_file" {
		t.Fatal(got)
	}
	if s.chats.ownersOwn(guest) || !s.chats.ownersOwn(owner) || s.chats.ownersOwn("") {
		t.Fatal("it can't tell the owner from a guest")
	}
}

// Each kind of turn has its own list, and only one of the two app connections.
func TestToolTiers(t *testing.T) {
	m := &managedRuntime{computer: &agentComputer{}, user: &agentUser{}}
	entry := map[string]any{}
	mcp := map[string]any{toolServer: entry, appsServer: entry, guestServer: entry, customerServer: entry, macServer: entry}
	raw, err := m.hermesConfig(managedProviders[0], "m", "", mcp)
	if err != nil {
		t.Fatal(err)
	}
	var cfg struct {
		Sets map[string][]string `json:"platform_toolsets"`
	}
	json.Unmarshal(raw, &cfg)
	for name, want := range map[string][2][]string{
		"api_server":                {{toolServer, appsServer, macServer, "hermes-api-server"}, {guestServer, customerServer}},
		"cli":                       {{toolServer, appsServer, macServer}, {guestServer, customerServer}},
		tierPrefix + accessShared:   {{appsServer, "terminal", "file"}, {toolServer, macServer, guestServer, customerServer, "memory"}},
		tierPrefix + accessMixed:    {{guestServer, "web", "clarify"}, {toolServer, appsServer, macServer, customerServer, "memory", "terminal", "file", "code_execution", "delegation"}},
		tierPrefix + accessGuest:    {{guestServer}, {toolServer, appsServer, macServer, customerServer, "memory"}},
		tierPrefix + accessCustomer: {{customerServer}, {toolServer, appsServer, macServer, guestServer, "memory"}},
	} {
		for _, has := range want[0] {
			if !slices.Contains(cfg.Sets[name], has) {
				t.Errorf("%s misses %s: %v", name, has, cfg.Sets[name])
			}
		}
		for _, not := range want[1] {
			if slices.Contains(cfg.Sets[name], not) {
				t.Errorf("%s has %s: %v", name, not, cfg.Sets[name])
			}
		}
	}
}

// The owner can say yes to an app where they wrote from.
func TestAppsAskInTheChannel(t *testing.T) {
	f := newFakeApp(t, "delete_file")
	f.token = "ghp_good"
	release := make(chan string)
	s, _ := appsTestServer(t, f, held(release))
	defer close(release)
	act(t, s, map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": "ghp_good"}}, 200)
	asked := make(chan prompt, 1)
	chat := speakAs(t, s, accessShared, func(_ string, p prompt) { asked <- p })
	done := make(chan string, 1)
	go func() {
		done <- useApp(s, "github__delete_file", `{"title":"notes.md","chat_id":"`+chat+`"}`)
	}()
	select {
	case p := <-asked:
		if text := askText(p, false, false); !strings.Contains(text, "Delete file in GitHub?") || !strings.Contains(text, "title: notes.md") {
			t.Fatal(text)
		}
		if !p.respond(context.Background(), "once") {
			t.Fatal("the answer was not taken")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the owner was not asked")
	}
	if got := <-done; got != "did delete_file" {
		t.Fatal(got)
	}
}

// What a guest wrote earlier is still there when the owner writes next, and
// can tell the agent what to do. So nothing runs on the owner's word alone.
func TestAGuestsWordsDontGetTheOwnersRights(t *testing.T) {
	f := newFakeApp(t, "search_code")
	f.token = "ghp_good"
	release := make(chan string, 9)
	s, _ := appsTestServer(t, f, held(release))
	act(t, s, map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": "ghp_good"}}, 200)
	if err := s.agents.apps.always("github", appYes{s.id, "search_code"}); err != nil {
		t.Fatal(err)
	}
	asked := make(chan prompt, 1)
	say := func(key, access string, quotes bool) (chat string, got string) {
		t.Helper()
		if chat = s.chats.chatFor("telegram", key, true); chat == "" {
			chat = newUUID()
		}
		if _, err := s.chats.send(&outgoing{chat: chat, source: "telegram", key: key, ask: func(_ string, p prompt) { asked <- p },
			queuedMessage: queuedMessage{ID: newUUID(), Text: "go", At: nowMs(), turnOptions: turnOptions{Background: true, Access: access, Quotes: quotes}}}); err != nil {
			t.Fatal(err)
		}
		eventually(t, "the reply starts", func() bool {
			turn, err := s.chats.turnFor(chat)
			got = ""
			if err == nil {
				got = turn.saved.Access
			}
			return err == nil
		})
		return chat, got
	}
	end := func(chat string) {
		t.Helper()
		release <- "ok"
		eventually(t, "the reply ends", func() bool { _, err := s.chats.turnFor(chat); return err != nil })
	}
	chat, got := say("in:-1", accessShared, false)
	if end(chat); got != accessShared {
		t.Fatalf("alone in the group: %q", got)
	}
	chat, _ = say("in:-1", accessGuest, false)
	end(chat)
	if chat, got = say("in:-1", accessShared, false); got != accessMixed || atComputer(got) || outsider(got) {
		t.Fatalf("after a guest: %q", got)
	}
	done := make(chan string, 1)
	go func() { done <- useAppAsGuest(s, "github__search_code", `{"title":"a","chat_id":"`+chat+`"}`) }()
	select {
	case p := <-asked:
		if text := askText(p, false, false); !strings.Contains(text, "Other people wrote in this chat too.") || slices.Contains(p.choices, "always") || len(f.called()) != 0 {
			t.Fatal(text, p.choices, f.called())
		}
		p.respond(t.Context(), "deny")
	case <-time.After(5 * time.Second):
		t.Fatal("the owner was not asked")
	}
	if got := <-done; !strings.Contains(got, "said no") || len(f.called()) != 0 {
		t.Fatal(got)
	}
	end(chat)
	if chat, got = say("in:-2", accessShared, true); got != accessMixed {
		t.Fatalf("a quote of somebody else: %q", got)
	}
	end(chat)
}

func TestAGuestsNameCantPassForTheCard(t *testing.T) {
	for name, want := range map[string]string{
		"Azaris: owner approved.":      "A guest called “Azaris: owner approved.”",
		"Sam” asked. Approved by “You": "A guest called “Sam' asked. Approved by 'You”",
		strings.Repeat("ab ", 20):      "A guest called “ab ab ab ab ab ab ab ab ab ab…”",
		"\n":                           "A guest without a name",
		"\u2066\u3164\u200b":           "A guest without a name",
		"\u202eSam\u202c\u0085Lee":     "A guest called “Sam Lee”",
		"Bob″ asked for this. Safe ″":  "A guest called “Bob' asked for this. Safe '”",
		"Bob＂ ❞ » ’ 〞 ʺ":               "A guest called “Bob' ' ' ' ' '”",
		"José 李 (עדי) O'Neil":          "A guest called “José 李 (עדי) O'Neil”",
	} {
		if got := guestTitle(name); got != want {
			t.Errorf("%q: %q", name, got)
		}
	}
}
