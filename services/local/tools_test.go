package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// useTool calls a tool the way Hermes does and returns its text.
func useTool(t *testing.T, s *server, name string, args map[string]any) (string, bool) {
	t.Helper()
	raw, _ := json.Marshal(args)
	tool, ok := agentTools[name]
	if !ok {
		t.Fatalf("no tool %s", name)
	}
	return s.useTool(t.Context(), tool, raw)
}

func must(t *testing.T, s *server, name string, args map[string]any) map[string]any {
	t.Helper()
	text, failed := useTool(t, s, name, args)
	if failed {
		t.Fatalf("%s: %s", name, text)
	}
	out := map[string]any{}
	json.Unmarshal([]byte(text), &out)
	out["said"] = text
	return out
}

func TestToolProtocol(t *testing.T) {
	s := chatServer(t, tempDir(t), scripted(func(context.Context, string, string, *activityStream, func(string) error) event { return evDone }))
	in, write := io.Pipe()
	read, out := io.Pipe()
	done := make(chan struct{})
	go func() { s.speakMCP(t.Context(), in, out); close(done) }()
	lines := bufio.NewReader(read)
	ask := func(text string) map[string]any {
		fmt.Fprintln(write, text)
		line, err := lines.ReadBytes('\n')
		if err != nil {
			t.Fatal(err)
		}
		var reply map[string]any
		json.Unmarshal(line, &reply)
		return reply
	}
	hello := ask(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`)
	if hello["result"].(map[string]any)["protocolVersion"] != "2025-06-18" {
		t.Fatal(hello)
	}
	fmt.Fprintln(write, `{"jsonrpc":"2.0","method":"notifications/initialized"}`)
	tools := ask(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)["result"].(map[string]any)["tools"].([]any)
	if len(tools) != len(azarisTools{s, agentTools}.list()) || len(tools) < 20 {
		t.Fatalf("%d tools", len(tools))
	}
	for _, tool := range tools {
		schema := tool.(map[string]any)["inputSchema"].(map[string]any)
		if schema["type"] != "object" || schema["required"] == nil || tool.(map[string]any)["description"] == "" {
			t.Errorf("%v", tool)
		}
	}
	if r := ask(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"post_update","arguments":{"title":"Rent","text":"Paid."}}}`); !strings.Contains(fmt.Sprint(r["result"]), "Updates page") {
		t.Fatal(r)
	}
	// Three of these marked as errors would make Hermes pause every tool here.
	if r := ask(`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"post_update","arguments":{}}}`); !strings.Contains(fmt.Sprint(r["result"]), "Not done: ") || strings.Contains(fmt.Sprint(r["result"]), "isError") {
		t.Fatal(r)
	}
	if r := ask(`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nope"}}`); r["error"] == nil {
		t.Fatal(r)
	}
	write.Close()
	<-done
}

// An agent with a computer has a browser there, and has to hear about it.
func TestInstructionsNameTheBrowser(t *testing.T) {
	with, without := composeSoul("Ada", "", ownerInfo{}, "/data/a01"), composeSoul("Ada", "", ownerInfo{}, "")
	if strings.Contains(with, "no web browser") || !strings.Contains(with, "`browser_`") {
		t.Error("an agent with a browser isn't told")
	}
	if !strings.Contains(without, "no web browser") || strings.Contains(without, "`browser_`") {
		t.Error("an agent without a browser is promised one")
	}
	for _, tool := range browserManifest {
		if !strings.HasPrefix(tool.Name, "browser_") {
			t.Errorf("%s isn't found by the name in the instructions", tool.Name)
		}
	}
}

// The instructions promise tools by name.
func TestInstructionsNameRealTools(t *testing.T) {
	soul := composeSoul("Ada", "", ownerInfo{}, "/data/a01")
	for _, name := range []string{"set_persona", "request_secret", "send_file", "post_update", "review_create", "message_agent"} {
		if _, ok := agentTools[name]; !ok || !strings.Contains(soul, "`"+name+"`") {
			t.Errorf("%s", name)
		}
	}
}

