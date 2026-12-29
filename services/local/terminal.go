package main

// The Terminal page: a prompt for the agent's own hermes command. It runs as
// the agent's own user, exactly like the agent's process, so it opens nothing
// that process can't open already. Only the signed-in owner can reach it, and
// it ends when their page lets go.

import (
	"context"
	_ "embed"
	"encoding/base64"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

const (
	terminalIdle    = 30 * time.Minute // without a key pressed
	terminalPickUp  = 30 * time.Second // for the page to start reading
	terminalsAtOnce = 4                // for each agent
	terminalInput   = 64 << 10
)

// The prompt runs each command through the guard, which keeps Hermes from
// starting other programs here or changing what it starts later.
var (
	//go:embed terminal_prompt.py
	terminalPrompt string
	//go:embed terminal_guard.py
	terminalGuard string
)

type terminalSession struct {
	id     string
	tty    *os.File
	cmd    *exec.Cmd
	mu     sync.Mutex // one write at a time
	idle   *time.Timer
	read   bool // a page is reading; guarded by terminalSet.mu
	ended  chan struct{}
	finish sync.Once
}

type terminalSet struct {
	mu     sync.Mutex
	open   map[string]*terminalSession
	closed bool
}

func init() {
	handle("/api/terminal", route{stream: true, serve: (*server).handleTerminal})
}

// terminalTrouble says why there is no terminal here, or "".
func (s *server) terminalTrouble() string {
	m, ok := s.backend.(*managedRuntime)
	switch {
	case !ok:
		return "The terminal needs an agent that Azaris runs."
	case m.memory != nil:
		return "The terminal isn't part of the private local version."
	case m.user == nil:
		return "The terminal needs the Docker version of Azaris."
	case !m.configured():
		return "Connect an AI model first. Then you can use the terminal."
	}
	return ""
}

func (s *server) handleTerminal(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	trouble := s.terminalTrouble()
	id := r.URL.Query().Get("id")
	if r.Method == http.MethodGet && id == "" {
		writeJSON(w, 200, map[string]any{"available": trouble == "", "reason": trouble})
		return
	}
	if trouble != "" {
		writeError(w, 409, trouble)
		return
	}
	m := s.backend.(*managedRuntime)
	if r.Method == http.MethodGet {
		m.terminals.stream(w, r, id)
		return
	}
	var req struct {
		Action string `json:"action"` // start, input, resize or close
		ID     string `json:"id"`
		Data   string `json:"data"`
		Rows   int    `json:"rows"`
		Cols   int    `json:"cols"`
	}
	if !readBody(w, r, terminalInput, &req) {
		return
	}
	if req.Action == "start" {
		t, err := m.startTerminal(req.Rows, req.Cols)
		if writePlain(w, err, "The terminal couldn't start. Try again.") {
			writeJSON(w, 200, map[string]string{"id": t.id})
		}
		return
	}
	t := m.terminals.get(req.ID)
	if t == nil {
		writeError(w, 404, "This session has ended.")
		return
	}
	switch req.Action {
	case "input":
		if !t.write(req.Data) {
			writeError(w, 409, "The terminal isn't reading right now.")
			return
		}
	case "resize":
		resizeTerminal(t.tty, req.Rows, req.Cols)
	case "close":
		t.end()
	default:
		writeError(w, 400, "Unknown action.")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (m *managedRuntime) startTerminal(rows, cols int) (*terminalSession, error) {
	m.mu.Lock()
	settings := m.settings
	m.mu.Unlock()
	if settings == nil {
		return nil, plainError(msgNotSetUp)
	}
	prov, ok := modelProvider(settings.Provider)
	if !ok || !settings.boundTo(prov) {
		return nil, plainError("Reconnect the provider in AI model settings.")
	}
	cmd := exec.Command(hermesPython, "-I", "-c", terminalPrompt, terminalGuard)
	cmd.Dir = m.hermesHome
	for _, v := range m.childEnv(prov, settings) {
		// The key to the agent's own gateway is of no use here.
		if !strings.HasPrefix(v, "API_SERVER_") && !strings.HasPrefix(v, "TERM=") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	cmd.Env = append(cmd.Env, "TERM=xterm-256color", "COLORTERM=truecolor")
	if m.computer != nil {
		cmd.Env = append(cmd.Env, "AZARIS_TERMINAL_COMPUTER="+m.user.name()+"@"+m.computer.host)
	}

	set := &m.terminals
	set.mu.Lock()
	defer set.mu.Unlock()
	if set.closed {
		return nil, plainError("Your agent is stopping.")
	}
	if len(set.open) >= terminalsAtOnce {
		return nil, plainError("Too many terminals are open. Close one first.")
	}
	tty, err := startOnTerminal(cmd, m.user, rows, cols)
	if err != nil {
		return nil, err
	}
	t := &terminalSession{id: randomID(), tty: tty, cmd: cmd, ended: make(chan struct{})}
	if set.open == nil {
		set.open = map[string]*terminalSession{}
	}
	set.open[t.id] = t
	t.idle = time.AfterFunc(terminalIdle, t.end)
	time.AfterFunc(terminalPickUp, func() {
		set.mu.Lock()
		read := t.read
		set.mu.Unlock()
		if !read {
			t.end()
		}
	})
	go func() {
		cmd.Wait()
		t.end()
	}()
	go func() {
		<-t.ended
		set.mu.Lock()
		delete(set.open, t.id)
		set.mu.Unlock()
	}()
	return t, nil
}

func (set *terminalSet) get(id string) *terminalSession {
	set.mu.Lock()
	defer set.mu.Unlock()
	return set.open[id]
}

// close ends every session, and lets no other start.
func (set *terminalSet) close() {
	set.mu.Lock()
	set.closed = true
	open := make([]*terminalSession, 0, len(set.open))
	for _, t := range set.open {
		open = append(open, t)
	}
	set.mu.Unlock()
	for _, t := range open {
		t.end()
	}
}

// end stops the prompt and whatever it is running.
func (t *terminalSession) end() {
	t.finish.Do(func() {
		if t.idle != nil {
			t.idle.Stop()
		}
		signalGroup(t.cmd, false)
		t.tty.Close() // the kernel hangs up on every process that is left
		time.AfterFunc(2*time.Second, func() { signalGroup(t.cmd, true) })
		close(t.ended)
	})
}

func (t *terminalSession) write(data string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.idle.Reset(terminalIdle)
	t.tty.SetWriteDeadline(time.Now().Add(5 * time.Second))
	_, err := t.tty.WriteString(data)
	return err == nil
}

// stream sends what the terminal shows. The session belongs to the page that
// reads it and ends with it.
func (set *terminalSet) stream(w http.ResponseWriter, r *http.Request, id string) {
	set.mu.Lock()
	t := set.open[id]
	taken := t != nil && t.read
	if t != nil {
		t.read = true
	}
	set.mu.Unlock()
	if t == nil || taken {
		writeError(w, 404, "This session has ended.")
		return
	}
	defer t.end()
	out, ok := openStream(w)
	if !ok {
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	chunks := make(chan []byte)
	go func() {
		defer close(chunks)
		buf := make([]byte, 32<<10)
		for {
			n, err := t.tty.Read(buf)
			if n > 0 {
				select {
				case chunks <- append([]byte(nil), buf[:n]...):
				case <-ctx.Done():
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	beat := time.NewTicker(eventKeepalive)
	defer beat.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case chunk, more := <-chunks:
			if !more {
				out.send(map[string]bool{"ended": true})
				return
			}
			if !out.send(map[string]string{"data": base64.StdEncoding.EncodeToString(chunk)}) {
				return
			}
		case <-beat.C:
			if !out.write(": keepalive\n\n") {
				return
			}
		}
	}
}
