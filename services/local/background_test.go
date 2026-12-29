package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// Nobody can answer in a channel or a routine. A risky command is refused at
// once, a question is answered with "use your judgment", and the turn goes on.
func TestBackgroundRunsNeverWaitOrApprove(t *testing.T) {
	for _, kind := range []string{"approval", "clarify"} {
		t.Run(kind, func(t *testing.T) {
			answers := make(chan map[string]any, 1)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer fixture" {
					t.Error("missing gateway auth")
				}
				switch r.URL.Path {
				case "/v1/runs":
					if !sessionIDRE.MatchString(r.Header.Get("X-Hermes-Session-Id")) {
						t.Error("missing session")
					}
					fmt.Fprintln(w, `{"run_id":"r1"}`)
				case "/v1/runs/r1/events":
					fmt.Fprintf(w, "data: {\"event\":\"%s.request\",\"command\":\"private\",\"question\":\"Which one?\",\"prompt_id\":\"p1\",\"execution_generation\":1}\n\n", kind)
					w.(http.Flusher).Flush()
					body := <-answers
					fmt.Fprintf(w, "data: {\"event\":\"run.completed\",\"output\":\"%v%v\"}\n\n", body["choice"], body["answer"])
				case "/v1/runs/r1":
					fmt.Fprintf(w, `{"pending_controls":[{"kind":%q,"prompt_id":"p1","execution_generation":1}]}`, kind)
				case "/v1/runs/r1/" + kind:
					var body map[string]any
					json.NewDecoder(r.Body).Decode(&body)
					answers <- body
					fmt.Fprintln(w, `{}`)
				default:
					http.NotFound(w, r)
				}
			}))
			defer upstream.Close()
			base, _ := url.Parse(upstream.URL)
			s := newServer(config{Port: 3210}, newHermesBackend(config{HermesBase: base, HermesKey: "fixture"}))
			out, err := s.runRoutine(t.Context(), "summarize")
			want := map[string]string{"approval": "deny<nil>", "clarify": "<nil>" + nobodyHere}[kind]
			if err != nil || out != want {
				t.Fatalf("got %q, %v", out, err)
			}
		})
	}
}

func TestRoutineRunsAreChats(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	defer s.agents.shutdown()
	other := newAgent(t, s, "Other", 201)
	body := map[string]string{"action": "create", "name": "Planning", "prompt": "summary", "frequency": "daily", "at": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}
	created := into[scheduleResponse](t, request(s, "", "schedules", body), 200)
	if strings.Contains(agentRequest(t, s, other, "schedules", nil, 200, "replay"), "Planning") {
		t.Error("routine crossed profiles")
	}
	// A settings change does not hold a routine up.
	s.workspace.edits.Lock()
	defer s.workspace.edits.Unlock()
	run := map[string]string{"action": "run", "id": created.Tasks[0].ID}
	seen := map[string]bool{}
	for i := range 2 {
		request(s, "", "schedules", run)
		var last scheduleTaskJSON
		eventually(t, "the run ends", func() bool {
			last = into[scheduleResponse](t, request(s, "", "schedules", nil), 200).Tasks[0]
			return !last.Running && len(last.Runs) == i+1
		})
		chat := last.Runs[0].ChatID
		d := openChat(t, s, "", chat)
		if seen[chat] || d.Chat.Source != "routine" || d.Chat.Title != "Planning" || !d.Chat.Unread || !strings.Contains(d.last().Text, "Planning sync") || len(d.last().Suggestions) != 0 {
			t.Fatalf("every run has a chat of its own: %+v", d.Chat)
		}
		seen[chat] = true
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.runRoutine(ctx, "summary"); err == nil {
		t.Fatal("ran after cancellation")
	}
}
