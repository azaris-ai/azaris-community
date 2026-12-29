package main

// What the agent changed in its own files. It writes them while it works, so
// this looks at them every few seconds: a change becomes a version in the
// file's history, and a changed note is listed on the Memories page, where
// the owner can take it back.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	changesFile   = ".azaris/changes.json" // under HERMES_HOME, beside the history
	changesKept   = 100
	profileFollow = 15 * time.Second
	noteDelimiter = "\n§\n" // what Hermes joins notes with
)

// memoryChange is one change the agent made to its notes.
type memoryChange struct {
	ID      string   `json:"id"`
	File    string   `json:"file"` // MEMORY.md or USER.md
	Summary string   `json:"summary"`
	At      string   `json:"at"`
	Status  string   `json:"status"` // new, dismissed or undone
	Added   []string `json:"added,omitempty"`
	Removed []string `json:"removed,omitempty"`
}

type fileStamp struct {
	size int64
	time time.Time
}

func init() {
	handle("/api/memory-changes", route{changes: true, event: "memory", serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.workspace.files.serveChanges(w, r) }})
}

func isNotes(file string) bool { return file == "MEMORY.md" || file == "USER.md" }

// notesIn splits a notebook the way Hermes does: a § inside a note is text.
func notesIn(text string) []string {
	notes := []string{}
	for note := range strings.SplitSeq(strings.ReplaceAll(text, "\r\n", "\n"), noteDelimiter) {
		if note = strings.TrimSpace(note); note != "" && !slices.Contains(notes, note) {
			notes = append(notes, note)
		}
	}
	return notes
}

func notIn(a, b []string) (out []string) {
	for _, one := range a {
		if !slices.Contains(b, one) {
			out = append(out, one)
		}
	}
	return out
}

func inQuotes(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if short := limitText(text, 90); short != text {
		text = short + "…"
	}
	return "“" + text + "”"
}

// changeSummary says in a few words what became different.
func changeSummary(file, before, after string) string {
	if isNotes(file) {
		label := "memory"
		if file == "USER.md" {
			label = "user profile"
		}
		had, has := notesIn(before), notesIn(after)
		switch added, removed := notIn(has, had), notIn(had, has); {
		case len(added) == 1 && len(removed) == 0:
			return "Saved " + label + ": " + inQuotes(added[0])
		case len(added) > 1 && len(removed) == 0:
			return fmt.Sprintf("Saved %d %s entries: %s", len(added), label, inQuotes(added[0]))
		case len(added) == 0 && len(removed) == 1:
			return "Removed " + label + ": " + inQuotes(removed[0])
		case len(added) == 0 && len(removed) > 1:
			return fmt.Sprintf("Removed %d %s entries", len(removed), label)
		case len(added) > 0:
			return fmt.Sprintf("Updated %s (+%d −%d): %s", label, len(added), len(removed), inQuotes(added[0]))
		}
	}
	lines, more, less := map[string]int{}, 0, 0
	for line := range strings.Lines(strings.TrimRight(before, "\n") + "\n") {
		lines[line]--
	}
	for line := range strings.Lines(strings.TrimRight(after, "\n") + "\n") {
		lines[line]++
	}
	for _, n := range lines {
		more, less = more+max(n, 0), less-min(n, 0)
	}
	return fmt.Sprintf("Updated %s (+%d −%d)", path.Base(file), more, less)
}

// summarize words each version in list, newest first.
func (p *profileStore) summarize(file string, list []profileRevision) {
	older := ""
	for i := len(list) - 1; i >= 0; i-- {
		rev, err := p.revision(file, list[i].ID)
		switch {
		case list[i].Source == "you":
			list[i].Summary = "Edited in Files"
		case list[i].Source == "system" || i == len(list)-1:
			list[i].Summary = "Starting copy"
		case err == nil:
			list[i].Summary = changeSummary(file, older, rev.content)
		}
		older = rev.content
	}
}

func (p *profileStore) stamp(file string) (stamp fileStamp) {
	name, _, _ := p.place(file)
	_ = as(p.user, func() error {
		info, err := os.Lstat(filepath.Join(p.dir, name))
		if err == nil {
			stamp = fileStamp{info.Size(), info.ModTime()}
		}
		return err
	})
	return stamp
}

// see remembers how a file looks now, so the next look can skip it.
func (p *profileStore) see(file string) { p.seen[file] = p.stamp(file) }

// observe records what changed in a file outside the app since the last
// version, and reports whether something did. Caller holds mu.
func (p *profileStore) observe(file string) bool {
	if p.mode != "managed" || !p.supports(file) {
		return false
	}
	stamp := p.stamp(file)
	if old, ok := p.seen[file]; ok && old == stamp {
		return false
	}
	doc, err := p.load(file)
	if err != nil {
		return false
	}
	list, err := p.revisions(file)
	if err != nil {
		return false
	}
	if len(list) == 0 {
		// There before Azaris kept its history, or made by the agent just now.
		source := "system"
		if _, known := p.seen[file]; known {
			source = "agent"
		}
		p.seen[file] = stamp
		_ = p.record(file, doc.Content, source)
		if source == "agent" && isNotes(file) {
			p.noteChange(file, "", doc.Content)
		}
		return source == "agent" && doc.Content != ""
	}
	p.seen[file] = stamp
	latest, err := p.revision(file, list[0].ID)
	if err != nil || latest.content == doc.Content {
		return false
	}
	if p.record(file, doc.Content, "agent") != nil {
		return false
	}
	if isNotes(file) {
		p.noteChange(file, latest.content, doc.Content)
	}
	return true
}

