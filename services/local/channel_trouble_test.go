package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// What goes wrong in a channel, and what people must never notice of it.

// asking is an agent that runs one risky command and says what it was told.
func asking(command string) scripted {
	return func(ctx context.Context, _, _ string, a *activityStream, emit func(string) error) event {
		picked := make(chan string, 1)
		p := riskyPrompt(picked)
		p.detail = command
		a.ask(p)
		select {
		case answer := <-picked:
			a.settle("k")
			emit("You said " + answer)
			return evDone
		case <-ctx.Done():
			return evInterrupted
		}
	}
}

func TestACommandIsShownWhole(t *testing.T) {
	for _, m := range []markup{plainMarkup, whatsAppMarkup, slackMarkup} {
		if got := m.render(askText(prompt{approval: true, label: "It", detail: "# not a *heading*\n- x"}, false, false)); !strings.Contains(got, "# not a *heading*\n- x") {
			t.Fatal(got)
		}
	}
	s := chatServer(t, t.TempDir(), asking("echo start\n"+strings.Repeat("echo '<b>' # line\n", 300)+"rm -rf ~/documents"))
	f := newFakeTelegram(t)
	pairedTelegram(t, f, newChannelDesk(s))
	f.updates <- telegramSays(2, 42, "", "tidy up", "")
	first, last := f.next("")["text"].(string), f.next("")
	if !strings.Contains(first, "I need your OK first.") || !strings.Contains(first, "<pre>echo start\necho &#39;&lt;b&gt;&#39; # line\n") {
		t.Fatal(first)
	}
	if text := last["text"].(string); !strings.Contains(text, "rm -rf ~/documents</pre>") || !strings.Contains(text, "Reply yes") || last["reply_markup"] == nil {
		t.Fatal(text)
	}
	f.updates <- telegramSays(3, 42, "", "no", "")
	f.next("You said deny")
}

func TestACommandTooLongToShowIsNotApprovedUnseen(t *testing.T) {
	s := chatServer(t, t.TempDir(), asking(strings.Repeat("echo hi\n", 3000)+"rm -rf ~/documents"))
	desk, box := newChannelDesk(s), &inbox{}
	say := func(text string) func() bool {
		return desk.take(t.Context(), channelMessage{channel: "slack", key: "U1", text: text}, box.post)
	}
	go say("tidy up")()
	eventually(t, "the owner is asked", func() bool { return box.last().ask != nil })
	if said := box.last(); !strings.Contains(said.text, "too long to show here") || len(said.ask.choices) != 1 {
		t.Fatalf("%+v", said)
	}
	if say("yes")(); !strings.Contains(box.last().text, "too long to approve here") {
		t.Fatal(box.last().text)
	}
	say("no")
	eventually(t, "it was refused", func() bool { return box.last().text == "You said deny" })
}

// A request nobody got to see can't be answered.
func TestARequestThatWasNotSentIsNotAnswered(t *testing.T) {
	s := chatServer(t, t.TempDir(), asking("rm file"))
	desk := newChannelDesk(s)
	m := channelMessage{channel: "slack", key: "U1", text: "go"}
	tried := make(chan bool, 1)
	go desk.take(t.Context(), m, func(context.Context, channelReply) error { tried <- true; return errUnreachable })()
	<-tried
	eventually(t, "it is forgotten", func() bool { desk.mu.Lock(); defer desk.mu.Unlock(); return len(desk.asked) == 0 })
	if done, _ := desk.answered(t.Context(), channelMessage{channel: "slack", key: "U1", text: "yes"}); done {
		t.Fatal("approved unseen")
	}
}

