package main

// Who may use this server. Every /api route needs a signed-in browser unless
// its route is marked open. Signing in takes a link with a one-time code,
// which only someone who can already run commands as the server's user can
// make: the server prints one when it starts, and `azaris open-link` prints
// one on request. The browser then holds a random cookie. Only hashes of the
// cookie and the code are ever stored.
//
// Without this, anything that can reach the port could use the owner's
// accounts, including a command the agent runs. Replay holds nothing worth
// protecting and has no sign-in.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sessionLife   = 400 * 24 * time.Hour // the longest a browser keeps a cookie
	sessionRenew  = 24 * time.Hour
	maxSessions   = 50
	linkLife      = 2 * time.Minute
	firstLinkLife = 15 * time.Minute // printed at startup, read a little later
	badCodeLimit  = 10               // wrong codes a minute
)

var codePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

type sessions struct {
	mu    sync.Mutex
	port  string
	dir   string           // "" until open; then sessions.json and signin/ live here
	seen  map[string]int64 // SHA-256 of the cookie -> last renewed, Unix ms
	codes map[string]int64 // the same for codes made before open, or without a folder
	wrong []time.Time
}

func newSessions(port int) *sessions {
	return &sessions{port: strconv.Itoa(port), seen: map[string]int64{}, codes: map[string]int64{}}
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// open keeps sessions in dir, so a restart does not sign anybody out.
func (s *sessions) open(dir string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Join(dir, "signin"), 0o700); err != nil {
		return err
	}
	s.dir = dir
	raw, err := os.ReadFile(filepath.Join(dir, "sessions.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if json.Unmarshal(raw, &s.seen) != nil || s.seen == nil {
		s.seen = map[string]int64{} // everyone signs in again
	}
	return nil
}

func (s *sessions) cookieName() string { return "azaris_" + s.port }

func (s *sessions) valid(r *http.Request) bool {
	_, ok := s.find(r)
	return ok
}

func (s *sessions) find(r *http.Request) (string, bool) {
	for _, c := range r.CookiesNamed(s.cookieName()) {
		if !codePattern.MatchString(c.Value) {
			continue
		}
		hash := hashToken(c.Value)
		s.mu.Lock()
		at, ok := s.seen[hash]
		s.mu.Unlock()
		if ok && time.Since(time.UnixMilli(at)) < sessionLife {
			return c.Value, true
		}
	}
	return "", false
}

// renew keeps a browser that is used signed in.
func (s *sessions) renew(w http.ResponseWriter, r *http.Request) {
	token, ok := s.find(r)
	if !ok {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	hash := hashToken(token)
	at, ok := s.seen[hash]
	if !ok || time.Since(time.UnixMilli(at)) < sessionRenew {
		return
	}
	s.seen[hash] = time.Now().UnixMilli()
	if err := s.saveLocked(); err != nil {
		log.Printf("sign-in: could not renew a session (%T)", err)
		return
	}
	s.setCookie(w, token, int(sessionLife.Seconds()))
}

func (s *sessions) setCookie(w http.ResponseWriter, token string, age int) {
	http.SetCookie(w, &http.Cookie{Name: s.cookieName(), Value: token, Path: "/", MaxAge: age, HttpOnly: true, SameSite: http.SameSiteStrictMode})
}

func (s *sessions) saveLocked() error {
	for hash, at := range s.seen {
		if time.Since(time.UnixMilli(at)) >= sessionLife {
			delete(s.seen, hash)
		}
	}
	for len(s.seen) > maxSessions {
		oldest := ""
		for hash, at := range s.seen {
			if oldest == "" || at < s.seen[oldest] {
				oldest = hash
			}
		}
		delete(s.seen, oldest)
	}
	if s.dir == "" {
		return nil
	}
	raw, err := json.Marshal(s.seen)
	if err != nil {
		return err
	}
	return writePrivateFile(filepath.Join(s.dir, "sessions.json"), raw)
}

// link makes a one-time sign-in address.
func (s *sessions) link(life time.Duration) (string, error) {
	code, until := randomToken(32), time.Now().Add(life).UnixMilli()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.dir == "" {
		s.codes[hashToken(code)] = until
	} else if err := saveCode(s.dir, code, until); err != nil {
		return "", err
	}
	return "http://127.0.0.1:" + s.port + "/enter#" + code, nil
}

func saveCode(dir, code string, until int64) error {
	dir = filepath.Join(dir, "signin")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > time.Hour {
			os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	// An empty file, dated the moment the code stops working: one fits on a
	// full disk, where somebody may have to sign in to make room.
	path := filepath.Join(dir, hashToken(code))
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	at := time.UnixMilli(until)
	return errors.Join(f.Close(), os.Chtimes(path, at, at))
}

// spend uses up a code. It works once: whoever deletes it has it.
func (s *sessions) spend(code string) bool {
	if !codePattern.MatchString(code) {
		return false
	}
	hash := hashToken(code)
	s.mu.Lock()
	defer s.mu.Unlock()
	if until, ok := s.codes[hash]; ok {
		delete(s.codes, hash)
		return time.Now().UnixMilli() < until
	}
	if s.dir == "" {
		return false
	}
	path := filepath.Join(s.dir, "signin", hash)
	info, err := os.Lstat(path)
	return err == nil && os.Remove(path) == nil && time.Now().Before(info.ModTime())
}

// spendUnseen uses up a code for a program that may not send it before it knows
// who listens here. id is the hash of the hash this server keeps, and the hash
// is what both then prove they know.
func (s *sessions) spendUnseen(id string) (secret string, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for hash, until := range s.codes {
		if hashToken(hash) == id {
			delete(s.codes, hash)
			return hash, time.Now().UnixMilli() < until
		}
	}
	if s.dir == "" {
		return "", false
	}
	dir := filepath.Join(s.dir, "signin")
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if hashToken(e.Name()) == id {
			info, err := e.Info()
			return e.Name(), err == nil && os.Remove(filepath.Join(dir, e.Name())) == nil && time.Now().Before(info.ModTime())
		}
	}
	return "", false
}

func (s *sessions) signIn(w http.ResponseWriter) {
	token := randomToken(32)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seen[hashToken(token)] = time.Now().UnixMilli()
	if err := s.saveLocked(); err != nil {
		// It counts until the server stops. On a full disk that is time to make room.
		log.Printf("sign-in: could not save a session (%T)", err)
	}
	s.setCookie(w, token, int(sessionLife.Seconds()))
}

// tooMany counts a wrong code. A right one always works, so nobody can lock
// the owner out by guessing.
func (s *sessions) tooMany() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	recent := s.wrong[:0]
	for _, at := range s.wrong {
		if time.Since(at) < time.Minute {
			recent = append(recent, at)
		}
	}
	s.wrong = append(recent, time.Now())
	if len(s.wrong) > badCodeLimit {
		s.wrong = s.wrong[1:]
		return true
	}
	return false
}

func init() {
	handle("/api/hello", route{shared: true, open: true, serve: (*server).handleHello})
	handle("/api/session", route{shared: true, open: true, serve: (*server).handleSession})
}

// signedIn fails closed: only a server that holds nothing private skips it.
func (s *server) signedIn(r *http.Request) bool {
	return s.backend.Mode() == "replay" || s.sessions.valid(r)
}

// handleHello lets the desktop app and scripts recognize this server before
// anyone has signed in. It must never say more than this.
func (s *server) handleHello(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodHead) {
		return
	}
	kind := s.agents.mode
	if m, ok := s.backend.(*managedRuntime); ok {
		kind = "live"
		if m.memory != nil {
			kind = "local"
		}
	}
	writeJSON(w, 200, map[string]any{"app": "azaris-community", "kind": kind, "version": version, "signedIn": s.signedIn(r)})
}

