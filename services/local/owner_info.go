package main

// What every agent should know about its owner before they say anything: what
// to call them and which time zone they live in. It belongs to the whole
// workspace, so an agent made later knows it too.

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

type ownerInfo struct {
	Name     string `json:"name"`
	TimeZone string `json:"timeZone"`
	// ZoneChosen: the owner picked it, so what a browser reports never
	// changes it.
	ZoneChosen bool `json:"zoneChosen,omitempty"`
}

type ownerStore struct {
	mu   sync.Mutex
	path string // "" keeps it in memory
	info ownerInfo
}

func init() {
	handle("/api/owner", route{shared: true, serve: (*server).handleOwner})
}

func (o *ownerStore) open(path string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.path = path
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	var info ownerInfo
	if err == nil && json.Unmarshal(raw, &info) == nil && info.clean() == nil {
		o.info = info
	}
	return err
}

func (o *ownerStore) get() ownerInfo {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.info
}

func (o *ownerStore) zone() string { return o.get().TimeZone }

func (o *ownerStore) set(info ownerInfo) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.path != "" {
		raw, err := json.Marshal(info)
		if err != nil {
			return err
		}
		if err := writePrivateFile(o.path, raw); err != nil {
			return err
		}
	}
	o.info = info
	return nil
}

// clean checks both fields. The name goes into every agent's instructions, so
// it is a name and nothing else.
func (i *ownerInfo) clean() error {
	i.Name = strings.Join(strings.Fields(i.Name), " ")
	if utf8.RuneCountInString(i.Name) > 40 || strings.ContainsFunc(i.Name, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsMark(r) && !unicode.IsDigit(r) && !strings.ContainsRune(" .'’-", r)
	}) {
		return errors.New("Use a name of up to 40 letters.")
	}
	if i.TimeZone != "" {
		if _, err := time.LoadLocation(i.TimeZone); err != nil || i.TimeZone == "Local" {
			return errors.New("Choose a time zone from the list.")
		}
	}
	return nil
}

func (s *server) handleOwner(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	owner := &s.agents.owner
	if r.Method == http.MethodPost {
		var change struct {
			Name     *string `json:"name"`
			TimeZone *string `json:"timeZone"`
			Captured bool    `json:"captured"` // timeZone is the browser's own, not a choice
			// ZoneChosen can only be false: go by the browsers again.
			ZoneChosen *bool `json:"zoneChosen"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 2048)).Decode(&change) != nil {
			writeError(w, 400, "Expected a name or a time zone.")
			return
		}
		before := owner.get()
		next := before
		if change.Name != nil {
			next.Name = *change.Name
		}
		if change.ZoneChosen != nil && !*change.ZoneChosen {
			next.ZoneChosen = false
		}
		if change.TimeZone != nil && !(change.Captured && next.ZoneChosen) {
			next.TimeZone, next.ZoneChosen = *change.TimeZone, !change.Captured && *change.TimeZone != ""
		}
		if err := next.clean(); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		if next != before {
			if err := owner.set(next); err != nil {
				writeError(w, 500, "Could not save this. Check the data volume.")
				return
			}
			s.agents.ownerChanged(next.TimeZone != before.TimeZone)
		}
	}
	writeJSON(w, 200, owner.get())
}

// ownerChanged tells every agent. A new time zone is part of its settings, so
// each restarts once it is idle.
func (r *agentRegistry) ownerChanged(restart bool) {
	r.tellComputerZone()
	for _, s := range r.servers() {
		s.writeIdentity()
		if m, ok := s.backend.(*managedRuntime); ok && restart {
			go m.applyQuietly()
		}
	}
}

// tellComputerZone gives the agents' commands the owner's clock too.
func (r *agentRegistry) tellComputerZone() {
	if r.places == nil || r.places.computer == nil {
		return
	}
	if err := publish(linkDir, "zone", r.owner.zone(), 0o644); err != nil {
		log.Printf("the agents' commands keep the old time zone: %v", err)
	}
}

func (r *agentRegistry) servers() (out []*server) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, slot := range r.slots {
		if slot != nil {
			out = append(out, slot.server)
		}
	}
	return out
}

// applyQuietly is Apply for changes the owner didn't make on this agent's own
// settings page: a failure shows as the agent's state.
func (m *managedRuntime) applyQuietly() {
	if m.Apply() != nil {
		m.setErr("Your agent couldn't restart. Check its AI model settings.")
	}
}
