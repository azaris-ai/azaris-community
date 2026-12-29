package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// chatServer keeps its chats in dir, like a managed agent.
func chatServer(t *testing.T, dir string, b backend) *server {
	t.Helper()
	s := newServer(config{Port: 3210}, b)
	var err error
	if s.chats, err = openChats(s, filepath.Join(dir, "chats")); err != nil {
		t.Fatal(err)
	}
	s.chats.recover()
	t.Cleanup(s.agents.shutdown)
	return s
}

// held is a backend whose replies wait until the test lets each one go.
func held(release chan string) scripted {
	return func(ctx context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		emit("Working on " + prompt + ". ")
		select {
		case <-ctx.Done():
			return evInterrupted
		case text := <-release:
			emit(text)
			return evDone
		}
	}
}

// writing reports whether the running reply has any text yet.
func writing(s *server, chat string) bool {
	s.chats.mu.Lock()
	defer s.chats.mu.Unlock()
	t := s.chats.running[chat]
	if t == nil {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.reply.Text != ""
}

func TestQueueSteerAndStop(t *testing.T) {
	release := make(chan string)
	s := chatServer(t, t.TempDir(), held(release))
	first := send(t, s, "", sid1, "one")
	send(t, s, "", sid1, "two")
	third := send(t, s, "", sid1, "three")
	for range 4 { // there is no limit of five
		send(t, s, "", sid1, "more")
	}
	d := openChat(t, s, "", sid1)
	if !d.Chat.Running || len(d.Queue) != 6 || len(d.Messages) != 1 {
		t.Fatalf("queue: %+v", d)
	}
	// Sending the same message again changes nothing.
	for _, id := range []string{first, third} {
		into[map[string]any](t, request(s, "", "chat", map[string]any{"sessionId": sid1, "turnId": id, "message": "again"}), 200)
	}
	if d = openChat(t, s, "", sid1); len(d.Queue) != 6 || len(d.Messages) != 1 {
		t.Fatalf("a retry was taken for a new message: %+v", d)
	}
	into[map[string]any](t, request(s, "", "chat/queue", map[string]any{"sessionId": sid1, "remove": third}), 200)
	// Another chat does not wait for this one.
	send(t, s, "", sid2, "other")
	eventually(t, "both run", func() bool { return openChat(t, s, "", sid2).Chat.Running && openChat(t, s, "", sid1).Chat.Running })
	eventually(t, "the first words", func() bool { return writing(s, sid1) })
	// Steer stops the reply and goes to the front.
	send(t, s, "", sid1, "now", map[string]any{"steer": true})
	eventually(t, "the steer runs", func() bool {
		d = openChat(t, s, "", sid1)
		return d.last().Text == "now" && d.Chat.Running
	})
	stopped := d.Messages[1]
	if !stopped.Stopped || stopped.Error != nil || stopped.Text != "Working on one." || len(d.Queue) != 5 {
		t.Fatalf("after steering: %+v", d)
	}
	into[map[string]any](t, request(s, "", "chat/queue", map[string]any{"sessionId": sid1, "clear": true}), 200)
	eventually(t, "text", func() bool { return writing(s, sid1) })
	into[map[string]any](t, request(s, "", "chat/stop", map[string]any{"sessionId": sid1}), 200)
	d = settled(t, s, "", sid1)
	if last := d.last(); !last.Stopped || last.Error != nil || !strings.HasPrefix(last.Text, "Working on [Note: the user stopped") || d.Chat.Unread {
		t.Fatalf("stop: %+v", d)
	}
	into[map[string]any](t, request(s, "", "chat/stop", map[string]any{"sessionId": sid1}), 200)
	release <- "Done."
	if last := settled(t, s, "", sid2).last(); !strings.HasSuffix(last.Text, "Done.") {
		t.Fatalf("the other chat: %+v", last)
	}
}

func TestARestartKeepsTheReplyTheQueueAndTheDraft(t *testing.T) {
	dir := t.TempDir()
	release := make(chan string)
	var resumed atomic.Value
	backend := scripted(func(ctx context.Context, _, prompt string, a *activityStream, emit func(string) error) event {
		if a.resume != "" { // the gateway lost the run with its own restart
			resumed.Store(a.resume)
			return evInterrupted
		}
		a.started("run_1")
		emit("Reply to " + prompt[max(0, len(prompt)-3):] + ". ")
		select {
		case <-ctx.Done():
			return evInterrupted
		case text := <-release:
			emit(text)
			return evDone
		}
	})
	s := chatServer(t, dir, backend)
	send(t, s, "", sid1, "one")
	send(t, s, "", sid1, "two")
	into[map[string]any](t, request(s, "", "chats", map[string]any{"id": sid2, "draft": "half a thought"}), 200)
	eventually(t, "text", func() bool { return writing(s, sid1) })
	s.agents.shutdown()

	s = chatServer(t, dir, backend)
	if d := openChat(t, s, "", sid2); d.Draft != "half a thought" {
		t.Fatalf("draft lost: %+v", d)
	}
	// What was written stays, a line says what happened, and the agent goes on.
	eventually(t, "it continues", func() bool { return len(openChat(t, s, "", sid1).Messages) == 3 })
	d := openChat(t, s, "", sid1)
	if cut := d.Messages[1]; cut.Text != "Reply to one." || cut.Error != nil || d.Messages[2].Role != "note" || !d.Chat.Running || len(d.Queue) != 1 || resumed.Load() != "run_1" {
		t.Fatalf("after the restart: %+v", d)
	}
	release <- "Finished."
	release <- "Finished."
	d = settled(t, s, "", sid1)
	if got := texts(d.Messages); got != "one|Reply to one.|"+continuingNotice+"|Reply to one. Finished.|two|Reply to two. Finished." {
		t.Fatalf("messages: %s", got)
	}
	if code := request(s, "", "chat", map[string]any{"sessionId": sid1, "resume": true}).Code; code != 409 {
		t.Fatalf("resumed a finished reply: %d", code)
	}
}

func TestResumeAfterACut(t *testing.T) {
	var prompts []string
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		prompts = append(prompts, prompt)
		if len(prompts) == 1 {
			emit("Half")
			return evInterrupted
		}
		emit("The rest")
		return evDone
	}))
	if m := say(t, s, sid1, "Write it"); m.Error == nil || m.Error.Code != "interrupted" {
		t.Fatalf("cut: %+v", m)
	}
	into[map[string]any](t, request(s, "", "chat", map[string]any{"sessionId": sid1, "resume": true}), 200)
	d := settled(t, s, "", sid1)
	if len(d.Messages) != 3 || d.last().Text != "The rest" || !strings.Contains(prompts[1], "you were interrupted") || !strings.HasSuffix(prompts[1], "Write it") {
		t.Fatalf("resume: %+v %q", d.Messages, prompts)
	}
}

