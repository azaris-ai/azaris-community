package main

// The owner's Mac, for their agents. The Azaris app connects to this server,
// says which of its tools the owner switched on, and carries out the calls.
// Every rule about files, permissions and approvals is the app's: this server
// only passes calls on, and has no way to approve one.
//
// The app opens one long request, POST /api/mac/link, on the strength of a
// one-time code that only someone who can run commands as this server's user
// can make (session.go). It doesn't send the code: another program may have
// taken this port. It names the code by a hash, and this server proves that it
// knows it in the first event, before the app says or does anything. The key
// for what the app sends back comes from the code too, and is never sent. A
// signed-in page has none of this, so it can't pass for the app.

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	macCallsPerAgent = 16
	macCallsWaiting  = 128
	macAnswerLimit   = 48 << 20 // a screenshot of a big display, as base64
	macHelloLimit    = 256 << 10
	macGrace         = 5 * time.Second // for the app's own "out of time"

	macLinkPath   = "/api/mac/link"
	macAnswerPath = "/api/mac/answer"
	macFilePath   = "/api/mac/file"
)

var (
	errMacAway = errors.New("the app isn't connected")
	errMacBusy = errors.New("too many calls at once")
	errMacLate = errors.New("no answer in time")
	errMacLost = errors.New("the app went away during the call")
)

// macOffer is what the app says about the Mac.
type macOffer struct {
	Name  string   `json:"name"`
	Tools []string `json:"tools"` // the ones the owner switched on
	Roots []string `json:"roots"` // shared folders, as the owner sees them
}

var macToolName = regexp.MustCompile(`^local_[a-z_]{1,40}$`)

// clean drops what a tool list or a description can't hold.
func (o macOffer) clean() macOffer {
	line := func(s string, n int) string { return strings.Join(strings.Fields(limitText(senderName(s), n)), " ") }
	out := macOffer{Name: line(o.Name, 60), Tools: []string{}, Roots: []string{}}
	if out.Name == "" {
		out.Name = "The owner's Mac"
	}
	for _, name := range o.Tools {
		if macToolName.MatchString(name) && !slices.Contains(out.Tools, name) && len(out.Tools) < 100 {
			out.Tools = append(out.Tools, name)
		}
	}
	slices.Sort(out.Tools)
	for _, root := range o.Roots {
		root = strings.Join(strings.Fields(limitText(root, 200)), " ")
		if root != "" && len(out.Roots) < 50 {
			out.Roots = append(out.Roots, root)
		}
	}
	return out
}

func (o macOffer) same(other macOffer) bool {
	return o.Name == other.Name && slices.Equal(o.Tools, other.Tools) && slices.Equal(o.Roots, other.Roots)
}

type macCall struct {
	Type       string          `json:"type"`
	ID         string          `json:"id"`
	AgentID    string          `json:"agent_id"`
	AgentName  string          `json:"agent_name"`
	Tool       string          `json:"tool"`
	Args       json.RawMessage `json:"args"`
	DeadlineMS int64           `json:"deadline_ms"`
}

