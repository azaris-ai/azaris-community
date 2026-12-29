package main

// Each agent's own browser: Chromium on the agents' computer, as that agent's
// user, so it goes wherever the agent's commands may and holds nothing they
// couldn't read. apps/desktop/mac/src/agent-browser drives it. This side
// starts it, passes calls on, and shows the owner what is in it. They talk over
// the login's own input and output, so the browser opens no port.
//
// Everything that comes back can be the agent's or a web page's invention.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	browserPath     = "/api/browser"
	browserViewPath = "/api/browser/view"
	browserFolder   = ".azaris-browser" // its profile, in the agent's home

	browsersAtOnce = 3 // of all agents: each takes some 400 MB to 1 GB
	browserViews   = 4 // of one browser
	browserIdle    = 10 * time.Minute
	browserSpare   = time.Minute // unused this long, it may close for another agent's
	browserStart   = 45 * time.Second
	browserCall    = 2 * time.Minute
	browserLine    = 24 << 20 // the longest: a picture of a whole page
	browserInput   = 256 << 10
)

var (
	errBrowserGone = plainError("The browser closed. Try again to open it.")
	errBrowserSlow = plainError("The page took too long. Take a new snapshot to see where it is.")
	errBrowserFull = plainError("Other agents are using their browsers, and the computer has no room for one more. Try again in a few minutes.")
)

type browserHub struct {
	mu   sync.Mutex
	open map[string]*browserRun // by agent, until its process has ended
	// start is openAgentBrowser, or a test's.
	start func(m *managedRuntime) (io.WriteCloser, io.ReadCloser, func(), error)
}

func newBrowserHub() *browserHub {
	return &browserHub{open: map[string]*browserRun{}, start: openAgentBrowser}
}

// browserRun is one running browser. Its fields below gone belong to the hub's
// lock.
type browserRun struct {
	hub   *browserHub
	agent string
	kill  func()
	in    io.WriteCloser
	say   sync.Mutex
	ready chan struct{} // it answered, or it's gone
	gone  chan struct{} // its process has ended

	ending bool
	calls  map[string]chan browserSaid
	views  map[string]*browserView
	used   time.Time
	idle   *time.Timer
}

type browserSaid struct {
	Ready  bool   `json:"ready"`
	Failed string `json:"failed"`

	Call    string        `json:"call"`
	Content []browserPart `json:"content"`
	Error   string        `json:"error"`

	View string       `json:"view"`
	Size int          `json:"size"`
	Out  *browserShow `json:"out"`
}

type browserPart struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}

// browserShow is what a view may show, by apps/desktop/mac/src/browser/liveSession.ts.
// Anything else it says stops here.
type browserShow struct {
	Type      string          `json:"type"` // frame, tabs, health, dialog, select or error
	Data      string          `json:"data,omitempty"`
	Width     int             `json:"width,omitempty"`
	Height    int             `json:"height,omitempty"`
	Tabs      []browserTab    `json:"tabs,omitempty"`
	Following bool            `json:"following,omitempty"`
	State     string          `json:"state,omitempty"`
	Message   string          `json:"message,omitempty"`
	Kind      string          `json:"kind,omitempty"`
	Value     string          `json:"value,omitempty"`
	Options   []browserOption `json:"options,omitempty"`
	Index     int             `json:"index,omitempty"`
}

type browserTab struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	Active bool   `json:"active,omitempty"`
}

type browserOption struct {
	Label    string `json:"label"`
	Disabled bool   `json:"disabled,omitempty"`
}

type browserView struct {
	out  chan browserSaid
	gone chan struct{}
	once sync.Once
}

func (v *browserView) end() { v.once.Do(func() { close(v.gone) }) }

// openAgentBrowser logs in to the agents' computer and has it start the
// browser. Closing the input ends it.
func openAgentBrowser(m *managedRuntime) (io.WriteCloser, io.ReadCloser, func(), error) {
	d := m.disk()
	if d == nil || d.computer.problem() != "" {
		return nil, nil, nil, errComputerOff
	}
	ctx, cancel := context.WithCancel(context.Background())
	cmd := d.computer.ssh(ctx, "browser "+d.user.name())
	cmd.Stderr = &browserNotes{agent: d.user.name()}
	in, err1 := cmd.StdinPipe()
	out, err2 := cmd.StdoutPipe()
	if err := errors.Join(err1, err2); err != nil {
		cancel()
		return nil, nil, nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, nil, nil, errComputerOff
	}
	return in, &browserOutput{out, cmd}, cancel, nil
}

type browserOutput struct {
	io.ReadCloser
	cmd *exec.Cmd
}

func (o *browserOutput) Close() error {
	o.ReadCloser.Close()
	return o.cmd.Wait()
}

// browserNotes logs the first words of what goes wrong over there.
type browserNotes struct {
	agent string
	said  int
}

func (n *browserNotes) Write(p []byte) (int, error) {
	if n.said < 20 {
		n.said++
		log.Printf("browser of %s: %q", n.agent, limitText(strings.TrimSpace(string(p)), 300))
	}
	return len(p), nil
}