// observeAll looks at every file of the profile and the agent's own skills.
func (p *profileStore) observeAll(skills []string) (changed bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, file := range append(slices.Clone(profileOrder), skills...) {
		if p.observe(file) {
			changed = true
		}
	}
	return changed
}

// follow keeps the histories up to date while the agent works.
func (s *server) followProfile(ctx context.Context) {
	files := s.workspace.files
	skills, _ := s.workspace.skills.(*skillStore)
	for {
		if files.observeAll(skills.own()) {
			s.publish(map[string]any{"type": "memory"})
		}
		s.agents.skills.sync(s.agents)
		if !pause(ctx, profileFollow) {
			return
		}
	}
}

func (p *profileStore) readChanges() (list []memoryChange) {
	if p.mode != "managed" {
		return p.changes
	}
	_ = as(p.user, func() error {
		root, err := os.OpenRoot(p.dir)
		if err != nil {
			return err
		}
		defer root.Close()
		if ok, err := plainFile(root, changesFile); !ok {
			return err
		}
		raw, err := root.ReadFile(changesFile)
		if err != nil {
			return err
		}
		return json.Unmarshal(raw, &list)
	})
	return list
}

func (p *profileStore) writeChanges(list []memoryChange) error {
	list = list[max(0, len(list)-changesKept):]
	if p.mode != "managed" {
		p.changes = list
		return nil
	}
	raw, err := json.Marshal(list)
	if err != nil {
		return err
	}
	return as(p.user, func() error {
		root, err := os.OpenRoot(p.dir)
		if err != nil {
			return err
		}
		defer root.Close()
		if _, err := plainFile(root, changesFile); err != nil {
			return err
		}
		if err := root.Mkdir(path.Dir(changesFile), 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
		return replaceFile(root, changesFile, raw)
	})
}

func (p *profileStore) noteChange(file, before, after string) {
	had, has := notesIn(before), notesIn(after)
	change := memoryChange{
		ID: randomID(), File: file, Summary: changeSummary(file, before, after), At: time.Now().UTC().Format(time.RFC3339),
		Status: "new", Added: notIn(has, had), Removed: notIn(had, has),
	}
	if len(change.Added)+len(change.Removed) > 0 {
		_ = p.writeChanges(append(p.readChanges(), change))
	}
}

// undo takes the added notes out again and puts the removed ones back where
// they fit. Notes written since stay.
func (p *profileStore) undo(change memoryChange) error {
	doc, err := p.load(change.File)
	if err != nil {
		return err
	}
	notes := notesIn(doc.Content)
	at := len(notes)
	for i, note := range notes {
		if slices.Contains(change.Added, note) {
			at = i
			break
		}
	}
	back := notIn(change.Removed, notes)
	notes = slices.Insert(notes, at, back...)
	notes = slices.DeleteFunc(notes, func(note string) bool { return slices.Contains(change.Added, note) })
	doc.Content = strings.Join(notes, noteDelimiter)
	if err := p.save(doc); err != nil {
		return err
	}
	_ = p.record(doc.File, doc.Content, "you")
	p.see(doc.File)
	return nil
}

func (p *profileStore) serveChanges(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if r.Method == http.MethodPost {
		var req struct {
			ID     string `json:"id"`
			Action string `json:"action"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req) != nil || (req.Action != "undo" && req.Action != "dismiss") {
			writeError(w, 400, "Choose undo or dismiss.")
			return
		}
		list := p.readChanges()
		i := slices.IndexFunc(list, func(c memoryChange) bool { return c.ID == req.ID })
		if i < 0 || list[i].Status != "new" {
			writeError(w, 409, "This change was already handled. Reload the page.")
			return
		}
		list[i].Status = "dismissed"
		if req.Action == "undo" {
			for _, file := range []string{"MEMORY.md", "USER.md"} {
				p.observe(file)
			}
			// The look above may have added a change.
			list = p.readChanges()
			i = slices.IndexFunc(list, func(c memoryChange) bool { return c.ID == req.ID })
			if i < 0 {
				writeError(w, 409, "This change was already handled. Reload the page.")
				return
			}
			if err := p.undo(list[i]); err != nil {
				writeError(w, 500, "The change could not be undone. Check the data volume.")
				return
			}
			list[i].Status = "undone"
		}
		if err := p.writeChanges(list); err != nil {
			writeError(w, 500, "The change could not be saved. Check the data volume.")
			return
		}
	} else {
		for _, file := range []string{"MEMORY.md", "USER.md"} {
			p.observe(file)
		}
	}
	list := slices.Clone(p.readChanges())
	slices.Reverse(list)
	if list == nil {
		list = []memoryChange{}
	}
	writeJSON(w, 200, map[string]any{"changes": list, "limits": map[string]int{"MEMORY.md": memoryLimit, "USER.md": userProfileLimit}})
}