func (s *server) handleSession(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodPost) {
		return
	}
	var req struct {
		Code    string `json:"code"`
		SignOut bool   `json:"signOut"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || (req.Code == "") != req.SignOut {
		writeError(w, 400, "Expected a sign-in code.")
		return
	}
	if req.SignOut {
		if token, ok := s.sessions.find(r); ok {
			s.sessions.mu.Lock()
			delete(s.sessions.seen, hashToken(token))
			err := s.sessions.saveLocked()
			s.sessions.mu.Unlock()
			if err != nil {
				writeError(w, 500, "Could not sign out.")
				return
			}
		}
		s.sessions.setCookie(w, "", -1)
		writeJSON(w, 200, map[string]bool{"signedIn": false})
		return
	}
	if !s.sessions.spend(req.Code) {
		if s.sessions.tooMany() {
			writeError(w, 429, "Too many tries. Wait a minute, then use a new link.")
			return
		}
		writeError(w, 403, "This link was already used or has expired. Make a new one.")
		return
	}
	s.sessions.signIn(w)
	writeJSON(w, 200, map[string]bool{"signedIn": true})
}

// serveSignIn is the page a browser gets until it is signed in. It tries the
// code in its own address, then says how to get one.
func (s *server) serveSignIn(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(405)
		return
	}
	nonce := randomToken(16)
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", "default-src 'none'; connect-src 'self'; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'")
	how := `In the Azaris desktop app, choose <b>Window → Open in Browser</b>. Otherwise run <code>make open</code> in the Azaris folder, or this command:</p><pre>docker exec $(docker ps -q --filter publish=` + s.sessions.port + `) azaris open-link</pre>`
	if m, ok := s.backend.(*managedRuntime); !ok {
		how = `The terminal where you started Azaris shows a sign-in link. Stop and start it again for a new one.</p>`
	} else if m.memory != nil {
		how = `In the Azaris desktop app, choose <b>Window → Open in Browser</b>. Otherwise run <code>make open workspace=local</code> in the Azaris folder, or this command:</p><pre>docker exec $(docker ps -q --filter label=com.docker.compose.service=desktop) azaris open-link</pre>`
	}
	fmt.Fprint(w, strings.NewReplacer("{nonce}", nonce, "{how}", how).Replace(signInPage))
}

const signInPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Open Azaris</title>
<style nonce="{nonce}">
:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0d;color:#ededf0;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{width:min(460px,calc(100vw - 40px))}h1{font-size:20px;font-weight:600;margin:0 0 8px}p{color:#a3a3ad;margin:0 0 14px}code,pre{font:13px/1.5 ui-monospace,Menlo,monospace;color:#ededf0}
pre{background:#17171b;border:1px solid #2a2a31;border-radius:10px;padding:12px;margin:0 0 14px;white-space:pre-wrap;word-break:break-all}
input{box-sizing:border-box;width:100%;padding:10px 12px;border-radius:10px;border:1px solid #2a2a31;background:#17171b;color:inherit;font:inherit}
input:focus-visible{outline:2px solid #6d8dff;outline-offset:1px}#error{color:#ff9c9c;min-height:1.5em;margin-top:10px}[hidden]{display:none}
</style></head><body><main>
<div id="wait"><p>Opening Azaris…</p></div>
<div id="help" hidden><h1>Open Azaris with a sign-in link</h1><p>{how}
<p>Open the link it prints, or paste it here.</p><form id="form"><input id="link" aria-label="Sign-in link" autocomplete="off" spellcheck="false" placeholder="http://127.0.0.1/enter#…"></form>
<p id="error" role="alert"></p></div>
</main><noscript><p>Azaris needs JavaScript.</p></noscript>
<script nonce="{nonce}">
const $ = id => document.getElementById(id)
// Two slashes in front would name another website.
const target = location.pathname === '/enter' ? '/' : '/' + (location.pathname + location.search).replace(/^[\/\\]+/, '')
const help = text => { $('wait').hidden = true; $('help').hidden = false; $('error').textContent = text || ''; $('link').focus() }
async function enter(code) {
  try {
    const res = await fetch('/api/session', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({code})})
    if (res.ok) return location.replace(target)
    help((await res.json()).error)
  } catch { help('Azaris is not answering. Check that it is running.') }
}
const code = location.hash.slice(1)
if (location.pathname === '/enter' && code) {
  history.replaceState(null, '', '/enter')
  enter(code)
} else {
  // A link from another site arrives without the cookie. Look again from here.
  fetch('/api/hello').then(res => res.json()).then(hello => hello.signedIn ? location.replace(target) : help(), () => help())
}
$('form').onsubmit = event => { event.preventDefault(); enter($('link').value.trim().split('#').pop()) }
</script></body></html>
`

// openLink is `azaris open-link`: a new sign-in address on stdout. The
// server must be able to read what this writes, so it runs only as the user
// that owns the server's folder.
func openLink(getenv func(string) string, out io.Writer) error {
	cfg, err := loadConfig(getenv)
	if err != nil {
		return err
	}
	dir := getenv("AZARIS_MANAGED_DIR")
	if dir == "" {
		return errors.New("this copy of Azaris prints its sign-in link when it starts")
	}
	dir = filepath.Join(dir, managedStateDir)
	info, err := os.Stat(dir)
	if err != nil {
		return errors.New("Azaris has not started yet. Try again in a moment")
	}
	if !ownedByMe(info) {
		return errors.New("only the user that runs Azaris can make a sign-in link")
	}
	code := randomToken(32)
	if err := saveCode(dir, code, time.Now().Add(linkLife).UnixMilli()); err != nil {
		return errors.New("the sign-in link could not be saved. Check that the disk with the azaris-live-data volume has free space")
	}
	_, err = fmt.Fprintf(out, "http://127.0.0.1:%d/enter#%s\n", cfg.Port, code)
	return err
}