func TestAYesToSomebodyElse(t *testing.T) {
	s := chatServer(t, t.TempDir(), asking("rm file"))
	f := newFakeTelegram(t)
	pairedTelegram(t, f, newChannelDesk(s))
	f.updates <- telegramSays(2, 42, telegramGroup, "tidy up", "")
	if text := f.next("")["text"].(string); !strings.Contains(text, "Reply to this message with yes") {
		t.Fatal(text)
	}
	pending := func() bool {
		s.prompts.mu.Lock()
		defer s.prompts.mu.Unlock()
		return len(s.prompts.entries) == 1
	}
	f.updates <- telegramSays(3, 42, telegramGroup, "yes", `,"reply_to_message":{"from":{"id":7,"first_name":"Kim"},"text":"Mum, pizza tonight?"}`)
	f.updates <- telegramSays(4, 42, telegramGroup, "yes", "")
	if text := f.next("")["text"].(string); !strings.Contains(text, "send it as a reply to my question") || !pending() {
		t.Fatal(text)
	}
	f.updates <- telegramSays(5, 42, telegramGroup, "yes", `,"reply_to_message":{"from":{"id":1,"username":"MockBot"},"text":"I need your OK first."}`)
	// The "yes" to Kim is a message of its own. What it asks can come first.
	for f.next("")["text"] != "You said once" {
	}
}

// hanging is a file that never arrives.
func hanging(opened chan<- bool) channelFile {
	return channelFile{name: "slow.jpg", open: func(ctx context.Context) (io.ReadCloser, error) {
		opened <- true
		<-ctx.Done()
		return nil, ctx.Err()
	}}
}

func TestASlowFileHoldsNobodyElseUp(t *testing.T) {
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		emit("heard " + prompt[strings.LastIndex(prompt, "\n")+1:])
		return evDone
	}))
	desk, box, opened := newChannelDesk(s), &inbox{}, make(chan bool, guestsAtOnce+1)
	var all sync.WaitGroup
	defer all.Wait()
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	for i := range guestsAtOnce { // as many as are answered at once
		from := fmt.Sprint(100 + i)
		all.Go(func() {
			desk.take(ctx, channelMessage{channel: "telegram", key: from, access: accessGuest, from: from, files: []channelFile{hanging(opened)}}, box.post)()
		})
		<-opened
	}
	say := func(m channelMessage) { all.Go(func() { desk.take(ctx, m, box.post)() }) }
	owner := channelMessage{channel: "telegram", key: "42", text: "/status"}
	if desk.take(ctx, owner, box.post)(); box.last().text != saidFree {
		t.Fatal(box.last().text)
	}
	owner.text = "hello"
	if desk.take(ctx, owner, box.post)(); box.last().text != "heard hello" {
		t.Fatal(box.last().text)
	}
	// The owner's own slow file: later messages wait behind it, /stop doesn't.
	slow := owner
	slow.text, slow.files = "look", []channelFile{hanging(opened)}
	say(slow)
	<-opened
	owner.text = "and?"
	say(owner)
	eventually(t, "it waits its turn", func() bool { desk.mu.Lock(); defer desk.mu.Unlock(); return len(desk.lines["telegram\n42"]) == 2 })
	owner.text = "/status"
	if desk.take(ctx, owner, box.post)(); !strings.Contains(box.last().text, "getting what you sent") {
		t.Fatal(box.last().text)
	}
	owner.text = "/stop"
	if desk.take(ctx, owner, box.post) != nil {
		t.Fatal("there was something to stop")
	}
	eventually(t, "the next one goes on", func() bool { return box.last().text == "heard and?" })
	box.mu.Lock()
	defer box.mu.Unlock()
	if said := box.said[len(box.said)-2].text; said != saidStopped {
		t.Fatal(said)
	}
}

func buzzConnect(places ...string) string {
	raw, _ := json.Marshal(places)
	return `{"action":"connect","channel":"buzz","owner":"` + buzzOwner + `","token":"` + strings.Repeat("b", 64) + `","address":"https://team.communities.buzz.xyz","places":` + string(raw) + `}`
}

