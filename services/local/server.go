package main

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const (
	statusTimeout = 3 * time.Second
	turnTimeout   = 2 * time.Hour
)

var sessionIDRE = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

type server struct {
	agents        *agentRegistry
	workspace     *workspace
	chats         *chats
	events        *eventHub
	id            string // this agent's, on /api/events
	prompts       promptRegistry
	updates       updateStore
	review        reviewStore
	tasks         teamTasks   // given to other agents
	notes         noteTimes   // about customers, sent to the owner's phone
	vault         secretVault // nil keeps secrets on the agent's computer
	profile       atomic.Pointer[agentInfo]
	newPath       string     // see newAgentFile
	user          *agentUser // this agent's Unix user; nil without separation
	sessions      *sessions
	webDir        string
	backend       backend
	hosts         map[string]bool // allowed Host header values
	origins       map[string]bool // allowed Origin header values for /api
	otherLoopback string          // where the browser looks for those first
	pageFrames    string          // addresses of the frames for pages an agent drew
	turnTimeout   time.Duration
}

func newServer(cfg config, b backend) *server {
	port := strconv.Itoa(cfg.Port)
	s := &server{
		workspace:     defaultWorkspace(b.Mode()),
		webDir:        cfg.WebDir,
		backend:       b,
		hosts:         map[string]bool{"127.0.0.1:" + port: true, "localhost:" + port: true},
		origins:       map[string]bool{"http://127.0.0.1:" + port: true, "http://localhost:" + port: true},
		pageFrames:    "http://*.localhost:" + port,
		otherLoopback: "[::1]:" + port,
		turnTimeout:   turnTimeout,
		sessions:      newSessions(cfg.Port),
	}
	if cfg.DevOrigin != "" {
		s.origins[cfg.DevOrigin] = true
	}
	s.id, s.events = defaultAgent, newEventHub()
	s.chats = newChats(s, "")
	s.openToolStores("")
	s.agents = newAgentRegistry(s)
	return s
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Frame-Options", "DENY")
	// Frames hold only what the app itself put there, so a page an agent drew
	// can't send its frame to a website.
	h.Set("Content-Security-Policy", "frame-src 'self' "+s.pageFrames+"; frame-ancestors 'none'")

	// Loopback peers only, and a Host we expect (blocks DNS rebinding).
	if containerReplay != "yes" && containerManaged != "yes" && !isLoopbackPeer(r.RemoteAddr) {
		writeError(w, http.StatusForbidden, "Only local connections are allowed.")
		return
	}
	if s.isPageFrame(r.Host) {
		s.servePageFrame(w, r)
		return
	}
	if r.URL.Path == pageFramePath && r.Host == s.otherLoopback {
		s.serveWhoAnswers(w, r)
		return
	}
	if !s.hosts[strings.ToLower(r.Host)] {
		writeError(w, http.StatusForbidden, "Unexpected Host header.")
		return
	}

	if r.URL.Path == appCallback {
		s.serveReturn(w, r)
		return
	}
	if r.URL.Path == accountReturn {
		s.serveAccountReturn(w, r)
		return
	}
	if r.URL.Path == chatgptCallback {
		s.serveChatGPTReturn(w, r)
		return
	}
	if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
		s.serveAPI(w, r)
		return
	}
	if r.URL.Path == "/enter" || (isPage(r.URL.Path) && !s.signedIn(r)) {
		s.serveSignIn(w, r)
		return
	}
	if r.URL.Path == pageFramePath {
		http.NotFound(w, r)
		return
	}
	s.serveStatic(w, r)
}

// isPage says whether a path shows the app itself, not one of its assets.
func isPage(p string) bool { return path.Ext(p) == "" || path.Ext(p) == ".html" }

