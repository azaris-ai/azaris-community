package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Approvals offer what the gateway offers, and questions with several
// answers send all of them. Both stay in the transcript.
func TestAnswersReachTheGateway(t *testing.T) {
	for _, c := range []struct {
		name, request string
		answer        any
		body          map[string]any
		saved         string
	}{
		{"session", `"event":"approval.request","command":"rm -r build","choices":["once","session","always","deny"]`, "session", map[string]any{"choice": "session"}, "session"},
		{"always", `"event":"approval.request","command":"rm -r build","choices":["once","session","always","deny"]`, "always", map[string]any{"choice": "always"}, "always"},
		{"deny", `"event":"approval.request","command":"rm -r build","choices":["once","session","always","deny"]`, "deny", map[string]any{"choice": "deny"}, "deny"},
		{"several", `"event":"clarify.request","question":"Which days?","choices":["Monday","Tuesday","Friday"],"multi_select":true`, []string{"Monday", "Friday"}, map[string]any{"answer": "Monday, Friday"}, "Monday, Friday"},
		{"own words", `"event":"clarify.request","question":"Which day?","choices":["Monday","Tuesday"]`, "Sunday", map[string]any{"answer": "Sunday"}, "Sunday"},
	} {
		t.Run(c.name, func(t *testing.T) {
			kind := "clarify"
			if strings.Contains(c.request, "approval") {
				kind = "approval"
			}
			got := make(chan map[string]any, 1)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/v1/runs":
					fmt.Fprintln(w, `{"run_id":"r1"}`)
				case "/v1/runs/r1/events":
					fmt.Fprintf(w, "data: {%s,\"prompt_id\":\"p1\",\"execution_generation\":2}\n\n", c.request)
					w.(http.Flusher).Flush()
					select {
					case body := <-got:
						raw, _ := json.Marshal(body)
						fmt.Fprintf(w, "data: {\"event\":\"message.delta\",\"delta\":%q}\n\ndata: {\"event\":\"run.completed\"}\n\n", raw)
					case <-r.Context().Done():
					}
				case "/v1/runs/r1":
					fmt.Fprintf(w, `{"pending_controls":[{"kind":%q,"prompt_id":"p1","execution_generation":2}]}`, kind)
				case "/v1/runs/r1/" + kind:
					var body map[string]any
					json.NewDecoder(r.Body).Decode(&body)
					got <- body
					fmt.Fprintln(w, `{}`)
				default:
					http.NotFound(w, r)
				}
			}))
			defer upstream.Close()
			base, _ := url.Parse(upstream.URL)
			s := newServer(config{Port: 3210}, newHermesBackend(config{HermesBase: base, HermesKey: "fixture"}))
			defer s.agents.shutdown()
			send(t, s, "", sid1, "Go")
			eventually(t, "it asks", func() bool { return openChat(t, s, "", sid1).Chat.NeedsYou })
			s.chats.mu.Lock()
			running := s.chats.running[sid1]
			s.chats.mu.Unlock()
			running.mu.Lock()
			card := running.reply.Steps[0]
			running.mu.Unlock()
			if len(card.Choices) < 2 || card.Multi != (c.name == "several") {
				t.Fatalf("card %+v", card)
			}
			into[map[string]any](t, request(s, "", "respond", map[string]any{"sessionId": sid1, "id": card.ID, "answer": c.answer}), 200)
			reply := settled(t, s, "", sid1).last()
			var body map[string]any
			json.Unmarshal([]byte(reply.Text), &body)
			for k, v := range c.body {
				if !reflect.DeepEqual(body[k], v) {
					t.Errorf("gateway got %v", body)
				}
			}
			if st := reply.Steps[0]; st.Status != "answered" || st.Answer != c.saved {
				t.Errorf("transcript %+v", st)
			}
		})
	}
}

// Settings may change while the agent works. They take effect when it rests.
func TestSettingsWaitForTheAgentToFinish(t *testing.T) {
	m := newTestManaged(t, t.TempDir(), nil)
	save := func(model string) (int, map[string]any) {
		return setupReq(t, m, http.MethodPost, `{"provider":"openai","model":"`+model+`","apiKey":"`+testKey+`"}`)
	}
	save("gpt-5")
	waitConnected(t, m)
	running := func() string {
		return readConfig(t, m)["model"].(map[string]any)["default"].(string)
	}
	if !m.beginTurn(t.Context(), 5*time.Second) || !m.beginTurn(t.Context(), 5*time.Second) {
		t.Fatal("two chats could not work at once")
	}
	if code, st := save("gpt-5-mini"); code != 200 || st["model"] != "gpt-5-mini" || st["pending"] != true {
		t.Fatalf("refused while working: %d %v", code, st)
	}
	if running() != "gpt-5" || !m.Connected(t.Context()) {
		t.Fatal("the running replies lost their gateway")
	}
	m.endTurn()
	time.Sleep(100 * time.Millisecond)
	if running() != "gpt-5" {
		t.Fatal("one reply still runs")
	}
	m.endTurn()
	eventually(t, "the new model", func() bool { return !m.isPending() && running() == "gpt-5-mini" })
	waitConnected(t, m)
	if _, st := setupReq(t, m, http.MethodGet, ""); st["pending"] == true {
		t.Fatalf("still pending: %v", st)
	}
}