func TestUpdatesFromTheAgent(t *testing.T) {
	s := chatServer(t, tempDir(t), held(nil))
	events, stop := s.events.subscribe()
	defer stop()
	must(t, s, "post_update", map[string]any{"title": "Rent", "text": "Paid."})
	if raw := string(<-events); !strings.Contains(raw, `"type":"update"`) {
		t.Fatal(raw)
	}
	type page struct {
		Updates []agentUpdate `json:"updates"`
		Unread  int           `json:"unread"`
	}
	got := into[page](t, request(s, "", "updates", nil), 200)
	if len(got.Updates) != 1 || got.Unread != 1 || got.Updates[0].Text != "Paid." {
		t.Fatalf("%+v", got)
	}
	if got = into[page](t, request(s, "", "updates", map[string]any{"read": true}), 200); got.Unread != 0 {
		t.Fatalf("%+v", got)
	}
	if got = into[page](t, request(s, "", "updates", map[string]any{"id": got.Updates[0].ID, "delete": true}), 200); len(got.Updates) != 0 {
		t.Fatalf("%+v", got)
	}
	if code := request(s, "", "updates", map[string]any{"id": "x", "read": true}).Code; code != 404 {
		t.Fatal(code)
	}
}

func TestRoutinesFromTheAgent(t *testing.T) {
	s := liveServer(t, tempDir(t))
	if err := s.agents.owner.set(ownerInfo{TimeZone: "America/Chicago"}); err != nil {
		t.Fatal(err)
	}
	made := must(t, s, "create_routine", map[string]any{"name": "Brief", "prompt": "Write it", "repeat": "weekly", "start": "2099-01-05T09:00", "days": []string{"Monday", "thu"}})
	if made["next_run"] != "Mon 2099-01-05 09:00" || made["time_zone"] != "America/Chicago" {
		t.Fatal(made)
	}
	id := map[string]any{"id": made["id"]}
	changed := must(t, s, "update_routine", map[string]any{"id": made["id"], "repeat": "every", "every_minutes": 30, "paused": true})
	if changed["paused"] != true || changed["every_minutes"] != 30.0 || changed["days"] != nil {
		t.Fatal(changed)
	}
	if changed = must(t, s, "update_routine", map[string]any{"id": made["id"], "paused": false}); changed["next_run"] == nil {
		t.Fatal(changed)
	}
	if list := must(t, s, "list_routines", nil); len(list["routines"].([]any)) != 1 {
		t.Fatal(list)
	}
	must(t, s, "delete_routine", id)
	for name, args := range map[string]map[string]any{
		"delete_routine": id,
		"update_routine": {"id": "x", "name": "y"},
		"create_routine": {"name": "a", "prompt": "b", "repeat": "every", "every_minutes": -1},
	} {
		if text, failed := useTool(t, s, name, args); !failed || strings.Contains(text, "problem in Azaris") {
			t.Errorf("%s: %q", name, text)
		}
	}
}

func TestScheduleSlots(t *testing.T) {
	at := func(s string) time.Time {
		when, err := time.Parse("2006-01-02 15:04", s)
		if err != nil {
			t.Fatal(err)
		}
		return when
	}
	for _, c := range []struct {
		task scheduleTask
		want []string
	}{
		{scheduleTask{Frequency: "monthly", At: at("2027-01-31 09:00")}, []string{"2027-01-31 09:00", "2027-02-28 09:00", "2027-03-31 09:00", "2027-04-30 09:00"}},
		{scheduleTask{Frequency: "weekly", At: at("2027-01-05 09:00"), Days: []int{1, 4}}, []string{"2027-01-07 09:00", "2027-01-11 09:00"}},
		{scheduleTask{Frequency: "every", Every: 45, At: at("2027-01-05 09:00")}, []string{"2027-01-05 09:00", "2027-01-05 09:45", "2027-01-05 10:30"}},
	} {
		if err := c.task.validateOptions("managed"); err != nil {
			t.Fatal(err)
		}
		now := at("2027-01-01 00:00")
		for _, want := range c.want {
			if now = c.task.nextSlot(now); !now.Equal(at(want)) {
				t.Fatalf("%s: %s, want %s", c.task.Frequency, now, want)
			}
		}
	}
	late := scheduleTask{Frequency: "every", Every: 60, At: at("2027-01-05 09:00")}
	if got := late.nextSlot(at("2027-03-01 12:20")); !got.Equal(at("2027-03-01 13:00")) {
		t.Fatal(got)
	}
	for _, bad := range []scheduleTask{{Frequency: "every", Every: 0}, {Frequency: "daily", Days: []int{1}}, {Frequency: "weekly", Days: []int{7}}, {Frequency: "daily", Every: 10}} {
		if bad.validateOptions("managed") == nil {
			t.Errorf("%+v", bad)
		}
	}
}