func isLoopbackPeer(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (s *server) serveAPI(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// Same-origin only: no CORS headers are ever sent.
	if o := r.Header.Get("Origin"); o != "" && !s.origins[o] {
		writeError(w, http.StatusForbidden, "Cross-origin requests are not allowed.")
		return
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site == "cross-site" || site == "same-site" {
		writeError(w, http.StatusForbidden, "Cross-origin requests are not allowed.")
		return
	}
	rt, found := routes[r.URL.Path]
	if !rt.open {
		if !s.signedIn(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Open Azaris again to sign in.", "code": "signedOut"})
			return
		}
		s.sessions.renew(w, r)
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		// Browsers always send Origin on POST; requiring it closes form/no-cors gaps.
		if r.Header.Get("Origin") == "" {
			writeError(w, 403, "Origin header required.")
			return
		}
		if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); r.Method == http.MethodPost && (err != nil || mt != rt.takes() && !(mt == "multipart/form-data" && rt.upload)) {
			writeError(w, 415, "Expected JSON.")
			return
		}
	}
	if expected := r.Header.Get("X-Azaris-Workspace"); expected != "" && expected != s.agents.mode {
		writeError(w, 409, "Workspace mode changed. Reload the page.")
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "Not found.")
		return
	}
	if rt.shared {
		rt.serve(s, w, r)
		return
	}
	// Images, downloads and event streams are plain links, which cannot
	// send a header. They name the agent in the address.
	agent := r.Header.Get("X-Azaris-Agent")
	if agent == "" && r.Method == http.MethodGet {
		agent = r.URL.Query().Get("agent")
	}
	target := s.agents.acquire(agent)
	if target == nil {
		writeError(w, 404, "This agent is unavailable. Reload the page.")
		return
	}
	if rt.stream {
		target.use.RUnlock()
	} else {
		defer target.use.RUnlock()
	}
	rt.run(target.server, w, r)
}

func (s *server) handleStatus(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodHead) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), statusTimeout)
	defer cancel()
	status := map[string]any{
		"mode":       s.backend.Mode(),
		"connected":  s.backend.Connected(ctx),
		"managed":    s.workspace.managed,
		"configured": s.workspace.configured(),
	}
	if m, ok := s.backend.(*managedRuntime); ok {
		if trouble := m.computer.problem(); trouble != "" {
			status["computer"] = trouble
		}
	}
	writeJSON(w, http.StatusOK, status)
}

// serveStatic serves the built web app from webDir. os.Root confines every
// lookup to that directory (no ../ or symlink escapes); dotfiles and
// directory listings are never served. Unknown extensionless paths get
// index.html so client-side routes work.
func (s *server) serveStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Method not allowed.", http.StatusMethodNotAllowed)
		return
	}
	root, err := os.OpenRoot(s.webDir)
	if err != nil {
		http.Error(w, "The web app is not built yet. Build apps/web, or set AZARIS_WEB_DIR.", http.StatusServiceUnavailable)
		return
	}
	defer root.Close()

	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	for _, seg := range strings.Split(name, "/") {
		if strings.HasPrefix(seg, ".") {
			http.NotFound(w, r)
			return
		}
	}
	if name == "" {
		name = "index.html"
	}
	info, err := root.Stat(name)
	switch {
	case err == nil && info.IsDir():
		name = path.Join(name, "index.html")
		info, err = root.Stat(name)
	case errors.Is(err, fs.ErrNotExist) && path.Ext(name) == "":
		name = "index.html" // SPA fallback
		info, err = root.Stat(name)
	}
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	f, err := root.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	if path.Ext(name) == ".html" {
		w.Header().Set("Cache-Control", "no-cache")
	}
	http.ServeContent(w, r, name, info.ModTime(), f)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func logStartup(cfg config, addr string) {
	log.Printf("azaris local server on http://%s (mode %s, web %s)", addr, cfg.mode(), cfg.WebDir)
	if cfg.HermesBase != nil {
		log.Printf("live mode: Hermes at %s", cfg.HermesBase.Redacted())
	}
}
