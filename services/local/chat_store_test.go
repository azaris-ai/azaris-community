package main

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func testStore(t *testing.T, dir string) *chatStore {
	t.Helper()
	s, err := openChatStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func addChat(t *testing.T, s *chatStore, id string, texts ...string) *chatRecord {
	t.Helper()
	c := &chatRecord{chatSummary: chatSummary{ID: id, Source: chatSourceWeb}}
	s.chats[id] = c
	for i, text := range texts {
		m := chatMessage{ID: fmt.Sprintf("%s%012d", id[:24], i+1), Role: []string{"user", "assistant"}[i%2], At: int64(1000 + i), Text: text}
		if err := s.add(c, m); err != nil {
			t.Fatal(err)
		}
		c.seen(m)
	}
	if err := s.save(c); err != nil {
		t.Fatal(err)
	}
	return c
}

func texts(msgs []chatMessage) string {
	var out []string
	for _, m := range msgs {
		out = append(out, m.Text)
	}
	return strings.Join(out, "|")
}

func TestChatStoreSurvivesCutOffWrites(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	addChat(t, s, sid1, "Plan the picnic", "Sure")
	addChat(t, s, sid2, "Second chat")
	if mode(t, s.path(sid1, "json")) != 0o600 || mode(t, s.path(sid1, "jsonl")) != 0o600 {
		t.Fatal("chats must be private")
	}
	// Power went away halfway through a line, and one summary is garbage.
	f, _ := os.OpenFile(s.path(sid1, "jsonl"), os.O_APPEND|os.O_WRONLY, 0)
	f.WriteString(`{"id":"half","role":"assistant","te`)
	f.Close()
	os.WriteFile(s.path(sid2, "json"), []byte("{"), 0o600)

	s = testStore(t, dir)
	msgs, more, err := s.page(sid1, "", chatPage)
	if err != nil || more || texts(msgs) != "Plan the picnic|Sure" {
		t.Fatalf("got %q %v", texts(msgs), err)
	}
	if c := s.chats[sid2]; c == nil || c.Title != "Second chat" {
		t.Fatalf("summary not rebuilt: %+v", c)
	}
	// What comes next must not join the torn line.
	if err := s.add(s.chats[sid1], chatMessage{ID: "next", Role: "user", Text: "Next"}); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	if msgs, _, _ = s.page(sid1, "", chatPage); texts(msgs) != "Plan the picnic|Sure|Next" {
		t.Fatalf("after another write: %q", texts(msgs))
	}
}

func TestChatStorePages(t *testing.T) {
	s := testStore(t, t.TempDir())
	var all []string
	for i := range 130 {
		all = append(all, fmt.Sprint("m", i))
	}
	c := addChat(t, s, sid1, all...)
	var got []string
	before := ""
	for pages := 1; ; pages++ {
		msgs, more, err := s.page(sid1, before, chatPage)
		if err != nil {
			t.Fatal(err)
		}
		got = append(strings.Split(texts(msgs), "|"), got...)
		if !more {
			if pages != 3 {
				t.Fatalf("%d pages", pages)
			}
			break
		}
		before = msgs[0].ID
	}
	if !slices.Equal(got, all) {
		t.Fatal("paging lost or repeated messages")
	}
	// A message saved again replaces the first copy in place.
	m, _, _ := s.page(sid1, "", 1)
	m[0].Text = "edited"
	if err := s.add(c, m[0]); err != nil {
		t.Fatal(err)
	}
	if again, _, _ := s.page(sid1, "", 1); len(c.index) != 130 || again[0].Text != "edited" {
		t.Fatal("repeated ID")
	}
	if _, _, err := s.page(sid1, "missing", 1); err == nil {
		t.Fatal("unknown message accepted")
	}
}

func TestChatStoreFinishesADelete(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	c := addChat(t, s, sid1, "Private")
	c.Deleted = true // the app died right after marking it
	if err := s.save(c); err != nil {
		t.Fatal(err)
	}
	if s = testStore(t, dir); len(s.chats) != 0 {
		t.Fatal("half a chat came back")
	}
	left, _ := filepath.Glob(filepath.Join(dir, sid1+".*"))
	if len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
	c = addChat(t, s, sid2, "Other")
	if err := s.remove(c); err != nil {
		t.Fatal(err)
	}
	if s = testStore(t, dir); !s.wasDeleted(sid2) || len(s.chats) != 0 {
		t.Fatal("deleted chat forgotten")
	}
}

func TestChatTitles(t *testing.T) {
	for in, want := range map[string]string{
		"\n  Hello   there \nmore": "Hello there",
		"Could you please compare the three quotes we got for the new roof and tell me": "Could you please compare the three quotes we got for the…",
	} {
		if got := firstTitle(in); got != want {
			t.Errorf("firstTitle(%q) = %q", in, got)
		}
	}
	for in, want := range map[string]string{`"Roof Quote Comparison."`: "Roof Quote Comparison", "Title: Trip plans\nextra": "Trip plans", "  ": ""} {
		if got, ok := cleanTitle(in); got != want || ok != (want != "") {
			t.Errorf("cleanTitle(%q) = %q", in, got)
		}
	}
}