// get is the agent's browser, started if it isn't running.
func (h *browserHub) get(ctx context.Context, agent string, m *managedRuntime) (*browserRun, error) {
	ctx, cancel := context.WithTimeout(ctx, browserStart)
	defer cancel()
	for {
		h.mu.Lock()
		b := h.open[agent]
		var err error
		if b == nil {
			b, err = h.begin(agent, m)
		}
		ending := b != nil && b.ending
		if b != nil && !ending {
			b.used = time.Now()
		}
		h.mu.Unlock()
		if err != nil {
			return nil, err
		}
		wait := b.ready
		if ending {
			wait = b.gone // two of them would fight over one profile
		}
		select {
		case <-wait:
		case <-ctx.Done():
			if !ending {
				b.end()
			}
			return nil, plainError("The browser didn't start in time. Try again in a minute.")
		}
		if ending {
			continue
		}
		select {
		case <-b.gone:
			return nil, plainError("The browser couldn't start. Try again in a minute.")
		default:
			return b, nil
		}
	}
}

// begin starts one. The caller holds the lock.
func (h *browserHub) begin(agent string, m *managedRuntime) (*browserRun, error) {
	if len(h.open) >= browsersAtOnce {
		var spare *browserRun
		for _, b := range h.open {
			if b.ending {
				return nil, errBrowserFull // one is on its way out
			}
			if len(b.calls)+len(b.views) == 0 && time.Since(b.used) > browserSpare && (spare == nil || b.used.Before(spare.used)) {
				spare = b
			}
		}
		if spare == nil {
			return nil, errBrowserFull
		}
		spare.endLocked()
	}
	in, out, kill, err := h.start(m)
	if err != nil {
		return nil, err
	}
	b := &browserRun{hub: h, agent: agent, kill: kill, in: in, ready: make(chan struct{}), gone: make(chan struct{}),
		calls: map[string]chan browserSaid{}, views: map[string]*browserView{}, used: time.Now()}
	b.idle = time.AfterFunc(browserIdle, b.rest)
	h.open[agent] = b
	go b.listen(out)
	return b, nil
}