func TestChatChangesAndEvents(t *testing.T) {
	h := newHarness(t, config{}, replayBackend{})
	s := h.srv
	defer s.agents.shutdown()
	other := newAgent2(t, s, "Other")
	next, leave := h.follow("events")
	defer leave()
	if e, _ := next(); e.Type != "ready" {
		t.Fatalf("first event %+v", e)
	}
	send(t, s, other, sid2, "Who owns item two?")
	if e, _ := next(); e.Type != "chat" || e.Agent != other || e.ID != sid2 {
		t.Fatalf("event %+v", e)
	}
	say(t, s, sid1, "Summarize the meeting")
	eventually(t, "its own title", func() bool { return openChat(t, s, "", sid1).Chat.Title == "Planning sync summary" })
	if !openChat(t, s, "", sid1).Chat.Unread {
		t.Fatal("a new reply is unread until the page says otherwise")
	}
	change := func(fields map[string]any, code int) {
		t.Helper()
		if got := request(s, "", "chats", fields); got.Code != code {
			t.Fatalf("%v: %d %s", fields, got.Code, got.Body)
		}
	}
	at := openChat(t, s, "", sid1).Chat.UpdatedAt
	change(map[string]any{"id": sid1, "read": true, "pinned": true, "title": "  Spring   plans "}, 200)
	change(map[string]any{"id": sid1, "archived": true, "model": "gpt-5", "modelProvider": "openai", "effort": "high"}, 200)
	change(map[string]any{"id": sid1, "title": " "}, 400)
	change(map[string]any{"id": sid1, "effort": "none"}, 400)
	change(map[string]any{"id": "../x", "title": "x"}, 400)
	change(map[string]any{"id": "2c7a1b3f-6b9d-4a8f-8b62-4d2e3f5a6b7c", "read": true}, 404)
	c := openChat(t, s, "", sid1).Chat
	if c.Unread || !c.Pinned || !c.Archived || c.Title != "Spring plans" || c.Model != "gpt-5" || c.Effort != "high" || c.UpdatedAt != at {
		t.Fatalf("chat %+v", c)
	}
	// Writing in an archived chat brings it back. A name someone typed stays.
	say(t, s, sid1, "Who owns item two?")
	time.Sleep(20 * time.Millisecond)
	if c = openChat(t, s, "", sid1).Chat; c.Archived || c.Title != "Spring plans" {
		t.Fatalf("chat %+v", c)
	}
	// Neither is visible from the other agent.
	list := into[struct{ Chats []chatSummary }](t, request(s, other, "chats", nil), 200)
	if len(list.Chats) != 1 || list.Chats[0].ID != sid2 {
		t.Fatalf("chats crossed agents: %+v", list)
	}
	into[map[string]any](t, request(s, "", "chats/delete", map[string]any{"id": sid1}), 200)
	for e, ok := next(); e.Type != "chatDeleted"; e, ok = next() {
		if !ok {
			t.Fatal("no delete event")
		}
	}
	// A late draft from a closing page must not bring it back.
	change(map[string]any{"id": sid1, "draft": "late"}, 404)
	into[map[string]any](t, request(s, "", "chats/delete", map[string]any{"id": sid1}), 200)
}

