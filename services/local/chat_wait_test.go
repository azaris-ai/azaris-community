package main

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestWhenALimitedReplyIsTriedAgain(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	for text, want := range map[string]time.Duration{
		`429 {"type":"usage_limit_reached","resets_at":1700007200,"resets_in_seconds":7200}`: 2*time.Hour + limitGrace,
		`usage limit reached, "resets_in_seconds": 90`:                                       90*time.Second + limitGrace,
		"Claude AI usage limit reached|1700000600":                                           10*time.Minute + limitGrace,
		"You hit your limit. Try again in 1 day, 3 hours and 5 minutes.":                     27*time.Hour + 5*time.Minute + limitGrace,
		"The limit resets at 2023-11-14T22:43:20Z":                                           30*time.Minute + limitGrace,
		"rate limit, retry-after: 30":                                                        30*time.Second + limitGrace,
		"Your usage limit resets at 6:28 PM":                                                 2 * time.Minute, // whose 6:28?
		`usage limit "resets_at": 1699999999`:                                                2 * time.Minute, // passed already
	} {
		if got := nextTry(text, now, 0).Sub(now); got != want {
			t.Errorf("%s: %v, want %v", text, got, want)
		}
	}
	if got := nextTry("usage limit", now, 3).Sub(now); got != 16*time.Minute {
		t.Errorf("fourth try: %v", got)
	}
	if got := nextTry("usage limit", now, 15).Sub(now); got != time.Hour {
		t.Errorf("last try: %v", got)
	}
}

// limitedBy refuses replies with these words, and answers once they run out.
func limitedBy(asked *atomic.Int32, refusals ...string) scripted {
	return func(ctx context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		n := int(asked.Add(1))
		if n <= len(refusals) {
			return event{Type: "error", Message: refusals[n-1]}
		}
		emit("Here it is.")
		return evDone
	}
}

func TestAReplyGoesOnWhenTheLimitResets(t *testing.T) {
	limitGrace = 0
	defer func() { limitGrace = time.Minute }()
	var asked atomic.Int32
	dir := t.TempDir()
	const soon, later = `The usage limit has been reached "resets_in_seconds": 1`, `The usage limit has been reached "resets_in_seconds": 2`
	s := chatServer(t, dir, limitedBy(&asked, later))
	m := say(t, s, sid1, "Write it")
	d := openChat(t, s, "", sid1)
	if m.Error == nil || m.Error.Code != "subscription_limit" || d.Chat.ContinuesAt <= nowMs() || d.Chat.Running {
		t.Fatalf("refused: %+v %+v", m, d.Chat)
	}
	// The app stops and starts during the wait, and the next try is early.
	s.chats.close()
	s = chatServer(t, dir, limitedBy(&asked, "", soon))
	if at := openChat(t, s, "", sid1).Chat.ContinuesAt; at != d.Chat.ContinuesAt {
		t.Fatalf("the wait was lost: %d", at)
	}
	eventually(t, "the reply", func() bool { return openChat(t, s, "", sid1).last().Text == "Here it is." })
	d = openChat(t, s, "", sid1)
	if got := texts(d.Messages); got != "Write it||"+limitResetNotice+"|Here it is." || d.Chat.ContinuesAt != 0 || asked.Load() != 3 {
		t.Fatalf("after %d tries: %s %+v", asked.Load(), got, d.Chat)
	}
}

func TestALimitWaitIsCalledOff(t *testing.T) {
	var asked atomic.Int32
	const words = `The usage limit has been reached "resets_in_seconds": 600`
	s := chatServer(t, t.TempDir(), limitedBy(&asked, words, words, "The usage limit has been reached. Try again in 3 days.", "insufficient_quota"))
	waiting := func() bool { return openChat(t, s, "", sid1).Chat.ContinuesAt != 0 }
	say(t, s, sid1, "one")
	if !waiting() {
		t.Fatal("no wait")
	}
	if got := into[map[string]bool](t, request(s, "", "chat/stop", map[string]any{"sessionId": sid1}), 200); !got["stopped"] || waiting() {
		t.Fatalf("Cancel: %v", got)
	}
	say(t, s, sid1, "two")
	if !waiting() {
		t.Fatal("no second wait")
	}
	// A new message takes its place. A weekly limit and an empty account
	// are not waited for.
	for _, text := range []string{"three", "four"} {
		if m := say(t, s, sid1, text); m.Error == nil || waiting() {
			t.Fatalf("%s: %+v", text, m)
		}
	}
	if m := say(t, s, sid1, "five"); !strings.Contains(m.Text, "Here it is.") {
		t.Fatalf("%+v", m)
	}
}

// The next visit asks for a greeting again, so its chat never waits.
func TestARefusedGreetingDoesNotWait(t *testing.T) {
	var asked atomic.Int32
	s := chatServer(t, t.TempDir(), limitedBy(&asked, `The usage limit has been reached "resets_in_seconds": 600`))
	s.chats.mu.Lock()
	rec := &chatRecord{chatSummary: chatSummary{ID: sid1, Source: "web"}, Greeting: newUUID()}
	err := s.chats.begin(rec, queuedMessage{ID: rec.Greeting, Text: "Say hi", At: nowMs(), turnOptions: turnOptions{Greeting: true}}, false)
	s.chats.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the refusal", func() bool { return !openChat(t, s, "", sid1).Chat.Running })
	if d := openChat(t, s, "", sid1); d.last().Error == nil || d.Chat.ContinuesAt != 0 || len(d.Messages) != 1 {
		t.Fatalf("%+v %+v", d.Chat, d.Messages)
	}
}