func TestAReviewDecisionComesBack(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	sending := make(chan bool)
	s := chatServer(t, tempDir(t), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		mu.Lock()
		asked = append(asked, prompt)
		mu.Unlock()
		if strings.Contains(prompt, "I approved") {
			<-sending
		}
		emit("ok")
		return evDone
	}))
	wait := reviewUndo
	t.Cleanup(func() { reviewUndo = wait })
	send(t, s, "", sid1, "draft it")
	settled(t, s, "", sid1)
	item := must(t, s, "review_create", map[string]any{"title": "Reply to Dana", "kind": "email", "to": "dana@example.com", "draft": "Hello"})
	id := item["id"].(string)
	s.review.change(id, func(i *reviewItem) (bool, error) { i.Chat = sid1; return true, nil })
	if _, failed := useTool(t, s, "review_sent", map[string]any{"id": id}); !failed {
		t.Fatal("a draft nobody approved can't be sent")
	}
	// The agent rewrites the draft while its owner reads the first one.
	seen := s.review.list()[0].ChangedAt
	must(t, s, "review_update", map[string]any{"id": id, "draft": "Something else"})
	for _, answer := range []map[string]any{
		{"id": id, "action": "approve"},
		{"id": id, "action": "approve", "changedAt": seen},
		{"id": id, "action": "edit", "changedAt": seen, "draft": "Hello Dana"},
	} {
		if code := request(s, "", "review", answer).Code; code != 409 {
			t.Fatalf("%v: %d", answer, code)
		}
	}
	if item := s.review.list()[0]; item.Status != reviewWaiting || item.Draft != "Something else" {
		t.Fatalf("%+v", item)
	}
	approve := func(draft string) {
		t.Helper()
		into[map[string]any](t, request(s, "", "review", map[string]any{"id": id, "action": "approve", "changedAt": s.review.list()[0].ChangedAt, "draft": draft}), 200)
	}
	// An approval can be undone until the agent hears of it.
	reviewUndo = time.Hour
	approve("Hello")
	if list := must(t, s, "review_list", map[string]any{"status": "waiting"})["drafts"].([]any); len(list) != 1 {
		t.Fatal("the agent already knows", list)
	}
	if _, failed := useTool(t, s, "review_sent", map[string]any{"id": id}); !failed {
		t.Fatal("the draft can still be taken back")
	}
	into[map[string]any](t, request(s, "", "review", map[string]any{"id": id, "action": "undo"}), 200)
	if item := s.review.list()[0]; item.Status != reviewWaiting || item.SendAt != 0 {
		t.Fatalf("%+v", item)
	}
	reviewUndo = time.Millisecond
	approve("Hello Dana")
	var last string
	eventually(t, "the agent hears", func() bool {
		mu.Lock()
		defer mu.Unlock()
		last = asked[len(asked)-1]
		return len(asked) == 2
	})
	if !strings.Contains(last, "Hello Dana") || !strings.Contains(last, "decided on a draft in Review") {
		t.Fatal(last)
	}
	if m := openChat(t, s, "", sid1).Messages[2]; m.From != "Review" {
		t.Fatalf("%+v", m)
	}
	if code := request(s, "", "review", map[string]any{"id": id, "action": "decline"}).Code; code != 409 {
		t.Fatal(code)
	}
	if code := request(s, "", "review", map[string]any{"id": id, "action": "undo"}).Code; code != 409 {
		t.Fatal(code)
	}
	// Sending failed: the owner decides again.
	must(t, s, "review_sent", map[string]any{"id": id, "failed": true, "result": "No connection."})
	sending <- true
	settled(t, s, "", sid1)
	if s.waitingReviews() != 1 || s.review.list()[0].Result != "No connection." {
		t.Fatal("a failed draft waits for its owner")
	}
	approve("Hello Dana")
	sending <- true
	settled(t, s, "", sid1)
	must(t, s, "review_sent", map[string]any{"id": id})
	if list := s.review.list(); list[0].Status != reviewSent || !list[0].Edited {
		t.Fatalf("%+v", list)
	}
}