// close ends an agent's browser and waits for it.
func (h *browserHub) close(ctx context.Context, agent string) error {
	h.mu.Lock()
	b := h.open[agent]
	if b != nil {
		b.endLocked()
	}
	h.mu.Unlock()
	if b == nil {
		return nil
	}
	select {
	case <-b.gone:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (h *browserHub) running(agent string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	b := h.open[agent]
	return b != nil && !b.ending
}

// rest closes the browser once nobody has used it for a while.
func (b *browserRun) rest() {
	b.hub.mu.Lock()
	defer b.hub.mu.Unlock()
	if b.ending {
		return
	}
	left := browserIdle - time.Since(b.used)
	if len(b.calls)+len(b.views) > 0 {
		left = browserIdle
	}
	if left > 0 {
		b.idle.Reset(left)
		return
	}
	b.endLocked()
}

func (b *browserRun) end() {
	b.hub.mu.Lock()
	defer b.hub.mu.Unlock()
	b.endLocked()
}

// endLocked lets it save its sign-ins and tabs, and ends it if it won't.
func (b *browserRun) endLocked() {
	if b.ending {
		return
	}
	b.ending = true
	b.idle.Stop()
	for _, v := range b.views {
		v.end()
	}
	go b.in.Close()
	time.AfterFunc(12*time.Second, b.kill)
}

func (b *browserRun) tell(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	b.say.Lock()
	defer b.say.Unlock()
	if _, err = b.in.Write(append(raw, '\n')); err != nil {
		return errBrowserGone
	}
	return nil
}

func (b *browserRun) listen(out io.ReadCloser) {
	reader := bufio.NewReaderSize(out, 256<<10)
	started := false
	for {
		line, err := readLine(reader, browserLine)
		if err != nil {
			break
		}
		var said browserSaid
		if json.Unmarshal(bytes.TrimSpace(line), &said) != nil {
			break
		}
		if said.Failed != "" {
			log.Printf("browser of %s: %q", b.agent, limitText(said.Failed, 300))
			break
		}
		if said.Ready && !started {
			started = true
			close(b.ready)
		}
		b.heard(said)
	}
	b.end()
	b.kill()
	_ = out.Close()
	b.hub.mu.Lock()
	if b.hub.open[b.agent] == b {
		delete(b.hub.open, b.agent)
	}
	for _, v := range b.views {
		v.end()
	}
	close(b.gone)
	b.hub.mu.Unlock()
	if !started {
		close(b.ready)
	}
}

func (b *browserRun) heard(said browserSaid) {
	b.hub.mu.Lock()
	defer b.hub.mu.Unlock()
	if answer := b.calls[said.Call]; answer != nil {
		delete(b.calls, said.Call)
		answer <- said
	}
	if v := b.views[said.View]; v != nil && said.Out != nil {
		select {
		case v.out <- said:
		default:
			v.end() // it sends no more than a view has said it got
		}
	}
}

// call uses one tool.
func (b *browserRun) call(ctx context.Context, tool string, args json.RawMessage) ([]browserPart, error) {
	id, answer := randomID(), make(chan browserSaid, 1)
	b.hub.mu.Lock()
	b.calls[id] = answer
	b.hub.mu.Unlock()
	defer func() {
		b.hub.mu.Lock()
		defer b.hub.mu.Unlock()
		delete(b.calls, id)
		b.used = time.Now()
	}()
	if err := b.tell(map[string]any{"call": id, "tool": tool, "args": args}); err != nil {
		return nil, err
	}
	timer := time.NewTimer(browserCall)
	defer timer.Stop()
	select {
	case said := <-answer:
		if said.Error != "" {
			return nil, plainError(limitText(said.Error, 4000))
		}
		return said.Content, nil
	case <-b.gone:
		return nil, errBrowserGone
	case <-timer.C:
		go b.tell(map[string]any{"cancel": id})
		return nil, errBrowserSlow
	case <-ctx.Done():
		go b.tell(map[string]any{"cancel": id})
		return nil, ctx.Err()
	}
}

func (b *browserRun) watch(id string) (*browserView, error) {
	v := &browserView{out: make(chan browserSaid, 64), gone: make(chan struct{})}
	b.hub.mu.Lock()
	if b.ending || len(b.views) >= browserViews {
		b.hub.mu.Unlock()
		return nil, plainError("This browser is already open in too many windows. Close one first.")
	}
	b.views[id] = v
	b.hub.mu.Unlock()
	return v, b.tell(map[string]any{"view": id, "open": true})
}

func (b *browserRun) unwatch(id string) {
	b.hub.mu.Lock()
	delete(b.views, id)
	b.used = time.Now()
	b.hub.mu.Unlock()
	_ = b.tell(map[string]any{"view": id, "close": true})
}

// --- the owner's side ---

func init() {
	handle(browserPath, route{serve: (*server).handleBrowser})
	handle(browserViewPath, route{stream: true, serve: (*server).handleBrowserView})
}

// browserTrouble says why this agent has no browser, or "".
func (s *server) browserTrouble() string {
	m, ok := s.backend.(*managedRuntime)
	if !ok || m.computer == nil {
		return "The browser needs the Docker version of Azaris, in Live."
	}
	return m.computer.problem()
}

func (s *server) handleBrowser(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	trouble, hub := s.browserTrouble(), s.agents.browsers
	if r.Method == http.MethodGet {
		writeJSON(w, 200, map[string]any{"available": trouble == "", "reason": trouble, "open": hub.running(s.id)})
		return
	}
	var req struct {
		Action string            `json:"action"` // input, close or erase
		View   string            `json:"view"`
		Input  []json.RawMessage `json:"input"`
	}
	if !readBody(w, r, browserInput, &req) {
		return
	}
	switch req.Action {
	case "input":
		hub.mu.Lock()
		b := hub.open[s.id]
		if b != nil && b.views[req.View] == nil {
			b = nil
		}
		if b != nil {
			b.used = time.Now()
		}
		hub.mu.Unlock()
		if b == nil {
			writeError(w, 404, "The browser closed.")
			return
		}
		for _, in := range req.Input {
			if err := b.tell(map[string]any{"view": req.View, "in": in}); err != nil {
				writeError(w, 404, "The browser closed.")
				return
			}
		}
	case "close", "erase":
		if trouble != "" {
			writeError(w, 409, trouble)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		err := hub.close(ctx, s.id)
		if err == nil && req.Action == "erase" {
			_, err = s.backend.(*managedRuntime).disk().do(ctx, fsRequest{Op: "delete", Path: browserFolder})
			if errors.Is(err, errNoFile) {
				err = nil
			}
		}
		if !writePlain(w, err, "The browser didn't close. Try again in a minute.") {
			return
		}
	default:
		writeError(w, 400, "Unknown action.")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// handleBrowserView shows the agent's browser for as long as the page reads.
func (s *server) handleBrowserView(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	if trouble := s.browserTrouble(); trouble != "" {
		writeError(w, 409, trouble)
		return
	}
	b, err := s.agents.browsers.get(r.Context(), s.id, s.backend.(*managedRuntime))
	if !writePlain(w, err, "The browser couldn't start. Try again in a minute.") {
		return
	}
	id := randomID()
	v, err := b.watch(id)
	if v != nil {
		defer b.unwatch(id)
	}
	if !writePlain(w, err, "The browser closed. Try again.") {
		return
	}
	out, ok := openStream(w)
	if !ok || !out.send(map[string]string{"type": "view", "id": id}) {
		return
	}
	beat := time.NewTicker(eventKeepalive)
	defer beat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-v.gone:
			out.send(browserShow{Type: "closed"})
			return
		case said := <-v.out:
			if !slices.Contains([]string{"frame", "tabs", "health", "dialog", "select", "error"}, said.Out.Type) {
				said.Out = nil
			}
			if said.Out != nil && !out.send(said.Out) {
				return
			}
			if b.tell(map[string]any{"view": id, "got": said.Size}) != nil {
				return
			}
		case <-beat.C:
			if !out.write(": keepalive\n\n") {
				return
			}
		}
	}
}