// TestBuzzProcess plays the Buzz program: a file with every message, and one
// channel the agent can't read.
func TestBuzzProcess(t *testing.T) {
	if os.Getenv("CHANNEL_TEST_CHILD") != "1" {
		return
	}
	in := json.NewDecoder(os.Stdin)
	var c map[string]any
	in.Decode(&c)
	say := func(v any) { b, _ := json.Marshal(v); fmt.Println(string(b)) }
	say(map[string]any{"type": "ready"})
	hear := func(id string) {
		say(channelEvent{Type: "message", ID: id, Text: "look", Sender: buzzOwner, Place: buzzRoom, Mentioned: true,
			Files: []channelFileLink{{Name: "a.txt", URL: "https://team.communities.buzz.xyz/a"}}})
	}
	hear("a")
	for {
		var r buzzRequest
		if in.Decode(&r) != nil {
			os.Exit(0)
		}
		answer := map[string]any{"type": "answer", "id": r.ID, "event": "e" + r.ID, "data": "aGk="}
		if r.Op == "places" {
			if strings.HasPrefix((*r.Places)[len(*r.Places)-1], "9") {
				answer["code"] = "refused"
			} else {
				hear("b")
			}
		}
		say(answer)
	}
}

func TestBuzzFilesAndNewChannels(t *testing.T) {
	got := make(chan string, 9)
	agent := &testAgent{}
	agent.say = func(m channelMessage) channelReply {
		f, err := m.files[0].open(t.Context())
		if err != nil {
			t.Error(err)
			return channelReply{}
		}
		raw, _ := io.ReadAll(f)
		got <- string(raw)
		return channelReply{text: "ok"}
	}
	m := channelTestManager(t, agent, nil)
	started := 0
	m.command = func(ctx context.Context, name string) (c *exec.Cmd) {
		started++
		c = childAdapter(ctx, name)
		c.Args[1] = "-test.run=^TestBuzzProcess$"
		return c
	}
	soon := func() {
		t.Helper()
		select {
		case text := <-got:
			if text != "hi" {
				t.Fatal(text)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the file never came")
		}
	}
	const second, closed = "20000000-0000-0000-0000-000000000000", "90000000-0000-0000-0000-000000000000"
	channelRequest(t, m, buzzConnect(buzzRoom), 200)
	soon()
	// More channels, without a restart that would cut replies off.
	if said := channelRequest(t, m, buzzConnect(buzzRoom, closed), 400); !strings.Contains(said, "add the agent to that channel") {
		t.Fatal(said)
	}
	if rec, _ := loadChannel(m.dir, "buzz"); len(rec.Places) != 1 {
		t.Fatal("saved a channel it can't read")
	}
	channelRequest(t, m, buzzConnect(buzzRoom, second), 200)
	soon()
	if rec := m.session("buzz").record(); started != 1 || len(rec.Places) != 2 {
		t.Fatalf("started %d times, %v", started, rec.Places)
	}
}

func TestTelegramReplyThatFails(t *testing.T) {
	f := newFakeTelegram(t)
	real, failures := f.client(), make(chan int, 4)
	broken := &http.Client{Transport: telegramTransport(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/sendMessage") {
			select {
			case code := <-failures:
				return telegramResponse(code, `<html>Bad Gateway</html>`), nil
			default:
			}
		}
		return real.Transport.RoundTrip(r)
	})}
	first := pairedTelegram(t, f, nil)
	first.Close()
	b := newTelegramClient(t.Context(), strings.TrimSuffix(first.dir, "/"+managedStateDir), &testAgent{say: func(m channelMessage) channelReply { return channelReply{text: "to " + m.text} }}, broken)
	defer b.Close()
	failures <- 502
	f.updates <- telegramSays(2, 42, "", "one", "")
	f.next("to one") // the second try got there
	eventually(t, "the first answer is done", func() bool {
		b.mu.Lock()
		defer b.mu.Unlock()
		return len(b.active.Owed) == 0
	})
	failures <- 403
	failures <- 403
	f.updates <- telegramSays(3, 42, "", "two", "")
	eventually(t, "the card says so", func() bool { return strings.Contains(b.snapshot().Warning, "The last reply could not be sent.") })
	f.updates <- telegramSays(4, 42, "", "three", "")
	f.next("to three")
	eventually(t, "the card is fine again", func() bool { return b.snapshot().Warning == "" })
}