func newAgent2(t *testing.T, s *server, name string) string {
	t.Helper()
	return into[agentInfo](t, request(s, "", "agents", map[string]any{"action": "create", "name": name, "color": "#139c79"}), 201).ID
}

func TestLiveStreamTellsTheWholeReply(t *testing.T) {
	h := newHarness(t, config{}, replayBackend{delay: 2 * time.Millisecond})
	defer h.srv.agents.shutdown()
	if e := func() streamed {
		send(t, h.srv, "", sid2, "/error")
		settled(t, h.srv, "", sid2)
		n, c := h.follow("chat/stream?sessionId=" + sid2)
		defer c()
		e, _ := n()
		return e
	}(); e.Type != "idle" {
		t.Fatalf("nothing runs: %+v", e)
	}
	send(t, h.srv, "", sid1, "Summarize the meeting")
	read := func(wait time.Duration) (text string, steps map[string]chatStep, end []streamed) {
		time.Sleep(wait)
		next, leave := h.follow("chat/stream?sessionId=" + sid1)
		defer leave()
		steps = map[string]chatStep{}
		for e, ok := next(); ok; e, ok = next() {
			switch e.Type {
			case "delta":
				text += e.Text
			case "step":
				steps[e.Step.ID] = e.Step
			case "message", "done", "error":
				end = append(end, e)
			}
		}
		return
	}
	type result struct {
		text  string
		steps map[string]chatStep
		end   []streamed
	}
	results := make(chan result, 2)
	for _, wait := range []time.Duration{0, 40 * time.Millisecond} { // the second page joins late
		go func() {
			text, steps, end := read(wait)
			results <- result{text, steps, end}
		}()
	}
	for range 2 {
		r := <-results
		if len(r.end) != 2 || r.end[0].Type != "message" || r.end[1].Type != "done" {
			t.Fatalf("end: %+v", r.end)
		}
		m := r.end[0].Message
		if strings.TrimSpace(r.text) != m.Text || strings.Contains(r.text, "suggestions") || len(m.Suggestions) != 2 || len(r.steps) != 2 {
			t.Fatalf("stream %q\nsteps %+v", r.text, r.steps)
		}
		for _, st := range m.Steps {
			if r.steps[st.ID].Status != st.Status {
				t.Fatalf("step %+v, streamed %+v", st, r.steps[st.ID])
			}
		}
	}
}