type macResult struct {
	ID      string            `json:"id"`
	OK      bool              `json:"ok"`
	Content []json.RawMessage `json:"content"`
	Error   *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// macLink is one connection of the app.
type macLink struct {
	key  string
	out  chan any
	gone chan struct{}
	once sync.Once
}

func (l *macLink) close() { l.once.Do(func() { close(l.gone) }) }

func (l *macLink) send(v any) bool {
	select {
	case <-l.gone:
		return false
	case l.out <- v:
		return true
	default:
		return false
	}
}

// cancel ends a call on the Mac. If that can't be said, the connection goes,
// which ends everything there.
func (l *macLink) cancel(id string) {
	if !l.send(map[string]string{"type": "cancel", "id": id}) {
		l.close()
	}
}

type macHub struct {
	mu      sync.Mutex
	dir     string // "" keeps it in memory
	id      string // this workspace's, so the app never takes another for it
	offer   macOffer
	link    *macLink
	waiting map[string]chan macResult
	running map[string]int // calls by agent
	files   map[string]*macTransfer
	landing map[string]bool // files on their way to an agent
	watch   map[int]func()
	nextID  int
}

func newMacHub() *macHub {
	return &macHub{id: randomToken(16), offer: macOffer{}.clean(), waiting: map[string]chan macResult{}, running: map[string]int{},
		files: map[string]*macTransfer{}, landing: map[string]bool{}, watch: map[int]func(){}}
}

// open reads what the Mac offered last, so an agent keeps its tools while the
// app is closed and can say that it has to be opened.
func (h *macHub) open(dir string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.dir = dir
	if err := os.RemoveAll(h.copies()); err != nil {
		return err
	}
	idFile := filepath.Join(dir, "workspace-id")
	id, err := os.ReadFile(idFile)
	if ignoreMissing(err) != nil {
		return err
	}
	if len(id) > 0 {
		h.id = string(id)
	} else if err := writePrivateFile(idFile, []byte(h.id)); err != nil {
		return err
	}
	raw, err := os.ReadFile(filepath.Join(dir, "mac.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var saved macOffer
	if json.Unmarshal(raw, &saved) == nil {
		h.offer = saved.clean()
	}
	return nil
}

// copies is where files wait for the app to fetch them.
func (h *macHub) copies() string { return filepath.Join(h.dir, "mac-files") }

func (h *macHub) now() (offer macOffer, connected bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.offer, h.link != nil
}

func (h *macHub) onChange(fn func()) (stop func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.nextID++
	id := h.nextID
	h.watch[id] = fn
	return func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.watch, id)
	}
}

func (h *macHub) setOffer(l *macLink, offer macOffer) {
	offer = offer.clean()
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.link != l || h.offer.same(offer) {
		return
	}
	h.offer = offer
	if h.dir != "" {
		raw, _ := json.Marshal(offer)
		if err := writePrivateFile(filepath.Join(h.dir, "mac.json"), raw); err != nil {
			log.Printf("mac: could not save what it offers (%T)", err)
		}
	}
	for _, fn := range h.watch {
		fn()
	}
}

// connect replaces the app's connection before this one, if any.
func (h *macHub) connect(key string) *macLink {
	l := &macLink{key: key, out: make(chan any, macCallsWaiting), gone: make(chan struct{})}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.link != nil {
		h.link.close()
	}
	h.link = l
	return l
}

func (h *macHub) disconnect(l *macLink) {
	l.close()
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.link == l {
		h.link = nil
	}
}

// from is the connection a request belongs to.
func (h *macHub) from(r *http.Request) *macLink {
	key, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	h.mu.Lock()
	defer h.mu.Unlock()
	if !ok || h.link == nil || subtle.ConstantTimeCompare([]byte(key), []byte(h.link.key)) != 1 {
		return nil
	}
	return h.link
}

// call has the Mac carry out one tool and waits for the answer.
func (h *macHub) call(ctx context.Context, agent, name, tool string, args json.RawMessage, limit time.Duration) (macResult, error) {
	h.mu.Lock()
	l := h.link
	if l == nil {
		h.mu.Unlock()
		return macResult{}, errMacAway
	}
	if h.running[agent] >= macCallsPerAgent {
		h.mu.Unlock()
		return macResult{}, errMacBusy
	}
	id, answer := randomID(), make(chan macResult, 1)
	h.running[agent]++
	h.waiting[id] = answer
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.waiting, id)
		if h.running[agent]--; h.running[agent] <= 0 {
			delete(h.running, agent)
		}
	}()
	if !l.send(macCall{"call", id, agent, name, tool, args, limit.Milliseconds()}) {
		return macResult{}, errMacBusy
	}
	timer := time.NewTimer(limit + macGrace)
	defer timer.Stop()
	select {
	case res := <-answer:
		return res, nil
	case <-l.gone:
		return macResult{}, errMacLost
	case <-timer.C:
		l.cancel(id)
		return macResult{}, errMacLate
	case <-ctx.Done(): // the owner stopped the reply
		l.cancel(id)
		return macResult{}, ctx.Err()
	}
}

func (h *macHub) answered(res macResult) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if answer := h.waiting[res.ID]; answer != nil {
		delete(h.waiting, res.ID)
		answer <- res
	}
}

func init() {
	handle(macLinkPath, route{shared: true, open: true, serve: (*server).handleMacLink})
	handle(macAnswerPath, route{shared: true, open: true, serve: (*server).handleMacAnswer})
	handle(macFilePath, route{shared: true, open: true, serve: (*server).handleMacFile})
}

const msgMacCode = "The app has to connect again."

// macProof is what only someone who knows the code can say about nonce.
func macProof(secret, what, nonce string) string {
	sum := hmac.New(sha256.New, []byte(secret))
	sum.Write([]byte("azaris-mac-" + what + ":" + nonce))
	return hex.EncodeToString(sum.Sum(nil))
}

func (s *server) handleMacLink(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodPost) {
		return
	}
	var req struct {
		ID    string `json:"id"`
		Nonce string `json:"nonce"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, macHelloLimit))
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || !codePattern.MatchString(req.Nonce) {
		writeError(w, 400, "Expected a sign-in code.")
		return
	}
	if !s.usesMac() {
		writeError(w, 409, "This workspace can't use a Mac.")
		return
	}
	secret, ok := s.sessions.spendUnseen(req.ID)
	if !ok {
		if s.sessions.tooMany() {
			writeError(w, 429, "Too many tries. Wait a minute.")
			return
		}
		writeError(w, 403, msgMacCode)
		return
	}
	h := s.agents.mac
	l := h.connect(macProof(secret, "key", req.Nonce))
	defer h.disconnect(l)
	out, ok := openStream(w)
	if !ok || !out.send(map[string]string{"type": "ready", "workspace": h.id, "proof": macProof(secret, "server", req.Nonce+":"+h.id)}) {
		return
	}
	beat := time.NewTicker(eventKeepalive)
	defer beat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-l.gone:
			return
		case v := <-l.out:
			if !out.send(v) {
				return
			}
		case <-beat.C:
			if !out.write(": keepalive\n\n") {
				return
			}
		}
	}
}

// usesMac: the small model of a Local workspace has no tools, and Replay runs
// nothing.
func (s *server) usesMac() bool {
	m, ok := s.backend.(*managedRuntime)
	return ok && m.memory == nil
}

// handleMacAnswer takes the result of a call, or a new offer.
func (s *server) handleMacAnswer(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodPost) {
		return
	}
	l := s.agents.mac.from(r)
	if l == nil {
		writeError(w, 403, msgMacCode)
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(2 * time.Minute))
	var req struct {
		Offer  *macOffer  `json:"offer"`
		Result *macResult `json:"result"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, macAnswerLimit)).Decode(&req) != nil {
		writeError(w, 400, "Expected a result.")
		return
	}
	if req.Offer != nil {
		s.agents.mac.setOffer(l, *req.Offer)
	}
	if req.Result != nil {
		s.agents.mac.answered(*req.Result)
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