// People whose answer was cut off when the app stopped hear that, once.
func TestInterruptedPeopleAreTold(t *testing.T) {
	f := newFakeTelegram(t)
	block := &testAgent{}
	b := pairedTelegram(t, f, stuck{block})
	telegramRequest(t, b, 200, `{"action":"rules","people":[777],"pairingID":"`+strings.Repeat("a", 32)+`"}`)
	f.updates <- telegramSays(2, 777, "", "one", "") + "," + telegramSays(3, 777, "", "two", "")
	eventually(t, "both arrive", func() bool { return len(block.all()) == 2 })
	b.Close()
	dir := strings.TrimSuffix(b.dir, "/"+managedStateDir)
	again := newTelegramClient(context.Background(), dir, answering("fine"), f.client())
	if got := f.next(saidInterrupted); got["chat_id"] != 777.0 {
		t.Fatal(got)
	}
	f.updates <- telegramSays(4, 777, "", "one", "")
	f.next("fine")
	eventually(t, "nothing is owed", func() bool { again.mu.Lock(); defer again.mu.Unlock(); return len(again.active.Owed) == 0 })
	again.Close()
	newTelegramClient(context.Background(), dir, answering("fine"), f.client()).Close()
	if len(f.sent) != 0 {
		t.Fatal("told twice", <-f.sent)
	}
}

// stuck never finishes a reply.
type stuck struct{ *testAgent }

func (a stuck) take(ctx context.Context, m channelMessage, post channelPost) func() bool {
	a.testAgent.take(ctx, m, post)
	return func() bool { <-ctx.Done(); return false }
}

func TestOldMessages(t *testing.T) {
	var heard sync.Map
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		heard.Store("last", prompt)
		emit("ok")
		return evDone
	}))
	sent := make(chan string, 9)
	m := channelTestManager(t, newChannelDesk(s), func(r *http.Request) (*http.Response, error) {
		raw, _ := io.ReadAll(r.Body)
		if strings.Contains(string(raw), `"text"`) && !strings.Contains(string(raw), "typing") {
			sent <- string(raw)
		}
		return jsonAnswer("{}"), nil
	})
	noted := make(chan string, 1)
	m.notify = func(where, title, text string) { noted <- where + ": " + title + ": " + text }
	c := &channelSession{manager: m, ctx: t.Context(), rec: channelRecord{channelConfig: channelConfig{Channel: "whatsapp_cloud", Owner: "15550001", Token: "example-access-token", channelRules: channelRules{Anyone: true}}}}
	defer c.answers.Wait() // it writes in the test's folder
	late := channelEvent{ID: "1", Text: "Are you open?", Sender: "15559999", Name: "Sam", Place: "15559999", Private: true, at: time.Now().Add(-3 * time.Hour)}
	c.hear(late)
	<-sent
	if got, _ := heard.Load("last"); !strings.Contains(got.(string), "[Written 3 hours ago, and it only arrived now.") {
		t.Fatal(got)
	}
	late.ID, late.at, late.expired = "2", time.Now().Add(-50*time.Hour), true
	c.hear(late)
	if got := <-noted; !strings.HasPrefix(got, "updates: A WhatsApp message came too late to answer: Sam wrote this 2 days ago") || !strings.Contains(got, "Are you open?") {
		t.Fatal(got)
	}
	c.answers.Wait()
	if len(sent) != 0 || len(c.record().Owed) != 0 {
		t.Fatal("answered outside the window")
	}
}

// Texts sent while the app was off are read when it starts again.
func TestInkboxCatchesUp(t *testing.T) {
	asked := make(chan url.Values, 9)
	m := channelTestManager(t, answering("ok"), func(r *http.Request) (*http.Response, error) {
		if r.Method == "GET" {
			asked <- r.URL.Query()
			return jsonAnswer("[]"), nil
		}
		return jsonAnswer("{}"), nil
	})
	rec := channelRecord{channelConfig: channelConfig{Channel: "imessage", Owner: "+15551234567"}}
	since := func(read time.Time) time.Duration {
		if rec.Read = 0; !read.IsZero() {
			rec.Read = read.UnixMilli()
		}
		ctx, stop := context.WithCancel(t.Context())
		s := &channelSession{manager: m, ctx: ctx, rec: rec}
		defer s.answers.Wait() // it writes in the test's folder
		done := make(chan bool)
		go func() { s.pollInkbox(); close(done) }()
		q := <-asked
		eventually(t, "it notes how far it read", func() bool { return time.Now().UnixMilli()-s.record().Read < 3*time.Minute.Milliseconds() })
		stop()
		<-done
		at, err := time.Parse(time.RFC3339, q.Get("start_datetime"))
		if err != nil {
			t.Fatal(err)
		}
		return time.Since(at).Round(time.Minute)
	}
	if got := since(time.Time{}); got != 0 {
		t.Fatalf("a new connection asked for the last %v", got)
	}
	if got := since(time.Now().Add(-9 * time.Hour)); got != 9*time.Hour {
		t.Fatalf("asked for the last %v", got)
	}
	if got := since(time.Now().Add(-900 * time.Hour)); got != inkboxBack {
		t.Fatalf("asked for the last %v", got)
	}
}