func TestImportOldHistory(t *testing.T) {
	dir := t.TempDir()
	s := chatServer(t, dir, replayBackend{})
	id := func(n string) string { return sid1[:24] + "00000000000" + n }
	old := map[string]any{"chats": []any{
		map[string]any{"id": sid1, "title": "Plan the trip", "updatedAt": 5, "model": "gpt-5", "modelProvider": "openai", "effort": "low", "messages": []any{
			map[string]any{"id": id("1"), "role": "user", "at": 5, "text": "Plan the trip to Oslo"},
			map[string]any{"id": id("2"), "role": "assistant", "at": 5, "text": "Half", "error": map[string]any{"message": "It stopped."}},
		}},
		map[string]any{"id": sid2, "title": "My own name", "messages": []any{map[string]any{"id": sid2, "role": "user", "at": 9, "text": "Hello"}}},
	}}
	imported := func(want float64) {
		t.Helper()
		if got := into[map[string]any](t, request(s, "", "chats/import", old), 200)["imported"]; got != want {
			t.Fatalf("imported %v, want %v", got, want)
		}
	}
	imported(2)
	d := openChat(t, s, "", sid1)
	if len(d.Messages) != 2 || d.Chat.Title != "Plan the trip to Oslo" || d.Chat.UpdatedAt != 5 || d.Chat.Model != "gpt-5" || d.Chat.Unread || d.last().Error.Message != "It stopped." {
		t.Fatalf("chat %+v", d)
	}
	say(t, s, sid1, "Who owns item two?")
	imported(0) // a second run, or the same browser again
	if d = openChat(t, s, "", sid1); len(d.Messages) != 4 {
		t.Fatalf("repeated messages: %d", len(d.Messages))
	}
	into[map[string]any](t, request(s, "", "chats/delete", map[string]any{"id": sid2}), 200)
	s.agents.shutdown()
	s = chatServer(t, dir, replayBackend{})
	imported(0)
	if request(s, "", "chats?id="+sid2, nil).Code != 404 {
		t.Fatal("a deleted chat came back from an old browser")
	}
	if d = openChat(t, s, "", sid1); len(d.Messages) != 4 || d.Messages[0].Text != "Plan the trip to Oslo" {
		t.Fatalf("after a restart: %+v", d.Messages)
	}
	bad := map[string]any{"chats": []any{map[string]any{"id": sid1, "messages": []any{map[string]any{"id": sid1, "role": "system", "text": "x"}}}}}
	if request(s, "", "chats/import", bad).Code != 400 {
		t.Fatal("accepted a made-up role")
	}
}

func TestSearchAcrossAgents(t *testing.T) {
	s := newServer(config{Port: 3210}, scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		emit(strings.Repeat("filler words here ", 40) + "The Ærø ferry leaves at NOON on Friday " + strings.Repeat("and so on ", 40))
		return evDone
	}))
	defer s.agents.shutdown()
	s.agents.alone = false // two servers here
	other := newAgent2(t, s, "Other")
	say(t, s, sid1, "ferry times")
	send(t, s, other, sid2, "Where to?")
	settled(t, s, other, sid2)
	find := func(q string) []chatHit {
		t.Helper()
		return into[struct{ Hits []chatHit }](t, request(s, "", "chats/search?"+q, nil), 200).Hits
	}
	hits := find("q=leaves+at+noon")
	if len(hits) != 1 || hits[0].Chat != sid1 || !strings.Contains(hits[0].Snippet, "Ærø ferry leaves at NOON") || !strings.HasPrefix(hits[0].Snippet, "…") || len([]rune(hits[0].Snippet)) > snippetRunes+2 || hits[0].Message == "" {
		t.Fatalf("hits %+v", hits)
	}
	if hits = find("all=1&q=NOON"); len(hits) != 2 || hits[0].Agent != "default" || hits[1].Agent != other {
		t.Fatalf("across agents: %+v", hits)
	}
	if hits = find("q=nothing+like+it"); hits == nil || len(hits) != 0 {
		t.Fatalf("no match: %+v", hits)
	}
	if request(s, "", "chats/search?q=a", nil).Code != 400 {
		t.Fatal("one letter matches everything")
	}
}

