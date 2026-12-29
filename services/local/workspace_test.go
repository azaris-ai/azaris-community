package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func (h *harness) api(path, method string, v any) *http.Response {
	h.t.Helper()
	data, _ := json.Marshal(v)
	req, err := http.NewRequest(method, h.ts.URL+"/api/"+path, strings.NewReader(string(data)))
	if err != nil {
		h.t.Fatal(err)
	}
	req.Header.Set("Origin", h.origin)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	return resp
}
func TestManagedProfile(t *testing.T) {
	home := t.TempDir()
	restarts, saves := 0, 0
	h := newHarness(t, config{}, replayBackend{})
	h.srv.workspace.files = newProfileStore(home, "managed", func() error { restarts++; return nil })
	h.srv.workspace.files.saved = func() { saves++ }
	resp := h.api("files", "GET", nil)
	var res struct {
		Files []profileDocument `json:"files"`
	}
	if json.NewDecoder(resp.Body).Decode(&res) != nil || len(res.Files) != 4 {
		t.Fatal("expected four files")
	}
	resp.Body.Close()
	for i, file := range res.Files {
		body := map[string]string{"mode": "managed", "file": file.File, "revision": file.Revision, "content": "updated"}
		for _, want := range []int{200, 409} {
			r := h.api("files", "POST", body)
			r.Body.Close()
			if r.StatusCode != want {
				t.Fatalf("file %d HTTP %d want %d", i, r.StatusCode, want)
			}
		}
		data, err := os.ReadFile(filepath.Join(home, profilePaths[file.File]))
		if err != nil || string(data) != "updated" {
			t.Fatal("didn't persist edits", err)
		}
	}
	if restarts != 0 || saves != 4 {
		t.Fatal("saving must leave the agent running, and tell it to read its files again at the next start")
	}
	for _, name := range []string{"config.yaml", "../settings.json", "/etc/hosts", "memories/../config.yaml", "memories/.hidden.md", "skills/SKILL.md", "skills/../SKILL.md", "skills/a/run.sh", "skills/.hub/x/SKILL.md", "skills/reference-documents/SKILL.md"} {
		r := h.api("files", "POST", map[string]string{"mode": "managed", "file": name})
		r.Body.Close()
		if r.StatusCode != 400 {
			t.Fatal("invalid file allowed")
		}
	}
	if err := os.WriteFile(filepath.Join(home, "config.yaml"), []byte("PRIVATE"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(home, "SOUL.md")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("config.yaml", filepath.Join(home, "SOUL.md")); err != nil {
		t.Fatal(err)
	}
	r := h.api("files", "GET", nil)
	data, _ := io.ReadAll(r.Body)
	r.Body.Close()
	if r.StatusCode == 200 || strings.Contains(string(data), "PRIVATE") {
		t.Fatal("read link")
	}
}

func TestProfileHistory(t *testing.T) {
	home := t.TempDir()
	h := newHarness(t, config{}, replayBackend{})
	h.srv.workspace.files = newProfileStore(home, "managed", nil)
	if err := os.WriteFile(filepath.Join(home, "SOUL.md"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	type doc struct{ File, Revision, Content string }
	current := func(file string) doc {
		r := h.api("files", "GET", nil)
		defer r.Body.Close()
		var res struct{ Files []doc }
		json.NewDecoder(r.Body).Decode(&res)
		for _, d := range res.Files {
			if d.File == file {
				return d
			}
		}
		t.Fatal("missing", file)
		return doc{}
	}
	save := func(file, text string) {
		d := current(file)
		r := h.api("files", "POST", map[string]string{"mode": "managed", "file": file, "revision": d.Revision, "content": text})
		r.Body.Close()
		if r.StatusCode != 200 {
			t.Fatal("save", r.StatusCode)
		}
	}
	type rev struct{ ID, Source, Content string }
	history := func(file string) []rev {
		r := h.api("files?history="+file, "GET", nil)
		defer r.Body.Close()
		var res struct{ Revisions []rev }
		if r.StatusCode != 200 || json.NewDecoder(r.Body).Decode(&res) != nil {
			t.Fatal("history", r.StatusCode)
		}
		return res.Revisions
	}
	save("SOUL.md", "first edit")
	// The agent rewrites the file between saves; the next save keeps that too.
	os.WriteFile(filepath.Join(home, "SOUL.md"), []byte("agent edit"), 0600)
	save("SOUL.md", "second edit")
	got := history("SOUL.md")
	want := []string{"second edit/you", "agent edit/agent", "first edit/you", "original/system"}
	if len(got) != len(want) {
		t.Fatalf("got %d revisions", len(got))
	}
	for i, r := range got {
		resp := h.api("files?history=SOUL.md&revision="+url.QueryEscape(r.ID), "GET", nil)
		var full rev
		json.NewDecoder(resp.Body).Decode(&full)
		resp.Body.Close()
		if full.Content+"/"+full.Source != want[i] {
			t.Fatalf("revision %d = %q/%q", i, full.Content, full.Source)
		}
	}
	// A version from before this wording, and going back to it at once.
	old := strings.Repeat("0", 19) + "7-outside"
	os.WriteFile(filepath.Join(home, historyRoot, "soul", old+".md"), []byte("from an older release"), 0600)
	if got := history("SOUL.md"); len(got) != 5 || got[4].Source != "agent" {
		t.Fatalf("lost the older history: %+v", got)
	}
	back := h.api("files", "POST", map[string]string{"file": "SOUL.md", "restore": old})
	back.Body.Close()
	if back.StatusCode != 200 || current("SOUL.md").Content != "from an older release" || len(history("SOUL.md")) != 6 {
		t.Fatal("not restored", back.StatusCode)
	}
	if len(history("MEMORY.md")) != 0 || len(history("HERMES.md")) != 0 {
		t.Fatal("history crossed files")
	}
	save("HERMES.md", "Always copy Sam.")
	if data, _ := os.ReadFile(filepath.Join(home, "HERMES.md")); string(data) != "Always copy Sam." {
		t.Fatal("instructions not written to HERMES_HOME")
	}
	for _, q := range []string{"history=config.yaml", "history=../x", "history=SOUL.md&revision=../../settings", "history=SOUL.md&revision=" + strings.Repeat("9", 20) + "-you"} {
		r := h.api("files?"+q, "GET", nil)
		r.Body.Close()
		if r.StatusCode == 200 {
			t.Fatal("served", q)
		}
	}
	// A linked history folder is refused rather than followed.
	os.WriteFile(filepath.Join(home, "config.yaml"), []byte("PRIVATE"), 0600)
	os.RemoveAll(filepath.Join(home, historyRoot, "memory"))
	os.MkdirAll(filepath.Join(home, historyRoot), 0700)
	os.Symlink(home, filepath.Join(home, historyRoot, "memory"))
	r := h.api("files?history=MEMORY.md", "GET", nil)
	data, _ := io.ReadAll(r.Body)
	r.Body.Close()
	if r.StatusCode == 200 || strings.Contains(string(data), "PRIVATE") {
		t.Fatal("followed a linked history folder")
	}
}

func TestProfileHistoryPrunes(t *testing.T) {
	p := newProfileStore(t.TempDir(), "managed", nil)
	for i := range historyLimit + 5 {
		if err := p.record("SOUL.md", fmt.Sprint("v", i), "you"); err != nil {
			t.Fatal(err)
		}
	}
	list, _ := p.revisions("SOUL.md")
	if len(list) != historyLimit {
		t.Fatalf("kept %d", len(list))
	}
	if newest, _ := p.revision("SOUL.md", list[0].ID); newest.content != fmt.Sprint("v", historyLimit+4) {
		t.Fatal("pruned the newest")
	}
	replay := newProfileStore("", "replay", nil)
	replay.record("SOUL.md", "a", "you")
	replay.record("SOUL.md", "a", "you")
	if l, _ := replay.revisions("SOUL.md"); len(l) != 1 {
		t.Fatal("replay history repeated a revision")
	}
}

func TestLiveControl(t *testing.T) {
	var answered bool
	var choice string
	replied := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("missing auth")
		}
		switch r.URL.Path {
		case "/v1/runs":
			fmt.Fprintln(w, `{"run_id":"r1"}`)
		case "/v1/runs/r1/events":
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: "+`{"event":"tool.started","tool":"get_briefing","preview":"do not show"}`+"\n\n")
			fmt.Fprint(w, "data: "+`{"event":"approval.request","prompt_id":"q1","command":"read report","execution_generation":7}`+"\n\n")
			w.(http.Flusher).Flush()
			select {
			case <-replied:
			case <-r.Context().Done():
				return
			}
			for _, frame := range []string{`{"event":"approval.settled","prompt_id":"q1"}`, `{"event":"message.delta","delta":"All good"}`, `{"event":"run.completed","output":"All good"}`} {
				fmt.Fprint(w, "data: "+frame+"\n\n")
			}
		case "/v1/runs/r1":
			fmt.Fprintln(w, `{"pending_controls":[{"kind":"approval","prompt_id":"q1","execution_generation":7}]}`)
		case "/v1/runs/r1/approval":
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			if body["request_id"] != "q1" || body["execution_generation"] != float64(7) {
				t.Error("wrong prompt")
			}
			choice, _ = body["choice"].(string)
			answered = true
			close(replied)
			fmt.Fprintln(w, `{}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	base, _ := url.Parse(upstream.URL)
	s := newServer(config{Port: 3210}, newHermesBackend(config{HermesBase: base, HermesKey: "fixture"}))
	send(t, s, "", sid1, "Hello")
	eventually(t, "the chat needs you", func() bool { return openChat(t, s, "", sid1).Chat.NeedsYou })
	s.chats.mu.Lock()
	running := s.chats.running[sid1]
	s.chats.mu.Unlock()
	card := func() chatStep {
		running.mu.Lock()
		defer running.mu.Unlock()
		return running.reply.Steps[len(running.reply.Steps)-1]
	}()
	if card.Kind != "approval" || card.Detail != "read report" || strings.Join(card.Choices, " ") != "once deny" {
		t.Fatalf("card: %+v", card)
	}
	for _, c := range []struct {
		answer string
		want   int
	}{{"always", 400}, {"once", 200}, {"once", 409}} {
		if got := request(s, "", "respond", map[string]string{"id": card.ID, "answer": c.answer}).Code; got != c.want {
			t.Fatal("answer", c.answer, got)
		}
	}
	reply := settled(t, s, "", sid1).last()
	if reply.Text != "All good" || !answered || choice != "once" || len(s.prompts.entries) != 0 {
		t.Fatalf("incorrect lifecycle: %+v", reply)
	}
	if len(reply.Steps) != 2 || reply.Steps[0].Tool != "get_briefing" || reply.Steps[1].Status != "answered" || reply.Steps[1].Answer != "once" {
		t.Fatalf("the steps should stay with the reply: %+v", reply.Steps)
	}
}

func TestStaleExecutionDoesNotReceiveAnApproval(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Error("unexpected approval for a different execution")
		}
		fmt.Fprintln(w, `{"pending_controls":[{"kind":"approval","prompt_id":"q1","execution_generation":8}]}`)
	}))
	defer upstream.Close()
	base, _ := url.Parse(upstream.URL)
	h := newHermesBackend(config{HermesBase: base, HermesKey: "fixture"})
	if h.respond(t.Context(), "r1", "q1", "approval", "once", 7) {
		t.Fatal("stale card accepted")
	}
}

func TestReplayProfileScope(t *testing.T) {
	h := newHarness(t, config{}, replayBackend{})
	empty := h.api("files?history=SOUL.md", "GET", nil)
	defer empty.Body.Close()
	var history struct {
		Revisions []profileRevision
	}
	if err := json.NewDecoder(empty.Body).Decode(&history); err != nil || history.Revisions == nil || len(history.Revisions) != 0 {
		t.Fatal("empty history must return an empty array")
	}
	for _, method := range []string{"GET", "POST"} {
		resp := h.api("files?history=HERMES.md", method, map[string]string{"file": "HERMES.md", "mode": "replay", "content": "demo"})
		resp.Body.Close()
		if resp.StatusCode != 400 || resp.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("%s managed-only instructions returned %d or allowed caching", method, resp.StatusCode)
		}
	}
}

func TestTransferReadsOneChosenSection(t *testing.T) {
	h := newHarness(t, config{}, replayBackend{})
	check := func(query, method string, status int, text string) {
		t.Helper()
		r := h.api("agent-transfer?"+query, method, nil)
		defer r.Body.Close()
		var out map[string]string
		if json.NewDecoder(r.Body).Decode(&out) != nil || len(out) != 1 || r.StatusCode != status || r.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("unexpected response for %s: status %d", query, r.StatusCode)
		}
		if status == 200 && (out["text"] != text || out["error"] != "") || status != 200 && out["error"] == "" {
			t.Fatal("unexpected section content")
		}
	}
	for _, mode := range []string{"external", "replay"} {
		h.srv.workspace.files = newProfileStore("", mode, nil)
		check("file=SOUL.md", "GET", 403, "")
	}
	home := t.TempDir()
	h.srv.workspace.files = newProfileStore(home, "managed", nil)
	check("file=HERMES.md", "GET", 200, "")
	for _, file := range []string{"SOUL.md", "HERMES.md", "MEMORY.md"} {
		if err := h.srv.workspace.files.save(profileDocument{File: file, Content: "only " + file}); err != nil {
			t.Fatal(err)
		}
	}
	for _, file := range []string{"SOUL.md", "HERMES.md"} {
		check("file="+file, "GET", 200, "only "+file)
	}
	for _, q := range []string{"", "file=MEMORY.md", "file=SOUL.md&file=HERMES.md", "file=SOUL.md&history=1", "file=../SOUL.md", "file=auth.json"} {
		check(q, "GET", 400, "")
	}
	check("file=SOUL.md", "POST", 405, "")
	soul := filepath.Join(home, "SOUL.md")
	if err := os.Remove(soul); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("memories/MEMORY.md", soul); err != nil {
		t.Fatal(err)
	}
	check("file=SOUL.md", "GET", 409, "")
}

func TestProfileListsWhatTheAgentHas(t *testing.T) {
	home := t.TempDir()
	h := newHarness(t, config{}, replayBackend{})
	h.srv.workspace.files = newProfileStore(home, "managed", nil)
	os.MkdirAll(filepath.Join(home, "memories"), 0700)
	for name, text := range map[string]string{
		"AGENTS.md": "a", "memories/USER.md": strings.Repeat("u", profileLimit+1), "memories/2026-03.md": "old", "memories/USER.md.bak": "x",
		"SOUL.md": joinSoul(soulStartPrefix+" -->\nAtlas\n"+soulEnd, "Be brief."),
	} {
		if err := os.WriteFile(filepath.Join(home, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	r := h.api("files", "GET", nil)
	defer r.Body.Close()
	var res struct{ Files []profileDocument }
	json.NewDecoder(r.Body).Decode(&res)
	got := ""
	for _, d := range res.Files {
		got += fmt.Sprintf("%s:%s:%t ", d.Section, d.File, d.Exists)
	}
	if got != "identity:SOUL.md:true identity:USER.md:true instructions:HERMES.md:false instructions:AGENTS.md:true memory:MEMORY.md:false memory:memories/2026-03.md:true " {
		t.Fatal(got)
	}
	if !res.Files[0].Managed || res.Files[0].Content != "Be brief." || res.Files[0].Path != filepath.Join(home, "SOUL.md") {
		t.Fatalf("%+v", res.Files[0])
	}
}

// Azaris keeps its own part of SOUL.md, and the blank lines around the
// owner's are lost. That is nobody's edit.
func TestSoulEditStaysTheOwners(t *testing.T) {
	home := t.TempDir()
	h := newHarness(t, config{}, replayBackend{})
	os.WriteFile(filepath.Join(home, "SOUL.md"), []byte(joinSoul(soulStartPrefix+" -->\nAtlas\n"+soulEnd, "Be brief.")), 0600)
	start := func() *profileStore {
		files := newProfileStore(home, "managed", nil)
		h.srv.workspace.files = files
		return files
	}
	doc, _ := start().load("SOUL.md")
	r := h.api("files", "POST", map[string]string{"file": "SOUL.md", "revision": doc.Revision, "content": "Be kind.\n"})
	if r.Body.Close(); r.StatusCode != 200 {
		t.Fatal(r.StatusCode)
	}
	list, _ := h.srv.workspace.files.revisions("SOUL.md")
	if start().observeAll(nil) || len(list) != 2 {
		t.Fatal("the agent is said to have changed it", len(list))
	}
	// Kept by an earlier version, with the blank line.
	os.WriteFile(filepath.Join(home, historyRoot, "soul", list[0].ID+".md"), []byte("Be kind.\n"), 0600)
	if start().observeAll(nil) {
		t.Fatal("an update is said to be the agent's edit")
	}
	r = h.api("files?history=SOUL.md", "GET", nil)
	defer r.Body.Close()
	var res struct{ Revisions []profileRevision }
	if json.NewDecoder(r.Body).Decode(&res); len(res.Revisions) != 2 || !res.Revisions[0].Current {
		t.Fatalf("%+v", res.Revisions)
	}
}

func TestOwnerCanTakeBackWhatTheAgentNoted(t *testing.T) {
	home := t.TempDir()
	h := newHarness(t, config{}, replayBackend{})
	files := newProfileStore(home, "managed", nil)
	h.srv.workspace.files = files
	os.MkdirAll(filepath.Join(home, "memories"), 0700)
	write := func(file, text string) {
		if err := os.WriteFile(filepath.Join(home, "memories", file), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		files.observeAll(nil)
	}
	changes := func(body map[string]string) []memoryChange {
		method := "GET"
		if body != nil {
			method = "POST"
		}
		r := h.api("memory-changes", method, body)
		defer r.Body.Close()
		var res struct{ Changes []memoryChange }
		if json.NewDecoder(r.Body).Decode(&res) != nil || r.StatusCode != 200 {
			t.Fatal(r.StatusCode)
		}
		return res.Changes
	}
	write("MEMORY.md", "Plain words.\n§\nOld plan.")
	if len(changes(nil)) != 0 {
		t.Fatal("what was there before is not a change")
	}
	write("USER.md", "Likes tea.")
	write("MEMORY.md", "Plain words.\n§\nNew plan.")
	write("MEMORY.md", "Plain words.\n§\nNew plan.\n§\nLate note.")
	list := changes(nil)
	if len(list) != 3 || list[0].Summary != "Saved memory: “Late note.”" || list[1].Summary != "Updated memory (+1 −1): “New plan.”" || list[2].Summary != "Saved user profile: “Likes tea.”" {
		t.Fatalf("%+v", list)
	}
	changes(map[string]string{"id": list[1].ID, "action": "undo"})
	if raw, _ := os.ReadFile(filepath.Join(home, "memories/MEMORY.md")); string(raw) != "Plain words.\n§\nOld plan.\n§\nLate note." {
		t.Fatalf("undid more, or less: %q", raw)
	}
	// A § inside a note is part of it.
	law := "The lease: under §5 the landlord pays.\n§\nSale is April 12."
	write("USER.md", law)
	write("USER.md", law+"\n§\nWrong.")
	latest := changes(nil)
	if latest[0].Summary != "Saved user profile: “Wrong.”" || len(latest[1].Added) != 2 {
		t.Fatalf("%+v", latest[:2])
	}
	changes(map[string]string{"id": latest[0].ID, "action": "undo"})
	if raw, _ := os.ReadFile(filepath.Join(home, "memories/USER.md")); string(raw) != law {
		t.Fatalf("%q", raw)
	}
	if err := files.writeChanges(slices.DeleteFunc(files.readChanges(), func(c memoryChange) bool { return c.ID == latest[0].ID || c.ID == latest[1].ID })); err != nil {
		t.Fatal(err)
	}
	after := changes(map[string]string{"id": list[2].ID, "action": "dismiss"})
	if len(after) != 3 || after[1].Status != "undone" || after[2].Status != "dismissed" || after[0].Status != "new" {
		t.Fatalf("%+v", after)
	}
	r := h.api("memory-changes", "POST", map[string]string{"id": list[1].ID, "action": "undo"})
	if r.Body.Close(); r.StatusCode != 409 {
		t.Fatal("undone twice", r.StatusCode)
	}
	// The owner's own edit is in the history, not in this list.
	r = h.api("files?file=USER.md", "GET", nil)
	var doc struct{ File profileDocument }
	json.NewDecoder(r.Body).Decode(&doc)
	r.Body.Close()
	r = h.api("files", "POST", map[string]string{"file": "USER.md", "revision": doc.File.Revision, "content": "Likes coffee."})
	if r.Body.Close(); r.StatusCode != 200 || files.observeAll(nil) || len(changes(nil)) != 3 {
		t.Fatal("the owner's edit was taken for the agent's")
	}
}
