package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type prefAnswer struct {
	preferences
	Code string      `json:"code"`
	Now  preferences `json:"preferences"`
}

func TestTwoDevicesNeverOverwriteEachOther(t *testing.T) {
	dir := t.TempDir()
	open := func() *server {
		s := liveServer(t, dir)
		s.agents.preferences.open(filepath.Join(dir, managedStateDir, preferencesFile))
		return s
	}
	s := open()
	first := into[prefAnswer](t, request(s, "", "preferences", nil), 200)
	if first.Revision != 0 || first.Sections == nil || first.Favorites == nil {
		t.Fatalf("%+v", first)
	}
	desk := map[string]any{"revision": 0, "sections": []map[string]any{{"id": "a", "name": "Clients"}}, "favorites": []string{"gpt-6-sol"}}
	if got := into[prefAnswer](t, request(s, "", "preferences", desk), 200); got.Revision != 1 {
		t.Fatalf("%+v", got)
	}
	phone := map[string]any{"revision": 0, "order": []string{"default"}}
	late := into[prefAnswer](t, request(s, "", "preferences", phone), 409)
	if late.Code != "changed" || late.Now.Revision != 1 || len(late.Now.Sections) != 1 {
		t.Fatalf("the late one needs the newest copy: %+v", late)
	}
	phone["revision"], phone["sections"] = 1, late.Now.Sections
	if got := into[prefAnswer](t, request(s, "", "preferences", phone), 200); got.Revision != 2 || len(got.Sections) != 1 || len(got.Favorites) != 1 {
		t.Fatalf("%+v", got)
	}
	for _, bad := range []map[string]any{
		{"revision": 2, "sections": []map[string]any{{"id": "a", "name": " "}}},
		{"revision": 2, "sections": []map[string]any{{"id": "a", "name": "A"}, {"id": "a", "name": "B"}}},
		{"revision": 2, "favorites": []string{strings.Repeat("x", 300)}},
		{"revision": 2, "topBar": "all"},
	} {
		if got := request(s, "", "preferences", bad).Code; got != 400 {
			t.Errorf("%v: %d", bad, got)
		}
	}
	s.agents.shutdown()
	if got := into[prefAnswer](t, request(open(), "", "preferences", nil), 200); got.Revision != 2 || got.Order[0] != "default" {
		t.Fatalf("lost after a restart: %+v", got)
	}
	// A damaged file is put aside.
	path := filepath.Join(dir, managedStateDir, preferencesFile)
	os.WriteFile(path, []byte("{"), 0o600)
	if got := into[prefAnswer](t, request(open(), "", "preferences", nil), 200); got.Revision != 0 {
		t.Fatalf("%+v", got)
	}
	if _, err := os.Stat(path + ".damaged"); err != nil {
		t.Fatal(err)
	}
}

func TestReplayKeepsPreferencesInTheBrowser(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	t.Cleanup(s.agents.shutdown)
	if got := request(s, "", "preferences", nil).Code; got != 404 {
		t.Fatal(got)
	}
}

func TestTheRosterCountsWhatWaits(t *testing.T) {
	s := liveServer(t, t.TempDir())
	useTool(t, s, "post_update", map[string]any{"title": "Morning brief", "text": "**Two** things."})
	useTool(t, s, "review_create", map[string]any{"title": "Reply to Dana", "kind": "email", "draft": "Hi"})
	if got := s.agents.views()[0].agentSignals; got != (agentSignals{Updates: 1, Review: 1}) {
		t.Fatalf("%+v", got)
	}
	events, stop := s.events.subscribe()
	defer stop()
	into[map[string]any](t, request(s, "", "updates", map[string]any{"read": true}), 200)
	if got := string(<-events); !strings.Contains(got, `"unread":0`) {
		t.Fatal(got)
	}
	useTool(t, s, "post_update", map[string]any{"title": "Late", "text": "**One** more."})
	if got := string(<-events); !strings.Contains(got, `"preview":"One more."`) || !strings.Contains(got, `"unread":1`) {
		t.Fatal(got)
	}
}

func TestABrowserNeverMovesAChosenTimeZone(t *testing.T) {
	s := liveServer(t, t.TempDir())
	set := func(body map[string]any) ownerInfo {
		return into[ownerInfo](t, request(s, "", "owner", body), 200)
	}
	if got := set(map[string]any{"timeZone": "Europe/Oslo", "captured": true}); got.TimeZone != "Europe/Oslo" || got.ZoneChosen {
		t.Fatalf("%+v", got)
	}
	set(map[string]any{"timeZone": "Asia/Tokyo"})
	if got := set(map[string]any{"timeZone": "Europe/Oslo", "captured": true}); got.TimeZone != "Asia/Tokyo" || !got.ZoneChosen {
		t.Fatalf("%+v", got)
	}
	if got := set(map[string]any{"timeZone": "Europe/Oslo", "captured": true, "zoneChosen": false}); got.TimeZone != "Europe/Oslo" || got.ZoneChosen {
		t.Fatalf("%+v", got)
	}
}