func TestChannelConversationKeepsItsChat(t *testing.T) {
	var sessions []string
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, session, prompt string, a *activityStream, emit func(string) error) event {
		sessions = append(sessions, session)
		if !a.background || !strings.Contains(a.instructions, "WhatsApp") || strings.Contains(a.instructions, "suggestions") {
			t.Errorf("instructions %q", a.instructions)
		}
		emit("Reply to " + prompt)
		return evDone
	}))
	ask := func(key, text string) string {
		t.Helper()
		out, err := s.converse(t.Context(), conversation{source: "whatsapp_cloud", key: key}, text)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if ask("15551234567", "hi") != "Reply to hi" {
		t.Fatal("reply")
	}
	ask("15551234567", "again")
	ask("15550000000", "someone else")
	if sessions[0] != sessions[1] || sessions[1] == sessions[2] {
		t.Fatalf("sessions %v", sessions)
	}
	if d := openChat(t, s, "", sessions[0]); d.Chat.Source != "whatsapp_cloud" || len(d.Messages) != 4 || !d.Chat.Unread {
		t.Fatalf("chat %+v", d)
	}
}

func TestStoppingTheAppDoesNotAnswerAChannel(t *testing.T) {
	s := chatServer(t, t.TempDir(), held(make(chan string)))
	failed := make(chan error, 1)
	go func() {
		_, err := s.converse(context.Background(), conversation{source: "telegram", key: "1"}, "hi")
		failed <- err
	}()
	eventually(t, "it runs", func() bool { s.chats.mu.Lock(); defer s.chats.mu.Unlock(); return len(s.chats.running) == 1 })
	s.chats.close()
	if err := <-failed; !errors.Is(err, errChatsClosed) {
		t.Fatalf("got %v", err)
	}
}

// Channels and routines wait with the app's own context. When that ends, their
// reply is unfinished: nobody stopped it.
func TestClosingTheAppIsNotAStop(t *testing.T) {
	s := chatServer(t, t.TempDir(), held(make(chan string)))
	signals, sigterm := context.WithCancel(t.Context())
	defer sigterm()
	life := s.agents.lifetime(signals)
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.converse(life, conversation{source: "telegram", key: "1"}, "hi")
	}()
	eventually(t, "it runs", func() bool { s.chats.mu.Lock(); defer s.chats.mu.Unlock(); return len(s.chats.running) == 1 })
	s.chats.mu.Lock()
	var running *turn
	for _, running = range s.chats.running {
	}
	s.chats.mu.Unlock()
	sigterm()
	<-done
	s.chats.close()
	if rec := s.chats.store.chats[running.chat]; running.wasStopped() || rec.Turn == nil {
		t.Fatalf("the reply counts as stopped: %+v", rec)
	}
}

func TestSplitReply(t *testing.T) {
	long := strings.Repeat("A sentence of words. ", 30) + "\n\n" + strings.Repeat("字😀", 300) + "\nend"
	parts := splitReply(long, 200)
	if len(parts) < 5 || !strings.HasPrefix(parts[0], "A sentence of words. ") || strings.HasSuffix(parts[0], "wor") {
		t.Fatalf("%d parts, first %q", len(parts), parts[0])
	}
	squash := func(s string) string { return strings.Join(strings.Fields(s), "") }
	if squash(strings.Join(parts, " ")) != squash(long) {
		t.Fatal("text was lost")
	}
	for _, p := range parts {
		if utf16Len(p) > 200 {
			t.Fatalf("part of %d", utf16Len(p))
		}
	}
	if got := splitReply(" short ", 200); len(got) != 1 || got[0] != "short" {
		t.Fatal(got)
	}
}

