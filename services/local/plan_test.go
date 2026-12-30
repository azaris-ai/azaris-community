package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestTheTaskListIsOneStepThatChanges(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/runs":
			w.Write([]byte(`{"run_id":"r1"}`))
		case r.URL.Path == "/v1/runs/r1/events":
			for _, line := range []string{
				`{"event":"plan.updated","plan":[]}`, // nothing to clear yet
				`{"event":"message.delta","delta":"First the prices."}`,
				`{"event":"plan.updated","plan":[{"text":"Compare\n the prices","status":"in_progress"},{"text":"Write it up","status":"pending"}]}`,
				`{"event":"plan.updated","plan":[{"text":"Compare the prices","status":"completed"},{"text":"Write it up","status":"in_progress"}]}`,
				`{"event":"run.completed","output":"Buy the first."}`,
			} {
				w.Write([]byte("data: " + line + "\n\n"))
			}
		case strings.HasSuffix(r.URL.Path, "/messages"):
			w.Write([]byte(`{"data":[]}`))
		default:
			w.Write([]byte(`{}`))
		}
	}))
	defer upstream.Close()
	base, _ := url.Parse(upstream.URL)
	s := newServer(config{Port: 3210}, newHermesBackend(config{HermesBase: base, HermesKey: "fixture"}))
	defer s.agents.shutdown()
	m := say(t, s, sid1, "Which one?")
	if len(m.Steps) != 1 {
		t.Fatalf("steps: %+v", m.Steps)
	}
	raw, _ := json.Marshal(m.Steps[0].Plan)
	if st := m.Steps[0]; st.Kind != "plan" || st.Status != "done" || st.Pos != len("First the prices.") ||
		string(raw) != `[{"text":"Compare the prices","status":"completed"},{"text":"Write it up","status":"in_progress"}]` {
		t.Fatalf("step: %+v", st)
	}
}

// The page keeps what a step had before, so a cleared list has to be said.
func TestAClearedTaskListIsSent(t *testing.T) {
	cleared, _ := json.Marshal(chatStep{Kind: "plan", Plan: []planItem{}})
	other, _ := json.Marshal(chatStep{Kind: "tool"})
	if !strings.Contains(string(cleared), `"plan":[]`) || strings.Contains(string(other), `"plan":`) {
		t.Fatalf("%s %s", cleared, other)
	}
}