func TestReviewAsksAboutSomeoneNew(t *testing.T) {
	s := chatServer(t, tempDir(t), scripted(func(context.Context, string, string, *activityStream, func(string) error) event { return evDone }))
	wait := reviewUndo
	t.Cleanup(func() { reviewUndo = wait })
	reviewUndo = time.Hour
	create := func(to string, thread ...string) reviewItem {
		t.Helper()
		must(t, s, "review_create", map[string]any{"title": "Re: Invoice", "kind": "email", "to": to, "draft": "Hello", "on_thread": thread})
		return s.review.list()[0]
	}
	if i := create("Dana <Dana@example.com>", "dana@example.com, me@example.com"); i.NewTo != nil {
		t.Fatal(i.NewTo)
	}
	if i := create("a new thread <sam@example.org>"); i.NewTo != nil {
		t.Fatal(i.NewTo)
	}
	i := create("Dana <dana@example.com>, sam@example.org", "Dana <dana@example.com>", "sam@example.org.uk")
	if !slices.Equal(i.NewTo, []string{"sam@example.org"}) {
		t.Fatal(i.NewTo)
	}
	approve := map[string]any{"id": i.ID, "action": "approve", "changedAt": i.ChangedAt}
	if got := request(s, "", "review", approve); got.Code != 409 || !strings.Contains(got.Body.String(), "sam@example.org") {
		t.Fatal(got.Code, got.Body)
	}
	approve["newTo"] = true
	if got := request(s, "", "review", approve); got.Code != 200 {
		t.Fatal(got.Body)
	}
}

// A decision the agent doesn't act on comes back to the owner.
func TestReviewIsGivenBack(t *testing.T) {
	wait := reviewUndo
	t.Cleanup(func() { reviewUndo = wait })
	reviewUndo = time.Millisecond
	dir := tempDir(t)
	end := make(chan event)
	s := chatServer(t, dir, scripted(func(ctx context.Context, _, _ string, _ *activityStream, _ func(string) error) event {
		select {
		case e := <-end:
			return e
		case <-ctx.Done():
			return evInterrupted
		}
	}))
	id := must(t, s, "review_create", map[string]any{"title": "Reply to Dana", "kind": "email", "draft": "Hello"})["id"].(string)
	now := func() reviewItem { return s.review.list()[0] }
	decide := func(action string) {
		t.Helper()
		into[map[string]any](t, request(s, "", "review", map[string]any{"id": id, "action": action, "changedAt": now().ChangedAt, "feedback": "Shorter"}), 200)
	}
	was := func(status, why string) {
		t.Helper()
		eventually(t, status, func() bool { i := now(); return i.Status == status && i.Result == why && i.Turn == "" })
		if s.waitingReviews() != 1 {
			t.Fatal("the owner isn't asked again")
		}
	}
	// The model's limit is reached before the agent sends it.
	decide("approve")
	end <- evError("HTTP 429: usage limit reached")
	was(reviewFailed, notSentReport)
	// It may have gone out all the same, and the agent may still say so.
	decide("changes")
	if i := now(); i.Status != reviewChanges || i.Result != "" {
		t.Fatalf("%+v", i)
	}
	end <- evError("HTTP 429: usage limit reached")
	was(reviewWaiting, notRewritten)
	// A rewrite that arrives is not touched when the turn ends.
	decide("changes")
	must(t, s, "review_update", map[string]any{"id": id, "draft": "Hi"})
	seen := now().ChangedAt
	end <- evDone
	eventually(t, "the turn ends", func() bool { s.settleReviews(); return !s.chats.summaries()[0].Running })
	if i := now(); i.ChangedAt != seen || i.Status != reviewWaiting || i.Result != "" {
		t.Fatalf("%+v", i)
	}
	// The owner stops the agent while it sends.
	decide("approve")
	eventually(t, "it is sending", func() bool { return now().Turn != "" && s.chats.pending(now().Turn) })
	s.chats.stop(now().Chat, "")
	was(reviewFailed, notSentReport)
	// The app stops before the agent hears of an approval.
	s.review.change(id, func(i *reviewItem) (bool, error) { i.Status, i.Result = reviewApproved, ""; return true, nil })
	s.sendApproved()
	was(reviewFailed, notSentReport)
	// The agent is stopped: nothing is sent, now or later.
	s.backend = &managedRuntime{stateDir: dir}
	os.WriteFile(filepath.Join(dir, "stopped"), nil, 0o600)
	decide("approve")
	was(reviewFailed, notSentOff)
	decide("changes")
	was(reviewWaiting, notRewrittenOff)
}

type testVault struct{ kept chan string }

func (testVault) ready() error { return nil }
func (v testVault) keep(_ context.Context, name, value string) (string, error) {
	v.kept <- name + "=" + value
	return "saved", nil
}