// Code arrives as it was written, however often it is cut.
func TestSplitReplyKeepsCode(t *testing.T) {
	var code strings.Builder
	for i := range 120 {
		fmt.Fprintf(&code, "# step %d\n    - y *args* 'a <b>'\n\n", i)
	}
	code.WriteString(strings.Repeat("x", 900) + "\nlast")
	for name, reply := range map[string]string{
		"one block":      "Here you go:\n\n```sh\n" + code.String() + "\n```\n\nThat's **it**.",
		"never closed":   "```sh\n" + code.String(),
		"near the start": strings.Repeat("word ", 90) + "\n```sh\n" + code.String() + "\n```",
	} {
		for _, limit := range []int{500, 1900, 4000} {
			got, blocks := "", 0
			for _, part := range splitReply(reply, limit) {
				if utf16Len(part) > limit {
					t.Fatalf("%s: a part of %d", name, utf16Len(part))
				}
				if openFence(part, "") != "" {
					t.Fatalf("%s: a block is left open in %q", name, part)
				}
				replaceBlocks(part, func(code string) string {
					if code == "" {
						t.Errorf("%s: an empty block", name)
					}
					got, blocks = got+"\n"+code, blocks+1
					return ""
				})
			}
			// Only the one line too long for a message is cut within.
			if squash := strings.NewReplacer("\n", ""); squash.Replace(got) != squash.Replace(code.String()) || blocks < 2 {
				t.Errorf("%s at %d: the code changed", name, limit)
			}
			if limit > 1000 && strings.TrimPrefix(got, "\n") != code.String() {
				t.Errorf("%s at %d: lines changed", name, limit)
			}
		}
	}
}

func TestDeletingAChatRemovesItsTraces(t *testing.T) {
	dir := t.TempDir()
	var stopped atomic.Bool
	s := chatServer(t, dir, scripted(func(ctx context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		emit("Private words")
		<-ctx.Done()
		stopped.Store(true)
		return evInterrupted
	}))
	file := upload(t, s, "note.txt", []byte("private file"), 201)
	send(t, s, "", sid1, "private question", map[string]any{"attachments": []string{file.ID}})
	eventually(t, "text on disk", func() bool { _, err := os.Stat(filepath.Join(dir, "chats", sid1+".turn")); return err == nil })
	into[map[string]any](t, request(s, "", "chats/delete", map[string]any{"id": sid1}), 200)
	s.chats.workers.Wait()
	if !stopped.Load() {
		t.Fatal("the reply went on")
	}
	filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err == nil && info.Mode().IsRegular() && info.Name() != "deleted" {
			raw, _ := os.ReadFile(path)
			t.Errorf("%s was left behind: %.60s", path, raw)
		}
		return nil
	})
}

func TestAMistakeInOneReplyStaysThere(t *testing.T) {
	dir := t.TempDir()
	s := chatServer(t, dir, scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		emit("Hello")
		if prompt == "bad" {
			var nothing *chatFile
			emit(nothing.Name)
		}
		return evDone
	}))
	send(t, s, "", sid1, "bad")
	if m := settled(t, s, "", sid1).last(); m.Text != "Hello" || m.Error == nil || m.Error.Code != "failed" {
		t.Fatalf("%+v", m)
	}
	if m := say(t, s, sid1, "good"); m.Text != "Hello" || m.Error != nil {
		t.Fatalf("%+v", m)
	}
}

func TestErrorsExplainTheFix(t *testing.T) {
	for raw, want := range map[string]string{
		fmt.Sprintf("HTTP 401: Unauthorized. We do not know sk-%s", testKey): "auth_invalid",
		"HTTP 429: rate limit reached for requests":                          "rate_limited",
		"HTTP 404: The model `x` does not exist or you do not have access":   "model_unavailable",
		"HTTP 503: Service Unavailable":                                      "provider_outage",
	} {
		e := explainError(raw)
		if e.Code != want || e.Fix == "" || e.Action == nil || strings.Contains(e.Message+e.Fix, "sk-") {
			t.Errorf("%q: %+v", raw, e)
		}
	}
	if e := explainError("Tool crashed in /home/me/app/x.py, see https://example.com/x?id=1."); strings.Contains(e.Message, "/home") || strings.Contains(e.Message, "example.com") {
		t.Errorf("leaked: %+v", e)
	}
	raw, _ := json.Marshal(evUnreachable.Err)
	if !strings.Contains(string(raw), `"action":{"label":`) {
		t.Fatal(string(raw))
	}
}

