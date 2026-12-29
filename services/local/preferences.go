package main

// How the owner arranged the app: sections in the sidebar, the order of the
// agents, the pages on the top bar and favorite models. Every browser and
// device shares one copy. A change names the revision it was made to, so
// two devices never overwrite each other: the later one gets the newest copy
// back, puts its change into that, and sends it again.

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"unicode/utf8"
)

const (
	preferencesFile   = "preferences.json"
	maxSections       = 100
	maxFavorites      = 200
	maxPreferenceName = 60
	maxPreferenceID   = 200
)

type preferences struct {
	Revision    int64             `json:"revision"`
	Sections    []section         `json:"sections"`
	Assignments map[string]string `json:"assignments"` // agent to section
	Order       []string          `json:"order"`       // of agents
	TopBar      map[string]bool   `json:"topBar"`      // only pages moved from their usual side
	Favorites   []string          `json:"favorites"`   // models
}

type section struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Collapsed bool   `json:"collapsed,omitempty"`
}

type preferenceStore struct {
	mu   sync.Mutex
	path string // "" keeps nothing: each browser has its own
	now  preferences
}

func init() {
	handle("/api/preferences", route{shared: true, serve: (*server).handlePreferences})
}

// fill leaves no list missing, so the page can read them all.
func (p *preferences) fill() {
	if p.Sections == nil {
		p.Sections = []section{}
	}
	if p.Assignments == nil {
		p.Assignments = map[string]string{}
	}
	if p.Order == nil {
		p.Order = []string{}
	}
	if p.TopBar == nil {
		p.TopBar = map[string]bool{}
	}
	if p.Favorites == nil {
		p.Favorites = []string{}
	}
}

func (p *preferences) valid() bool {
	id := func(s string) bool { return s != "" && len(s) <= maxPreferenceID }
	if len(p.Sections) > maxSections || len(p.Order) > maxSections || len(p.Assignments) > maxSections || len(p.TopBar) > maxSections || len(p.Favorites) > maxFavorites {
		return false
	}
	seen := map[string]bool{}
	for _, s := range p.Sections {
		if !id(s.ID) || seen[s.ID] || strings.TrimSpace(s.Name) == "" || utf8.RuneCountInString(s.Name) > maxPreferenceName {
			return false
		}
		seen[s.ID] = true
	}
	for agent, s := range p.Assignments {
		if !id(agent) || !id(s) {
			return false
		}
	}
	for page := range p.TopBar {
		if !id(page) {
			return false
		}
	}
	for _, list := range [][]string{p.Order, p.Favorites} {
		for _, s := range list {
			if !id(s) {
				return false
			}
		}
	}
	return true
}

// open reads the saved copy. One that can't be read is put aside: how the
// sidebar looked must never keep the app from starting.
func (s *preferenceStore) open(path string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.path, s.now = path, preferences{}
	s.now.fill()
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	var saved preferences
	if err == nil && json.Unmarshal(raw, &saved) == nil && saved.valid() {
		saved.fill()
		s.now = saved
		return
	}
	log.Printf("preferences: could not be read (%T); starting with none", err)
	_ = os.Rename(path, path+".damaged")
}

// change saves next when it was made to the newest copy. It returns what is
// saved now either way.
func (s *preferenceStore) change(next preferences) (saved preferences, ok bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if next.Revision != s.now.Revision {
		return s.now, false, nil
	}
	next.Revision++
	next.fill()
	raw, err := json.Marshal(next)
	if err == nil {
		err = writePrivateFile(s.path, raw)
	}
	if err != nil {
		return s.now, false, err
	}
	s.now = next
	return next, true, nil
}

func (s *server) handlePreferences(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	store := &s.agents.preferences
	store.mu.Lock()
	now, kept := store.now, store.path != ""
	store.mu.Unlock()
	if !kept {
		writeError(w, http.StatusNotFound, "This workspace keeps these in your browser.")
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, now)
		return
	}
	// A page that doesn't know about favorites leaves them as they are.
	next := preferences{Favorites: now.Favorites}
	if !readBody(w, r, 256<<10, &next) {
		return
	}
	if !next.valid() {
		writeError(w, http.StatusBadRequest, "These settings could not be read. Reload the page.")
		return
	}
	saved, ok, err := store.change(next)
	switch {
	case err != nil:
		log.Printf("preferences: %T", err)
		writeError(w, http.StatusInternalServerError, "Could not save this. Check that this computer has free disk space.")
	case !ok:
		writeJSON(w, http.StatusConflict, map[string]any{"error": "Another window changed this first.", "code": "changed", "preferences": saved})
	default:
		s.events.publish(map[string]any{"type": "preferences", "agent": "", "revision": saved.Revision})
		writeJSON(w, http.StatusOK, saved)
	}
}
