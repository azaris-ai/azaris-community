package main

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestReadRemovals(t *testing.T) {
	facts := []conclusion{}
	for i := range 12 {
		facts = append(facts, conclusion{ID: fmt.Sprint("f", i+1), Content: "Sam sees the dentist on December 1", CreatedAt: fmt.Sprintf("2026-12-%02dT08:00:00Z", i+1)})
	}
	facts[9].Content = "owner-1a2b3c4d5e6f wants to open a shop"
	for name, c := range map[string]struct {
		reply string
		want  []string
		bad   bool
	}{
		"each reason":                  {reply: "```json\n" + `{"remove":[{"fact":3,"why":"repeat","of":9},{"fact":5,"why":"replaced","of":11},{"fact":2,"why":"past"}]}` + "\n```", want: []string{"f2", "f3", "f5"}},
		"nothing":                      {reply: `{"remove":[]}`},
		"a newer repeat":               {reply: `{"remove":[{"fact":9,"why":"repeat","of":3}]}`, want: []string{"f9"}},
		"replaced by an older one":     {reply: `{"remove":[{"fact":9,"why":"replaced","of":3}]}`},
		"no fact that stays":           {reply: `{"remove":[{"fact":3,"why":"repeat"},{"fact":4,"why":"repeat","of":40},{"fact":5,"why":"repeat","of":5}]}`},
		"facts that repeat each other": {reply: `{"remove":[{"fact":3,"why":"repeat","of":9},{"fact":9,"why":"repeat","of":3}]}`},
		"a repeat of a repeat":         {reply: `{"remove":[{"fact":3,"why":"repeat","of":4},{"fact":4,"why":"repeat","of":5}]}`, want: []string{"f3", "f4"}},
		"another reason":               {reply: `{"remove":[{"fact":3,"why":"boring"},{"fact":99,"why":"past"},{"fact":0,"why":"past"}]}`},
		"a goal":                       {reply: `{"remove":[{"fact":10,"why":"past"}]}`},
		"over today":                   {reply: `{"remove":[{"fact":12,"why":"past"}]}`},
		"too much is over":             {reply: `{"remove":[{"fact":1,"why":"past"},{"fact":2,"why":"past"},{"fact":3,"why":"past"},{"fact":4,"why":"past"},{"fact":5,"why":"repeat","of":6}]}`, want: []string{"f5"}},
		"more than half": {bad: true, reply: `{"remove":[{"fact":1,"why":"repeat","of":12},{"fact":2,"why":"repeat","of":12},{"fact":3,"why":"repeat","of":12},{"fact":4,"why":"repeat","of":12},` +
			`{"fact":5,"why":"repeat","of":12},{"fact":6,"why":"repeat","of":12},{"fact":7,"why":"repeat","of":12}]}`},
		"words":         {reply: "All fine!", bad: true},
		"another shape": {reply: `{"explicit":[]}`, bad: true},
	} {
		got, ok := readRemovals(c.reply, facts, "2026-12-12")
		if ok == c.bad || !slices.Equal(got, c.want) {
			t.Errorf("%s: %v %v", name, got, ok)
		}
	}
}

func TestTheNightlyCleanUpOnlyRemoves(t *testing.T) {
	f := newFakeHoncho(t)
	asked, answer := []string{}, `{"remove":[{"fact":1,"why":"repeat","of":4}]}`
	end := evDone
	s := learningServer(t, f, scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		asked = append(asked, prompt)
		emit(answer)
		return end
	}))
	l, me := s.agents.learned, peerOf(s.id)
	owner := l.saved.Workspace
	for i := range cleanAfter - 1 {
		f.learn(owner, "", fmt.Sprintf("%s fact %d", owner, i))
	}
	clean := func(questions int) {
		t.Helper()
		asked = nil
		l.clean(t.Context())
		if len(asked) != questions {
			t.Fatalf("%d questions, want %d: %q", len(asked), questions, asked)
		}
	}
	clean(0) // the app has only just started
	l.heardAt = time.Now().Add(-2 * cleanQuiet)
	clean(0) // too little is new
	f.learn(owner, "", owner+" fact 0, again")
	l.hear(heardTurn{Agent: s.id, Chat: "c", At: nowMs(), Said: "I'm still here."})
	clean(0)
	l.heardAt = time.Now().Add(-2 * cleanQuiet)

	end = appError("failed", "no")
	clean(1)
	end = evDone
	clean(0) // and not again at once
	l.cleanNext = time.Time{}
	if len(f.contents(owner)) != cleanAfter {
		t.Fatal("removed without an answer")
	}
	clean(1)
	if !strings.Contains(asked[0], "\n1. (2026-12-01) Sam fact 0\n") || strings.Contains(asked[0], owner) {
		t.Fatal(asked[0])
	}
	if got := f.contents(owner); len(got) != cleanAfter-1 || strings.HasSuffix(got[0], "fact 0") {
		t.Fatal(got)
	}
	clean(0) // once a night

	// What one agent was told about itself is a list of its own.
	for i := range cleanAfter {
		f.learn(me, "", fmt.Sprintf("%s wants %s to do %d", owner, me, i))
	}
	answer = "Sure, all tidy!"
	clean(1)
	if len(f.contents(me)) != cleanAfter {
		t.Fatal("removed on words")
	}
	l.saved.Cleaned = nil
	l.turn(false)
	clean(0)
	l.turn(true)
	if l.clear(); l.saved.Cleaned != nil {
		t.Fatal("a new memory starts as cleaned")
	}
}
