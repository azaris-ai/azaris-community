package main

// The API's one list of routes. A feature registers its own paths from an
// init function in its own file, so adding one never touches server.go.

import (
	"context"
	"net/http"
	"slices"
	"strings"
)

type route struct {
	serve func(*server, http.ResponseWriter, *http.Request)
	// open routes answer without a signed-in browser (see session.go).
	open bool
	// shared routes serve every agent. X-Azaris-Agent is ignored.
	shared bool
	// changes: POSTs edit the agent's configuration. They run one at a time.
	changes bool
	// stream routes stay open. They must not keep the agent from being deleted.
	stream bool
	// upload routes also accept multipart/form-data.
	upload bool
	// raw routes take bytes: a sound, not JSON.
	raw bool
	// event is published on /api/events after a successful POST.
	event string
}

var routes = map[string]route{}

// handle adds a route. Paths are exact.
func handle(path string, r route) {
	if _, taken := routes[path]; taken || r.serve == nil || !strings.HasPrefix(path, "/api/") {
		panic("invalid route " + path)
	}
	routes[path] = r
}

func init() {
	handle("/api/agents", route{shared: true, serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.agents.ServeHTTP(w, r) }})
	handle("/api/status", route{serve: (*server).handleStatus})
	handle("/api/channels", route{event: "agent", serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.workspace.channels.ServeHTTP(w, r) }})
	handle("/api/telegram", route{event: "agent", serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.workspace.telegram.ServeHTTP(w, r) }})
	handle("/api/documents", route{upload: true, event: "document", serve: (*server).handleDocuments})
	handle("/api/schedules", route{event: "routine", serve: (*server).handleSchedules})
	handle("/api/local-memory", route{changes: true, event: "memory", serve: (*server).handleLocalMemory})
	handle("/api/setup", route{changes: true, event: "agent", serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.workspace.setup.ServeHTTP(w, r) }})
	handle("/api/setup/check", route{changes: true, serve: (*server).handleSetupCheck})
	handle("/api/models", route{changes: true, serve: (*server).handleModels})
	handle("/api/skills", route{changes: true, event: "agent", serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.workspace.skills.ServeHTTP(w, r) }})
	handle("/api/agent-transfer", route{changes: true, event: "agent", serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.workspace.files.transferSection(w, r) }})
	handle("/api/files", route{changes: true, event: "memory", serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.workspace.files.ServeHTTP(w, r) }})
	for _, path := range []string{"claude-plan", "claude-plan/sign-in", "chatgpt", chatgptLimitsID, "supergrok", "limits"} {
		handle("/api/subscriptions/"+path, route{changes: true, event: "agent", serve: (*server).handleSubscriptions})
	}
}

// takes is what a POST to this route is made of.
func (rt route) takes() string {
	if rt.raw {
		return "application/octet-stream"
	}
	return "application/json"
}

// run serves the route for this agent.
func (rt route) run(s *server, w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		rt.serve(s, w, r)
		return
	}
	if rt.changes {
		// Edits wait for each other, never for a reply. A change that needs a
		// restart is applied when the agent is idle (managedRuntime.Apply).
		s.workspace.edits.Lock()
		defer s.workspace.edits.Unlock()
	}
	if rt.event == "" {
		rt.serve(s, w, r)
		return
	}
	seen := &statusWriter{ResponseWriter: w}
	rt.serve(s, seen, r)
	if seen.status < 300 {
		s.publish(map[string]any{"type": rt.event})
	}
}

// statusWriter remembers how a request ended.
type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
	w.ResponseWriter.WriteHeader(status)
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (s *server) handleSchedules(w http.ResponseWriter, r *http.Request) {
	mode := "external"
	if s.backend.Mode() == "replay" {
		mode = "replay"
	}
	if err := s.startRoutines(context.Background(), "", mode); err != nil {
		writeError(w, 503, "Could not load routines.")
		return
	}
	s.workspace.routines.ServeHTTP(w, r)
}

func (s *server) handleLocalMemory(w http.ResponseWriter, r *http.Request) {
	m, ok := s.backend.(*managedRuntime)
	if !ok || m.memory == nil {
		if s.agents.learned.url != "" {
			s.agents.learned.serve(s, w, r)
			return
		}
		writeJSON(w, 200, nil)
		return
	}
	if r.Method == http.MethodGet {
		s.workspace.edits.RLock()
		defer s.workspace.edits.RUnlock()
	} else {
		// A reply still running would write what it learned after the erase.
		if !m.turns.TryLock() {
			writeError(w, 409, "Your agent is working. Clear its memory when it finishes.")
			return
		}
		defer m.turns.Unlock()
	}
	m.serveMemory(w, r)
}

func (s *server) handleSubscriptions(w http.ResponseWriter, r *http.Request) {
	m, ok := s.backend.(*managedRuntime)
	if !ok || m.plans == nil || m.memory != nil {
		writeError(w, 403, "Subscriptions require Live mode.")
		return
	}
	if id, signIn := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/api/subscriptions/"), "/sign-in"); signIn {
		m.servePlanLogin(w, r, id)
		return
	}
	m.servePlan(w, r)
}

func (s *server) handleSetupCheck(w http.ResponseWriter, r *http.Request) {
	if m, ok := s.backend.(*managedRuntime); ok && m.memory == nil {
		m.checkProvider(w, r)
		return
	}
	writeError(w, 403, "Model checks require managed mode.")
}

func (s *server) handleModels(w http.ResponseWriter, r *http.Request) {
	if m, ok := s.backend.(*managedRuntime); ok {
		m.serveModels(w, r)
		return
	}
	writeError(w, 403, "The model list requires managed mode.")
}

func allowMethods(w http.ResponseWriter, r *http.Request, methods ...string) bool {
	if slices.Contains(methods, r.Method) {
		return true
	}
	w.Header().Set("Allow", strings.Join(methods, ", "))
	writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
	return false
}