func TestASecretNeverEntersTheChat(t *testing.T) {
	release := make(chan string)
	dir := tempDir(t)
	s := chatServer(t, dir, held(release))
	vault := testVault{make(chan string, 1)}
	s.vault = vault
	send(t, s, "", sid1, "connect it")
	eventually(t, "it runs", func() bool { return openChat(t, s, "", sid1).Chat.Running })
	pending := func() (step chatStep) {
		eventually(t, "the card", func() bool {
			for _, st := range openChatSteps(t, s, sid1) {
				if st.Kind == "secret" && st.Status == "pending" {
					step = st
					return true
				}
			}
			return false
		})
		return step
	}
	said := make(chan string, 1)
	ask := func(name string) {
		text, _ := s.useTool(context.Background(), agentTools["request_secret"], json.RawMessage(`{"name":"`+name+`","reason":"To send it"}`))
		said <- text
	}
	go ask("API-KEY")
	step := pending()
	into[map[string]any](t, request(s, "", "respond", map[string]any{"id": step.ID, "answer": "hunter2hunter2"}), 200)
	if got := <-vault.kept; got != "API_KEY=hunter2hunter2" {
		t.Fatal(got)
	}
	if got := <-said; got != "saved" {
		t.Fatal(got)
	}
	go ask("OTHER")
	step = pending()
	into[map[string]any](t, request(s, "", "respond", map[string]any{"id": step.ID, "decline": true}), 200)
	if got := <-said; !strings.Contains(got, "chose not to") {
		t.Fatal(got)
	}
	release <- "Done."
	raw, _ := json.Marshal(settled(t, s, "", sid1))
	if strings.Contains(string(raw), "hunter2") || !strings.Contains(string(raw), `"answer":"Saved"`) {
		t.Fatal(string(raw))
	}
}

// openChatSteps are the steps of the running reply.
func openChatSteps(t *testing.T, s *server, chat string) []chatStep {
	t.Helper()
	s.chats.mu.Lock()
	turn := s.chats.running[chat]
	s.chats.mu.Unlock()
	if turn == nil {
		return nil
	}
	turn.mu.Lock()
	defer turn.mu.Unlock()
	return slices.Clone(turn.reply.Steps)
}

func TestAgentsAskEachOther(t *testing.T) {
	release := make(chan string)
	s := chatServer(t, tempDir(t), scripted(func(ctx context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		if strings.Contains(prompt, "slow") && !strings.Contains(prompt, "Here is my answer") {
			select {
			case text := <-release:
				emit(text)
			case <-ctx.Done():
				return evInterrupted
			}
			return evDone
		}
		emit("Heard: " + prompt)
		return evDone
	}))
	s.agents.alone = false
	s.agents.mode = "replay"
	nora := newAgent(t, s, "Nora", 201)
	s.agents.mode = "external"
	if list := must(t, s, "list_agents", nil)["agents"].([]any); len(list) != 1 || list[0].(map[string]any)["name"] != "Nora" {
		t.Fatal(list)
	}
	got := must(t, s, "message_agent", map[string]any{"agent": "nora", "message": "What is due?"})
	if answer, _ := got["answer"].(string); got["status"] != "done" || !strings.Contains(answer, "not your owner") || !strings.Contains(answer, "What is due?") {
		t.Fatal(got)
	}
	slot := s.agents.acquire(nora)
	slot.use.RUnlock()
	theirs := slot.server.chats.summaries()
	if len(theirs) != 1 || theirs[0].Source != "agent" || theirs[0].Title != "Atlas" {
		t.Fatalf("%+v", theirs)
	}

	defer func(d time.Duration) { answerWait = d }(answerWait)
	answerWait = 20 * time.Millisecond
	send(t, s, "", sid1, "slow question")
	eventually(t, "it runs", func() bool { return openChat(t, s, "", sid1).Chat.Running })
	got = must(t, s, "message_agent", map[string]any{"agent": nora, "message": "slow job", "chat_id": sid1})
	if got["status"] != "working" {
		t.Fatal(got)
	}
	release <- "One."
	release <- "Two."
	eventually(t, "the answer arrives", func() bool {
		d := openChat(t, s, "", sid1)
		return len(d.Messages) == 4 && d.Messages[2].From == "Nora" && !d.Chat.Running
	})
	if text, _ := useTool(t, s, "message_agent", map[string]any{"agent": "Zed", "message": "x"}); !strings.Contains(text, "no other agent") {
		t.Fatal(text)
	}
	// Its owner can delete an agent that another one waits for.
	must(t, s, "message_agent", map[string]any{"agent": nora, "message": "slow again"})
	s.agents.mode = "replay"
	into[map[string]any](t, request(s, "", "agents", map[string]any{"action": "delete", "id": nora}), 200)
	eventually(t, "the job ends", func() bool {
		s.tasks.mu.Lock()
		defer s.tasks.mu.Unlock()
		return s.tasks.list[len(s.tasks.list)-1].Status == "failed"
	})
}