func TestAskingAboutAPost(t *testing.T) {
	var heard sync.Map
	s := chatServer(t, t.TempDir(), scripted(func(ctx context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		note, _ := ctx.Value(turnNoteKey{}).(string)
		heard.Store("note", note)
		emit("ok")
		return evDone
	}))
	sent := make(chan string, 9)
	m := channelTestManager(t, newChannelDesk(s), discordFake(t, sent))
	home := "720000000000000000"
	c := &channelSession{manager: m, ctx: t.Context(), state: "connected", rec: channelRecord{channelConfig: channelConfig{Channel: "discord", Owner: "123456789012345678", Token: "example-test-token", channelRules: channelRules{Home: home, HomeName: "general"}}}}
	defer c.answers.Wait() // it writes in the test's folder
	m.active["discord"] = c
	c.done = make(chan struct{})
	close(c.done)
	c.cancel = func() {}
	s.workspace.channels = m
	if err := s.DeliverToChannel(t.Context(), "discord", "Weekly sales: 41 orders"); err != nil {
		t.Fatal(err)
	}
	<-sent
	for i, test := range []struct {
		place string
		knows bool
	}{{home, true}, {"99", false}} {
		c.hear(channelEvent{ID: fmt.Sprint(i), Text: "which was the biggest?", Sender: "123456789012345678", Place: test.place, PlaceName: "#general", Mentioned: true})
		<-sent
		if note, _ := heard.Load("note"); strings.Contains(note.(string), "41 orders") != test.knows {
			t.Fatalf("in %s the agent was told %q", test.place, note)
		}
	}
}

// A routine can send its result to any channel that reaches the owner.
func TestRoutineResultsGoToChannels(t *testing.T) {
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		emit("41 orders")
		return evDone
	}))
	if err := s.startRoutines(t.Context(), t.TempDir(), "managed"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.workspace.routines.Close)
	routine := map[string]any{"name": "Sales", "prompt": "Count the orders", "repeat": "daily", "start": "2099-01-01T09:00", "time_zone": "UTC", "channel": "discord"}
	if said, failed := useTool(t, s, "create_routine", routine); !failed || !strings.Contains(said, "Discord isn't connected") {
		t.Fatal(said)
	}
	sent := make(chan string, 9)
	s.workspace.channels = channelTestManager(t, newChannelDesk(s), discordFake(t, sent))
	c := &channelSession{manager: s.workspace.channels, ctx: t.Context(), state: "connected", rec: channelRecord{channelConfig: channelConfig{Channel: "discord", Owner: "123456789012345678", Token: "example-test-token", channelRules: channelRules{Home: "720000000000000000", HomeName: "general"}}}}
	defer c.answers.Wait() // it writes in the test's folder
	c.done, c.cancel = make(chan struct{}), func() {}
	close(c.done)
	s.workspace.channels.active["discord"] = c
	f := newFakeTelegram(t)
	s.workspace.telegram = pairedTelegram(t, f, newChannelDesk(s))
	if got := s.routineOutlets(); !slices.Equal(got, []routineOutlet{{"telegram", "Telegram"}, {"discord", "Discord, general"}}) {
		t.Fatalf("%+v", got)
	}
	run := func(id string) {
		if said, failed := useTool(t, s, "run_routine", map[string]any{"id": id}); failed {
			t.Fatal(said)
		}
	}
	id := must(t, s, "create_routine", routine)["id"].(string)
	run(id)
	if got := <-sent; !strings.HasPrefix(got, "/channels/720000000000000000/") || !strings.Contains(got, "41 orders") {
		t.Fatal(got)
	}
	schedWaitFor(t, "the run", func() bool { return !s.workspace.routines.tasksNow()[0].Running })
	must(t, s, "update_routine", map[string]any{"id": id, "channel": "telegram"})
	run(id)
	f.next("41 orders")
	// A routine tied to an account that is no longer paired stays silent.
	schedWaitFor(t, "the run", func() bool { return !s.workspace.routines.tasksNow()[0].Running })
	old := context.WithValue(t.Context(), telegramPairingContextKey{}, "stale")
	if err := s.sendResult(old, "telegram", "41 orders"); err != errTelegramUnpaired {
		t.Fatal(err)
	}
	if n := len(s.updates.list()); n != 2 {
		t.Fatalf("%d updates", n)
	}
}