func TestDeletingABusyAgent(t *testing.T) {
	s := chatServer(t, t.TempDir(), held(make(chan string)))
	s.agents.alone = false
	other := newAgent2(t, s, "Busy")
	send(t, s, other, sid1, "one")
	send(t, s, other, sid1, "two")
	eventually(t, "it runs", func() bool { return openChat(t, s, other, sid1).Chat.Running })
	into[map[string]any](t, request(s, "", "agents", map[string]any{"action": "delete", "id": other}), 200)
	if code := request(s, other, "chats", nil).Code; code != 404 {
		t.Fatalf("the agent is still there: %d", code)
	}
}

// The app restarts while the agent waits for a yes. The question must come
// back with buttons that work.
func TestAnApprovalSurvivesARestart(t *testing.T) {
	answered := make(chan string, 1)
	var early atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/runs":
			fmt.Fprintln(w, `{"run_id":"r1"}`)
		case "/v1/runs/r1/events":
			fmt.Fprint(w, `data: {"event":"message.delta","delta":"Cleaning up.","seq":1}`+"\n\n"+
				`data: {"event":"approval.request","command":"rm -r build","prompt_id":"p1","execution_generation":2,"seq":2}`+"\n\n")
			w.(http.Flusher).Flush()
			select {
			case choice := <-answered:
				fmt.Fprintf(w, "data: {\"event\":\"message.delta\",\"delta\":\" You said %s.\",\"seq\":3}\n\ndata: {\"event\":\"run.completed\",\"seq\":4}\n\n", choice)
			case <-r.Context().Done():
			}
		case "/v1/runs/r1":
			if early.Add(-1) == 0 { // the gateway is briefly out of reach
				w.WriteHeader(502)
				return
			}
			fmt.Fprint(w, `{"status":"waiting_for_approval","pending_controls":[{"kind":"approval","prompt_id":"p1","execution_generation":2}]}`)
		case "/v1/runs/r1/approval":
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			answered <- fmt.Sprint(body["choice"])
			fmt.Fprintln(w, `{}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	base, _ := url.Parse(upstream.URL)
	dir := t.TempDir()
	backend := newHermesBackend(config{HermesBase: base, HermesKey: "fixture"})
	needsYou := func(s *server) func() bool {
		return func() bool { return openChat(t, s, "", sid1).Chat.NeedsYou }
	}
	s := chatServer(t, dir, backend)
	send(t, s, "", sid1, "Clean up")
	eventually(t, "it asks", needsYou(s))
	s.agents.shutdown()

	early.Store(1)
	s = chatServer(t, dir, backend)
	eventually(t, "it asks again", needsYou(s))
	s.chats.mu.Lock()
	running := s.chats.running[sid1]
	s.chats.mu.Unlock()
	running.mu.Lock()
	steps := running.reply.Steps
	running.mu.Unlock()
	if len(steps) != 1 {
		t.Fatalf("steps %+v", steps)
	}
	into[map[string]any](t, request(s, "", "respond", map[string]any{"sessionId": sid1, "id": steps[0].ID, "answer": "once"}), 200)
	if m := settled(t, s, "", sid1).last(); m.Text != "Cleaning up. You said once." || m.Steps[0].Status != "answered" {
		t.Fatalf("reply %+v", m)
	}
}

// A deletion that is refused leaves the agent as it was, and nobody else
// waits for it.
func TestARefusedDeletionChangesNothing(t *testing.T) {
	letGo := make(chan struct{})
	stop := sync.OnceFunc(func() { close(letGo) })
	defer stop()
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		emit("Reply to " + prompt)
		if prompt == "one" {
			<-letGo // slow to stop
		}
		return evDone
	}))
	s.agents.alone = false
	other := newAgent2(t, s, "Busy")
	send(t, s, other, sid1, "one")
	send(t, s, other, sid1, "two")
	remove := func() int {
		return request(s, "", "agents", map[string]any{"action": "delete", "id": other}).Code
	}
	defer func(d time.Duration) { deleteWait = d }(deleteWait)
	deleteWait = 500 * time.Millisecond

	// A request that still holds the agent, like a long download, does not
	// even stop its work.
	slot := s.agents.acquire(other)
	if code := remove(); code != 409 {
		t.Fatalf("deleted an agent in use: %d", code)
	}
	slot.use.RUnlock()
	if d := openChat(t, s, other, sid1); !d.Chat.Running || slot.server.chats.running[sid1].wasStopped() {
		t.Fatalf("the reply was stopped: %+v", d)
	}

	refused := make(chan int, 1)
	go func() { refused <- remove() }()
	eventually(t, "the deletion waits", func() bool {
		slot.server.chats.mu.Lock()
		defer slot.server.chats.mu.Unlock()
		return slot.server.chats.running[sid1].wasStopped()
	})
	began := time.Now()
	into[map[string]any](t, request(s, "", "chats", nil), 200)
	if took := time.Since(began); took > 200*time.Millisecond {
		t.Fatalf("another agent waited %v", took)
	}
	if code := remove(); code != 409 {
		t.Fatalf("deleted twice: %d", code)
	}
	if code := <-refused; code != 409 {
		t.Fatalf("a busy agent: %d", code)
	}
	if d := openChat(t, s, other, sid1); len(d.Queue) != 1 {
		t.Fatalf("the queued message is gone: %+v", d)
	}
	stop()
	if m := settled(t, s, other, sid1).last(); !strings.HasSuffix(m.Text, "two") {
		t.Fatalf("the queued message did not run: %+v", m)
	}
	if code := remove(); code != 200 {
		t.Fatalf("at rest: %d", code)
	}
}