func TestMessagesSentNowKeepTheirOrder(t *testing.T) {
	letGo := make(chan struct{})
	var order []string
	s := chatServer(t, t.TempDir(), scripted(func(ctx context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		order = append(order, prompt[strings.LastIndexByte(prompt, '\n')+1:])
		emit("ok")
		if len(order) == 1 {
			<-letGo // slow to stop
		}
		return evDone
	}))
	send(t, s, "", sid1, "first")
	eventually(t, "it runs", func() bool { return openChat(t, s, "", sid1).Chat.Running })
	send(t, s, "", sid1, "later")
	last := send(t, s, "", sid1, "D")
	for _, text := range []string{"A", "B", "C"} {
		send(t, s, "", sid1, text, map[string]any{"steer": true})
	}
	into[map[string]any](t, request(s, "", "chat/queue", map[string]any{"sessionId": sid1, "now": last}), 200)
	close(letGo)
	settled(t, s, "", sid1)
	if got := strings.Join(order, " "); got != "first A B C D later" {
		t.Fatalf("order: %s", got)
	}
}

// What was said gets an answer to listen to, and speaking over a reply
// doesn't take the earlier request back.
func TestASpokenMessage(t *testing.T) {
	var mu sync.Mutex
	heard := map[string]string{}
	s := chatServer(t, t.TempDir(), scripted(func(ctx context.Context, _, prompt string, a *activityStream, emit func(string) error) event {
		mu.Lock()
		heard[prompt[strings.LastIndex(prompt, "\n")+1:]] = prompt + a.instructions
		mu.Unlock()
		emit("Well. ")
		if strings.HasSuffix(prompt, "first") {
			<-ctx.Done()
			return evInterrupted
		}
		return evDone
	}))
	said := map[string]any{"voice": true, "suggestions": false}
	send(t, s, "", sid1, "first", said)
	eventually(t, "it speaks", func() bool { return writing(s, sid1) })
	send(t, s, "", sid1, "and the garden", said, map[string]any{"steer": true})
	settled(t, s, "", sid1)
	send(t, s, "", sid1, "typed")
	settled(t, s, "", sid1)
	mu.Lock()
	defer mu.Unlock()
	if got := heard["and the garden"]; !strings.Contains(got, voiceInstructions) || strings.Contains(got, webChatExtras) || !strings.HasPrefix(got, spokeOverNote) {
		t.Errorf("spoken: %q", got)
	}
	s.agents.voice.saved.Agents = map[string]voicePrefs{defaultAgent: {Language: "fr"}}
	if got := s.voiceInstructions(); !strings.Contains(got, "reply in French") {
		t.Error("the agent isn't told its language")
	}
	if got := heard["typed"]; strings.Contains(got, voiceInstructions) || !strings.Contains(got, webChatExtras) {
		t.Errorf("typed: %q", got)
	}
}

func TestADeletedChatTakesNoMessages(t *testing.T) {
	dir := t.TempDir()
	letGo := make(chan struct{})
	stop := sync.OnceFunc(func() { close(letGo) })
	defer stop()
	s := chatServer(t, dir, scripted(func(_ context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		emit("ok")
		<-letGo
		return evDone
	}))
	file := upload(t, s, "note.txt", []byte("private"), 201)
	late := map[string]any{"sessionId": sid1, "turnId": newUUID(), "message": "late", "attachments": []string{file.ID}}
	send(t, s, "", sid1, "one")
	into[map[string]any](t, request(s, "", "chats/delete", map[string]any{"id": sid1}), 200)
	if code := request(s, "", "chat", late).Code; code != 404 {
		t.Fatalf("while the old reply stops: %d", code)
	}
	stop()
	s.chats.workers.Wait()
	if code := request(s, "", "chat", late).Code; code != 404 {
		t.Fatalf("after it stopped: %d", code)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "chats", sid1+".*")); len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
	// The file is still free to go into another chat.
	if stored, err := readStored(s.filesDir(), file.ID); err != nil || stored.Chat != "" {
		t.Fatalf("attachment %+v %v", stored, err)
	}
}