// The answer to a day of texts can be longer than a page.
func TestInkboxReadsEveryPage(t *testing.T) {
	agent := answering("ok")
	m := channelTestManager(t, agent, func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" {
			return jsonAnswer("{}"), nil
		}
		from, page := 0, []inkboxMessage{}
		fmt.Sscan(r.URL.Query().Get("offset"), &from)
		for i := from; i < min(from+inkboxPage, inkboxPage+3); i++ {
			page = append(page, inkboxMessage{ID: fmt.Sprint(i), Remote: "+15551234567", Direction: map[bool]string{true: "inbound", false: "outbound"}[i > inkboxPage], Text: "hi", Conversation: "abc", Created: time.Now()})
		}
		raw, _ := json.Marshal(page)
		return jsonAnswer(string(raw)), nil
	})
	s := &channelSession{manager: m, ctx: t.Context(), rec: channelRecord{channelConfig: channelConfig{Channel: "imessage", Owner: "+15551234567", Token: "ApiKey_example"}}}
	defer s.answers.Wait() // it writes in the test's folder
	if err := s.readInbox(time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	s.answers.Wait()
	if n := len(agent.all()); n != 2 {
		t.Fatalf("heard %d", n)
	}
}

func TestFilesByIMessage(t *testing.T) {
	var sent []string
	refuse := false
	m := channelTestManager(t, answering(""), func(r *http.Request) (*http.Response, error) {
		raw, _ := io.ReadAll(r.Body)
		if strings.HasSuffix(r.URL.Path, "/media") {
			if r.Header.Get("X-API-Key") != "ApiKey_example" || !strings.Contains(string(raw), `filename=a.txt`) {
				t.Errorf("%v %s", r.Header, raw)
			}
			if refuse {
				return &http.Response{StatusCode: 400, Body: io.NopCloser(strings.NewReader("{}"))}, nil
			}
			return jsonAnswer(`{"media_url":"https://media.example.com/a.txt"}`), nil
		}
		sent = append(sent, string(raw))
		return jsonAnswer("{}"), nil
	})
	s := &channelSession{manager: m, ctx: t.Context(), rec: channelRecord{channelConfig: channelConfig{Channel: "imessage", Token: "ApiKey_example"}}}
	defer s.answers.Wait() // it writes in the test's folder
	r := channelReply{text: "Here", files: []chatFile{{Name: "a.txt", Type: "text/plain", Size: 2}, {Name: "b.mov", Size: inkboxFileLimit + 1}}}
	if err := s.postInkbox(t.Context(), destination{place: "abc"}, r); err != nil {
		t.Fatal(err)
	}
	refuse, r.files = true, r.files[:1]
	if err := s.postInkbox(t.Context(), destination{place: "abc"}, r); err != nil {
		t.Fatal(err)
	}
	want := []string{`"Here"`, `["https://media.example.com/a.txt"]`, "b.mov is too large to send here", `"Here"`, "I made a.txt. It is in this chat in Azaris."}
	if len(sent) != len(want) {
		t.Fatal(sent)
	}
	for i := range want {
		if !strings.Contains(sent[i], want[i]) {
			t.Fatal(sent[i])
		}
	}
}