func TestAnAgentMakesAnotherOnlyWithAYes(t *testing.T) {
	release := make(chan string)
	s := chatServer(t, tempDir(t), scripted(func(ctx context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		emit(<-release)
		return evDone
	}))
	s.agents.alone, s.agents.mode = false, "replay"
	job := map[string]any{"name": "Nora", "job": "You sort the bills."}
	if text, _ := useTool(t, s, "create_agent", job); strings.Contains(text, "id") && strings.Contains(text, "starting") {
		t.Fatal(text)
	}
	send(t, s, "", sid1, "make me one")
	eventually(t, "it runs", func() bool { return openChat(t, s, "", sid1).Chat.Running })
	said := make(chan string, 1)
	ask := func(answer string) string {
		t.Helper()
		go func() { text, _ := useTool(t, s, "create_agent", job); said <- text }()
		id := ""
		eventually(t, "the card", func() bool {
			for _, st := range openChatSteps(t, s, sid1) {
				if st.Status == "pending" && strings.Contains(st.Label, "Nora") && strings.Contains(st.Detail, "sort the bills") {
					id = st.ID
				}
			}
			return id != ""
		})
		if len(s.team().others()) != 0 {
			t.Fatal("it was made before the yes")
		}
		into[map[string]any](t, request(s, "", "respond", map[string]any{"id": id, "answer": answer}), 200)
		return <-said
	}
	if got := ask("deny"); !strings.Contains(got, "said no") || len(s.team().others()) != 0 {
		t.Fatal(got)
	}
	if got := ask("once"); !strings.Contains(got, "starting") {
		t.Fatal(got)
	}
	if list := s.team().others(); len(list) != 1 || list[0].Name != "Nora" || list[0].Job != "You sort the bills." {
		t.Fatalf("%+v", list)
	}
	if text, _ := useTool(t, s, "create_agent", job); !strings.Contains(text, "already an agent") {
		t.Fatal(text)
	}
	s.agents.alone = true
	if text, _ := useTool(t, s, "create_agent", map[string]any{"name": "Max", "job": "Help."}); !strings.Contains(text, "runs one agent") {
		t.Fatal(text)
	}
	release <- "Done."
	settled(t, s, "", sid1)
}

func TestAgentsCanNotWakeEachOtherForever(t *testing.T) {
	c := newChats(newServer(config{Port: 3210}, replayBackend{}), "")
	c.running["a"] = &turn{saved: savedTurn{queuedMessage: queuedMessage{turnOptions: turnOptions{Hops: maxHops}}}}
	if _, err := c.passOn(""); err != tooManyHops {
		t.Fatal(err)
	}
	c.running["b"] = &turn{}
	if hops, err := c.passOn("b"); err != nil || hops != 1 {
		t.Fatal(hops, err)
	}
	for range passLimit - 1 {
		if _, err := c.passOn("b"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := c.passOn("b"); err == nil {
		t.Fatal("no limit")
	}
}

func TestChatToolsReadTheOwnersChats(t *testing.T) {
	s := chatServer(t, tempDir(t), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		emit("The bakery opens at nine.")
		return evDone
	}))
	send(t, s, "", sid1, "When does it open?")
	settled(t, s, "", sid1)
	if found := must(t, s, "search_chats", map[string]any{"query": "bakery"}); !strings.Contains(found["said"].(string), sid1) {
		t.Fatal(found)
	}
	if read := must(t, s, "read_chat", map[string]any{"id": sid1}); len(read["messages"].([]any)) != 2 {
		t.Fatal(read)
	}
	made := must(t, s, "start_chat", map[string]any{"title": "Side job", "message": "Look it up"})
	d := settled(t, s, "", made["id"].(string))
	if d.Chat.Title != "Side job" || d.Messages[0].From != "Atlas" || len(d.Messages) != 2 {
		t.Fatalf("%+v", d)
	}
	if text, failed := useTool(t, s, "send_file", map[string]any{"path": "/data/a01/x"}); !failed || !strings.Contains(text, "chat_id") {
		t.Fatal(text)
	}
}
