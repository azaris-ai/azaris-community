package main

// Stop, start and restart one agent. A stopped agent stays stopped when the
// app restarts, until its owner starts it.

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// powerWait is how long replies get to end before their agent is stopped.
const powerWait = 5 * time.Second

func init() {
	handle("/api/agent/power", route{event: "agent", serve: (*server).handlePower})
}

func (m *managedRuntime) offFile() string { return filepath.Join(m.stateDir, "stopped") }

// power changes whether the agent runs. It ends what the agent is doing, so
// the caller stops its replies first.
func (m *managedRuntime) power(action string) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	off := action == "stop"
	var err error
	if off {
		err = writePrivateFile(m.offFile(), nil)
	} else if err = os.Remove(m.offFile()); errors.Is(err, fs.ErrNotExist) {
		err = nil
	}
	if err != nil {
		return errors.New("The change could not be saved. Check the data volume.")
	}
	m.mu.Lock()
	m.off, m.lastErr, m.backoff = off, "", 0
	m.mu.Unlock()
	m.stopLocked()
	if m.computer != nil {
		ctx, cancel := context.WithTimeout(m.ctx, 15*time.Second)
		defer cancel()
		_ = m.computer.stop(ctx, m.user) // it may be off already
	}
	if off {
		m.announce()
	} else if err := m.restartLocked(); err != nil {
		return errors.New("Your agent couldn't start. Check its AI model settings and its log.")
	}
	return nil
}

// powerState is the word the app shows: running, starting, stopped, failed,
// or idle when no model is connected.
func (m *managedRuntime) powerState() (state, problem string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch {
	case m.off:
		return "stopped", ""
	case m.settings == nil || m.settings.Provider == "":
		return "idle", ""
	case m.ready:
		return "running", ""
	case m.lastErr != "":
		return "failed", m.lastErr
	}
	return "starting", ""
}

// changePower stops, starts or restarts the agent. The owner ended the replies
// that run, so they must not pick up again when it is back. Messages that wait
// their turn stay.
func (s *server) changePower(ctx context.Context, m *managedRuntime, action string) error {
	ctx, cancel := context.WithTimeout(ctx, powerWait)
	defer cancel()
	s.chats.halt(ctx)
	defer s.chats.goOn()
	return m.power(action)
}

func (s *server) handlePower(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	m, ok := s.backend.(*managedRuntime)
	if !ok {
		writeError(w, 403, "Azaris doesn't run this agent, so it can't stop or start it.")
		return
	}
	if r.Method == http.MethodPost {
		var req struct {
			Action string `json:"action"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&req) != nil || (req.Action != "stop" && req.Action != "start" && req.Action != "restart") {
			writeError(w, 400, "Choose stop, start or restart.")
			return
		}
		if req.Action != "stop" && !m.configured() {
			writeError(w, 409, "Connect a model provider before starting this agent.")
			return
		}
		if err := s.changePower(r.Context(), m, req.Action); err != nil {
			writeError(w, 409, err.Error())
			return
		}
	}
	state, problem := m.powerState()
	writeJSON(w, 200, map[string]string{"status": state, "error": problem, "computer": m.computerState(), "computerError": m.computer.problem()})
}

// computerState is "ready", "off", or "none" when this setup has none.
func (m *managedRuntime) computerState() string {
	switch {
	case m.computer == nil:
		return "none"
	case m.computer.problem() != "":
		return "off"
	}
	return "ready"
}