// A full disk must not take a finished reply away.
func TestAReplyThatCannotBeSavedIsKept(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can write to a read-only file")
	}
	dir := t.TempDir()
	release := make(chan string)
	backend := held(release)
	s := chatServer(t, dir, backend)
	log := filepath.Join(dir, "chats", sid1+".jsonl")
	send(t, s, "", sid1, "one")
	lock := func(mode os.FileMode) {
		t.Helper()
		if err := os.Chmod(log, mode); err != nil {
			t.Fatal(err)
		}
	}
	lock(0o400)
	release <- "Finished."
	d := settled(t, s, "", sid1)
	if got := texts(d.Messages); got != "one|Working on one. Finished." || d.last().Error != nil {
		t.Fatalf("on reload: %q", got)
	}
	if code := request(s, "", "chat", map[string]any{"sessionId": sid1, "turnId": newUUID(), "message": "two"}).Code; code != 500 {
		t.Fatalf("a message that can't be saved was taken: %d", code)
	}
	s.agents.shutdown()

	s = chatServer(t, dir, backend) // still no room
	if d = openChat(t, s, "", sid1); d.Chat.Running || texts(d.Messages) != "one|Working on one. Finished." {
		t.Fatalf("after a restart: %+v", d)
	}
	lock(0o600)
	send(t, s, "", sid1, "two")
	release <- "Finished."
	want := "one|Working on one. Finished.|two|Working on two. Finished."
	if d = settled(t, s, "", sid1); texts(d.Messages) != want {
		t.Fatalf("with room again: %q", texts(d.Messages))
	}
	s.agents.shutdown()
	if d = openChat(t, chatServer(t, dir, backend), "", sid1); texts(d.Messages) != want {
		t.Fatalf("on disk: %q", texts(d.Messages))
	}
}

func TestAFirstMessageThatCannotBeSavedMayBeSentAgain(t *testing.T) {
	dir := t.TempDir()
	s := chatServer(t, dir, replayBackend{})
	log := filepath.Join(dir, "chats", sid1+".jsonl")
	os.Mkdir(log, 0o700) // nothing can be written there
	msg := map[string]any{"sessionId": sid1, "turnId": newUUID(), "message": "Summarize the meeting"}
	if code := request(s, "", "chat", msg).Code; code != 500 {
		t.Fatalf("status %d", code)
	}
	os.Remove(log)
	into[map[string]any](t, request(s, "", "chat", msg), 200)
	if d := settled(t, s, "", sid1); len(d.Messages) != 2 {
		t.Fatalf("chat %+v", d)
	}
}

func TestResumeWithAnotherModel(t *testing.T) {
	var choices []turnChoice
	s := chatServer(t, t.TempDir(), scripted(func(ctx context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		c, _ := ctx.Value(turnChoiceKey{}).(turnChoice)
		if choices = append(choices, c); len(choices) == 1 {
			return evError("HTTP 404: The model does not exist")
		}
		emit("ok")
		return evDone
	}))
	id := send(t, s, "", sid1, "Write it")
	settled(t, s, "", sid1)
	again := map[string]any{"sessionId": sid1, "resume": true, "model": "gpt-5", "modelProvider": "openai", "effort": "none"}
	if code := request(s, "", "chat", again).Code; code != 400 {
		t.Fatalf("bad effort: %d", code)
	}
	again["effort"] = "high"
	got := into[map[string]any](t, request(s, "", "chat", again), 200)
	d := settled(t, s, "", sid1)
	want := turnChoice{Provider: "openai", Model: "gpt-5", Effort: "high"}
	if got["turnId"] != id || len(choices) != 2 || choices[1] != want || d.Chat.Model != "gpt-5" || d.last().Text != "ok" {
		t.Fatalf("answer %v, choices %+v, chat %+v", got, choices, d.Chat)
	}
}
