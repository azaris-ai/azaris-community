package main

// One AI connection for several agents: copy this agent's to the others, or
// go back to the main agent's.

import (
	"encoding/json"
	"maps"
	"net/http"
	"path/filepath"
	"reflect"
)

func init() {
	handle("/api/setup/shared", route{changes: true, event: "agent", serve: (*server).handleSharedConnection})
}

type sharedConnection struct {
	// Main is the name of the agent whose connection this one can use or
	// uses, and "" on the main agent itself.
	Main      string `json:"main,omitempty"`
	Following bool   `json:"following"`
	// CanFollow: the main agent has a connection others can use.
	CanFollow bool `json:"canFollow"`
	// MainProvider is empty while the main agent has none.
	MainProvider string `json:"mainProvider,omitempty"`
	// Followers are the names of the agents that run on this one's.
	Followers []string `json:"followers,omitempty"`
	Agents    int      `json:"agents"` // how many there are
}

func (s *server) sharedConnection() (view sharedConnection, ok bool) {
	m, ok := s.backend.(*managedRuntime)
	if !ok || m.memory != nil {
		return view, false
	}
	view.Agents = len(s.agents.servers())
	main := s.agents.slots[0].server
	from, ok := main.backend.(*managedRuntime)
	if s == main {
		for _, other := range s.agents.servers() {
			if o, ok := other.backend.(*managedRuntime); ok && o != m {
				if o.follows() {
					view.Followers = append(view.Followers, other.agentName())
				}
			}
		}
	}
	if !ok || s == main {
		return view, true
	}
	view.Main, view.Following = main.agentName(), m.follows()
	view.MainProvider = from.settingsNow().Provider
	view.CanFollow = view.MainProvider != ""
	return view, true
}

func (s *server) handleSharedConnection(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	view, ok := s.sharedConnection()
	if !ok {
		writeError(w, 403, "Model changes are unavailable.")
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, 200, view)
		return
	}
	var req struct {
		Action string `json:"action"`
	}
	if !readBody(w, r, 1024, &req) {
		return
	}
	switch req.Action {
	case "follow":
		if view.Main == "" {
			writeError(w, 409, "This is the main agent.")
			return
		}
		if !view.CanFollow {
			writeError(w, 409, "Connect "+view.Main+" to an AI model first.")
			return
		}
		s.useMainConnection()
		view, _ = s.sharedConnection()
		if !view.Following {
			writeError(w, 500, "Could not save connections. Check the data volume.")
			return
		}
		writeJSON(w, 200, view)
	case "apply":
		applied, err := s.applyToAll()
		if err != nil {
			writeError(w, 409, err.Error())
			return
		}
		writeJSON(w, 200, map[string]int{"applied": applied})
	default:
		writeError(w, 400, "Unknown action.")
	}
}

// applyToAll gives every other agent this agent's provider, model and effort.
func (s *server) applyToAll() (applied int, err error) {
	mine := s.backend.(*managedRuntime).settingsNow()
	if mine.Provider == "" {
		return 0, plainError(msgNotSetUp)
	}
	for _, other := range s.agents.servers() {
		m, ok := other.backend.(*managedRuntime)
		if !ok || other == s {
			continue
		}
		if err := m.adopt(mine); err != nil {
			return applied, plainError("Could not change " + other.agentName() + ". Check the data volume.")
		}
		other.publish(map[string]any{"type": "agent"})
		applied++
	}
	return applied, nil
}

// adopt runs this agent on another agent's connection, as its own choice. The
// keys it had stay saved.
func (m *managedRuntime) adopt(from managedSettingsFile) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	next := managedSettingsFile{}
	if m.settings != nil {
		next = *m.settings
	}
	m.mu.Unlock()
	before := next
	next.Connections = maps.Clone(next.Connections)
	if next.Connections == nil {
		next.Connections = map[string]savedCredential{}
	}
	if next.Provider != "" && next.APIKey != "" && next.Provider != from.Provider {
		next.Connections[next.Provider] = savedCredential{next.Model, next.APIKey, next.BaseURL}
	}
	delete(next.Connections, from.Provider)
	next.Follow = false
	next.Provider, next.Model, next.APIKey, next.BaseURL = from.Provider, from.Model, from.APIKey, from.BaseURL
	next.Effort, next.Fast = from.Effort, from.Fast
	if next.GatewayKey == "" {
		key, err := newGatewayKey()
		if err != nil {
			return err
		}
		next.GatewayKey = key
	}
	if reflect.DeepEqual(before, next) {
		return nil
	}
	data, _ := json.Marshal(next)
	if err := writeSecret(filepath.Join(m.stateDir, managedSettings), data); err != nil {
		return err
	}
	m.mu.Lock()
	m.settings = &next
	tell := m.onConnection
	m.mu.Unlock()
	if tell != nil {
		go tell()
	}
	if err := m.applyLocked(); err != nil {
		m.setErr("Your agent couldn't start. Check its AI model settings.")
	}
	return nil
}
