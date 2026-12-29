package main

// Sign-in with a Grok subscription, for this account's agents, through the
// Hermes image's own `xai-oauth` provider:
//
//	hermes auth add xai-oauth --type oauth --no-browser
//
// That command runs xAI's device-code flow and stores the session in
// $HERMES_HOME/auth.json (0600). Hermes then reads and refreshes it itself.
// This side only:
//
//   - starts and cancels that command, with a private HERMES_HOME (plan_store.go);
//   - relays the verification URL (allowlisted) and the short user code that
//     the user must type at xAI; both are meant to be shown to the user;
//   - reports whether auth.json holds a session, without returning, logging or
//     keeping any token;
//   - runs `hermes auth logout xai-oauth` to disconnect.
//
// Child output is never logged or relayed: errors map to fixed messages.

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	grokLoginTimeout  = 16 * time.Minute // Hermes itself gives up at 15
	grokLogoutTimeout = 60 * time.Second
	grokStopGrace     = 3 * time.Second
)

var (
	ansiRE     = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]`)
	userCodeRE = regexp.MustCompile(`^[A-Za-z0-9]{3,12}(-[A-Za-z0-9]{3,12}){0,3}$`)
	grokSecret = regexp.MustCompile(`(?i)(token|bearer|eyJ[A-Za-z0-9_-]{8,})`)
)

type grokStatus struct {
	Available bool   `json:"available"`
	Connected bool   `json:"connected"`
	State     string `json:"state"` // idle | pending | connected | error
	URL       string `json:"url,omitempty"`
	Code      string `json:"code,omitempty"`
	Message   string `json:"message,omitempty"`
	planAccount
}

type grokLogin struct {
	provider   managedProvider
	user       *agentUser // runs the CLI; the session file is its own
	dir        string     // the plans folder; "" = unavailable
	hermesHome string     // dir/hermes: the HERMES_HOME of the sign-in commands
	store      string     // the session file every agent shares; "" is the one in hermesHome

	// Fixed in production; tests swap them.
	hermesBin     string
	python        string // Hermes' own; "" finds it
	extraEnv      []string
	loginTimeout  time.Duration
	logoutTimeout time.Duration

	// onChange, if set, is called (without locks held) after a sign-in
	// completes or a disconnect clears the session, so the caller can
	// restart the agent's gateway on the new provider.
	onChange func(connected bool)
	// leave, if set, moves every agent off this plan before it is signed out.
	leave func() error

	ctx context.Context

	opMu sync.Mutex // serializes start, cancel, disconnect and Close

	mu      sync.Mutex // guards the fields below
	closed  bool
	run     *grokRun
	url     string
	code    string
	lastErr string // user-safe
	failure string // user-safe classification of the current run's output
}

type grokRun struct {
	cmd    *exec.Cmd
	cancel context.CancelFunc
	home   string        // where it signs in: the agent's own, or a side one while another session is in use
	done   chan struct{} // closed after the process exits
	read   chan struct{} // closed when its output has been scanned
}

// newGrokLogin returns the Grok sign-in handler. dir is the private plans
// folder; an empty dir makes the feature unavailable.
func newGrokLogin(ctx context.Context, dir string) *grokLogin {
	c := &grokLogin{
		provider:      grokProvider,
		dir:           dir,
		hermesBin:     "hermes",
		loginTimeout:  grokLoginTimeout,
		logoutTimeout: grokLogoutTimeout,
		ctx:           ctx,
	}
	if dir != "" {
		if !filepath.IsAbs(dir) {
			log.Printf("grok: managed dir is not absolute; Grok sign-in disabled")
			c.dir = ""
		} else {
			c.hermesHome = filepath.Join(dir, managedHermesDir)
		}
	}
	context.AfterFunc(ctx, c.Close)
	return c
}

func (c *grokLogin) available() bool { return c != nil && c.dir != "" }

// ensurePrivate creates dir and HERMES_HOME as 0700 and refuses symlinks, so
// the OAuth session can't be steered outside the agent's own volume.
func (c *grokLogin) ensurePrivate() error {
	if c.user != nil {
		return as(c.user, c.tightenAuthFile) // prepareAgent made the folders
	}
	for _, d := range []string{c.dir, c.hermesHome} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return err
		}
		fi, err := os.Lstat(d)
		if err != nil {
			return err
		}
		if fi.Mode()&os.ModeSymlink != 0 || !fi.IsDir() {
			return errors.New("managed dir is not a plain directory")
		}
		if err := os.Chmod(d, 0o700); err != nil {
			return err
		}
	}
	return c.tightenAuthFile()
}

func (c *grokLogin) authPath() string {
	return cmp.Or(c.store, filepath.Join(c.hermesHome, authStore))
}

// fileMode: the agents' Hermes reach the shared file as members of its group.
func (c *grokLogin) fileMode() os.FileMode {
	if c.store != "" && c.user != nil {
		return sharedFileMode
	}
	return 0o600
}

// tightenAuthFile keeps auth.json private (Hermes writes it so; this is a backstop).
func (c *grokLogin) tightenAuthFile() error {
	fi, err := os.Lstat(c.authPath())
	switch {
	case errors.Is(err, os.ErrNotExist):
		return nil
	case err != nil:
		return err
	case !fi.Mode().IsRegular():
		return errors.New("auth store is not a regular file")
	case fi.Mode().Perm()&^c.fileMode() != 0:
		return os.Chmod(c.authPath(), c.fileMode())
	}
	return nil
}

// Connected reports whether the session file holds a Grok OAuth session. Token values are checked for presence only and discarded.
func (c *grokLogin) Connected() bool {
	if !c.available() {
		return false
	}
	if home, err := os.Lstat(c.hermesHome); err != nil || !home.IsDir() {
		return false
	}
	fi, err := os.Lstat(c.authPath())
	if err != nil || !fi.Mode().IsRegular() || fi.Size() > 4<<20 {
		return false
	}
	var b []byte
	err = as(c.user, func() (err error) {
		b, err = os.ReadFile(c.authPath())
		return err
	})
	if err != nil {
		return false
	}
	type tok struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
	}
	var store struct {
		Providers map[string]struct {
			Tokens tok `json:"tokens"`
		} `json:"providers"`
		Pool map[string][]tok `json:"credential_pool"`
	}
	if json.Unmarshal(b, &store) != nil {
		return false
	}
	if p, ok := store.Providers[c.provider.Hermes]; ok && p.Tokens.AccessToken != "" && p.Tokens.RefreshToken != "" {
		return true
	}
	for _, e := range store.Pool[c.provider.Hermes] {
		if e.AccessToken != "" && e.RefreshToken != "" {
			return true
		}
	}
	return false
}

func (c *grokLogin) status() grokStatus {
	if !c.available() {
		return grokStatus{State: "idle", Message: "Grok sign-in is available only for agents running in Live mode."}
	}
	connected, account := c.Connected(), c.account()
	c.mu.Lock()
	defer c.mu.Unlock()
	st := grokStatus{Available: true, Connected: connected, planAccount: account}
	switch {
	case c.run != nil:
		st.State, st.URL, st.Code = "pending", c.url, c.code
		if st.Code == "" {
			st.Message = "Starting sign-in…"
		} else {
			st.Message = "Open the link, sign in to Grok and enter the code."
		}
	case c.lastErr != "":
		st.State, st.Message = "error", c.lastErr
	case connected:
		st.State = "connected"
	default:
		st.State = "idle"
	}
	return st
}

func (c *grokLogin) childEnv() []string { return c.childEnvIn(c.hermesHome) }

func (c *grokLogin) childEnvIn(home string) []string {
	env := []string{}
	for _, k := range []string{
		"PATH", "LANG", "LC_ALL", "TZ", "SSL_CERT_FILE", "SSL_CERT_DIR",
		"HERMES_PYTHON", "HERMES_RUNTIME_DIR", "XDG_RUNTIME_DIR",
		"PYTHONDONTWRITEBYTECODE",
	} {
		if v, ok := os.LookupEnv(k); ok {
			env = append(env, k+"="+v)
		}
	}
	env = append(env,
		"HOME="+home,
		"HERMES_HOME="+home,
		"HERMES_WRITE_SAFE_ROOT="+home,
		"HERMES_DASHBOARD=0",
		"PYTHONUNBUFFERED=1",
		"NO_COLOR=1",
		"TERM=dumb",
	)
	return append(env, c.extraEnv...)
}

// startIn begins a device-code sign-in. It is idempotent: a sign-in already in
// progress, or an existing session, is reported as-is. With again it signs in
// on the side, to replace the session in use once the new one is approved.
// Until then the agent keeps working on the old one.
func (c *grokLogin) startIn(again bool) (int, string) {
	c.opMu.Lock()
	defer c.opMu.Unlock()
	c.mu.Lock()
	closed, running := c.closed, c.run != nil
	c.mu.Unlock()
	switch {
	case closed || c.ctx.Err() != nil:
		return http.StatusServiceUnavailable, "Shutting down."
	case running:
		return 0, ""
	case !again && c.Connected():
		return 0, ""
	}
	home, err := c.hermesHome, c.ensurePrivate()
	if err == nil && again {
		home, err = c.sideHome()
	}
	if err != nil {
		log.Printf("grok: managed dir: %T", err)
		c.setErr("Couldn't prepare the private storage. Check the data volume.")
		return http.StatusInternalServerError, "Couldn't prepare the private storage."
	}

	rctx, cancel := context.WithTimeout(c.ctx, c.loginTimeout)
	cmd := exec.Command(c.hermesBin, "auth", "add", c.provider.Hermes,
		"--type", "oauth", "--no-browser", "--label", "azaris")
	cmd.Dir = home
	cmd.Env = c.childEnvIn(home)
	cmd.Stdin = nil
	pr, pw, err := os.Pipe()
	if err != nil {
		cancel()
		c.setErr("Couldn't start Grok sign-in.")
		return http.StatusInternalServerError, "Couldn't start Grok sign-in."
	}
	cmd.Stdout, cmd.Stderr = pw, pw
	setProcessGroup(cmd)
	runAs(c.user, cmd)
	if err := cmd.Start(); err != nil {
		pr.Close()
		pw.Close()
		cancel()
		log.Printf("grok: spawn hermes: %T", err)
		c.setErr("Couldn't start Grok sign-in. Is this agent running in Live mode?")
		return http.StatusInternalServerError, "Couldn't start Grok sign-in."
	}
	pw.Close()
	run := &grokRun{cmd: cmd, cancel: cancel, home: home, done: make(chan struct{}), read: make(chan struct{})}

	c.mu.Lock()
	c.run, c.url, c.code, c.lastErr, c.failure = run, "", "", "", ""
	c.mu.Unlock()

	go func() {
		<-rctx.Done()
		signalGroup(cmd, false)
		select {
		case <-run.done:
		case <-time.After(grokStopGrace):
			signalGroup(cmd, true)
		}
	}()
	go c.read(run, pr)
	go c.wait(run, rctx)
	return 0, ""
}

// read scans the CLI's output for the verification URL and user code, and
// classifies a failure line into a fixed message. Nothing is logged.
func (c *grokLogin) read(run *grokRun, r io.ReadCloser) {
	defer close(run.read)
	defer r.Close()
	sc := bufio.NewScanner(io.LimitReader(r, 1<<20))
	sc.Buffer(make([]byte, 4096), 64<<10)
	for sc.Scan() {
		line := strings.TrimSpace(ansiRE.ReplaceAllString(sc.Text(), ""))
		low := strings.ToLower(line)
		switch {
		case line == "":
			continue
		case strings.HasPrefix(line, "1. Open: "):
			c.mu.Lock()
			if c.run == run {
				c.url = grokVerificationLink(strings.TrimPrefix(line, "1. Open: "))
			}
			c.mu.Unlock()
		case strings.HasPrefix(line, "2. If prompted, enter code: "):
			code := strings.TrimPrefix(line, "2. If prompted, enter code: ")
			c.mu.Lock()
			if c.run == run && c.url != "" && userCodeRE.MatchString(code) && !grokSecret.MatchString(code) {
				c.code = code
			}
			c.mu.Unlock()
		case strings.HasPrefix(low, "login failed") || strings.Contains(low, "error"):
			msg := classifyGrokFailure(low)
			c.mu.Lock()
			if c.run == run {
				c.failure = msg
			}
			c.mu.Unlock()
		}
	}
	_, _ = io.Copy(io.Discard, r)
}

func classifyGrokFailure(low string) string {
	switch {
	case strings.Contains(low, "429") || strings.Contains(low, "rate-limit"):
		return "xAI is rate-limiting sign-ins right now. Wait a minute and try again."
	case strings.Contains(low, "timed out"):
		return "Sign-in timed out. Start again when you're ready."
	case strings.Contains(low, "name resolution") || strings.Contains(low, "connect") || strings.Contains(low, "network"):
		return "Couldn't reach xAI. Check this computer's internet connection."
	case strings.Contains(low, "denied") || strings.Contains(low, "access_denied"):
		return "Sign-in was declined at xAI."
	}
	return "Grok sign-in didn't finish. Try again."
}

func (c *grokLogin) wait(run *grokRun, rctx context.Context) {
	err := run.cmd.Wait()
	close(run.done)
	run.cancel()
	select { // a stray grandchild could hold the pipe open; don't wait on it forever
	case <-run.read:
	case <-time.After(2 * time.Second):
	}
	if run.home != c.hermesHome {
		if err == nil {
			err = c.adopt(run.home)
		}
		c.dropSideHome()
	}
	_ = c.tightenAuthFile()
	connected := c.Connected()

	c.mu.Lock()
	if c.run != run { // cancelled or superseded; the canceller set state
		c.mu.Unlock()
		return
	}
	c.run, c.url, c.code = nil, "", ""
	switch {
	case err == nil && connected:
		c.lastErr = ""
	case err == nil:
		c.lastErr = "Sign-in finished, but no Grok session was saved. Try again."
	case errors.Is(rctx.Err(), context.DeadlineExceeded):
		c.lastErr = "Sign-in timed out. Start again when you're ready."
	case c.closed || c.ctx.Err() != nil:
		c.lastErr = ""
	case c.failure != "":
		c.lastErr = c.failure
	default:
		c.lastErr = "Grok sign-in didn't finish. Try again."
	}
	cb := c.onChange
	c.mu.Unlock()
	if err == nil && connected && cb != nil {
		cb(true)
	}
}

// stopRunLocked ends a sign-in in progress and waits for it. Caller holds opMu.
func (c *grokLogin) stopRunLocked() {
	c.mu.Lock()
	run := c.run
	c.run, c.url, c.code = nil, "", ""
	c.mu.Unlock()
	if run == nil {
		return
	}
	run.cancel()
	<-run.done
}

func (c *grokLogin) cancel() {
	c.opMu.Lock()
	defer c.opMu.Unlock()
	c.stopRunLocked()
	c.mu.Lock()
	c.lastErr = ""
	c.mu.Unlock()
}

// disconnect cancels any sign-in and removes the session with Hermes' own
// logout. Idempotent. No agent may run on it any more.
func (c *grokLogin) disconnect() (int, string) {
	c.opMu.Lock()
	defer c.opMu.Unlock()
	c.stopRunLocked()
	c.mu.Lock()
	c.lastErr = ""
	closed := c.closed
	c.mu.Unlock()
	if !c.Connected() {
		return 0, ""
	}
	if closed || c.ctx.Err() != nil {
		return http.StatusServiceUnavailable, "Shutting down."
	}
	ctx, cancel := context.WithTimeout(c.ctx, c.logoutTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.hermesBin, "auth", "logout", c.provider.Hermes)
	cmd.Dir = c.hermesHome
	cmd.Env = c.childEnv()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, nil, nil
	setProcessGroup(cmd)
	runAs(c.user, cmd)
	cmd.Cancel = func() error { signalGroup(cmd, true); return nil }
	if err := cmd.Run(); err != nil {
		log.Printf("grok: logout: %T", err)
	}
	if c.Connected() {
		c.setErr("Couldn't remove the Grok session. Try again.")
		return http.StatusInternalServerError, "Couldn't remove the Grok session."
	}
	c.mu.Lock()
	cb := c.onChange
	c.mu.Unlock()
	if cb != nil {
		cb(false)
	}
	return 0, ""
}

func (c *grokLogin) setErr(msg string) {
	c.mu.Lock()
	c.lastErr = msg
	c.mu.Unlock()
}

// Close stops any sign-in in progress. Safe to call more than once. A saved
// session is kept; use disconnect to remove it.
func (c *grokLogin) Close() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	c.opMu.Lock()
	defer c.opMu.Unlock()
	c.stopRunLocked()
}

type grokRequest struct {
	Action string `json:"action"`
	// Again signs in anew while a session is in use, to renew an expired one
	// or switch accounts.
	Again bool `json:"again"`
}

// ServeHTTP handles GET and POST /api/subscriptions/supergrok. The caller has
// already applied the server's loopback, Host and Origin checks and picked
// the agent.
func (c *grokLogin) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path != "/api/subscriptions/"+c.provider.ID {
		writeError(w, http.StatusNotFound, "Not found.")
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		writeJSON(w, http.StatusOK, c.status())
		return
	case http.MethodPost:
	default:
		w.Header().Set("Allow", "GET, HEAD, POST")
		writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if r.Header.Get("Origin") == "" {
		writeError(w, http.StatusForbidden, "Origin header required.")
		return
	}
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json.")
		return
	}
	var req grokRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "Request body must be JSON: {action}.")
		return
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "Request body must be a single JSON object.")
		return
	}
	if !c.available() {
		writeJSON(w, http.StatusConflict, c.status())
		return
	}
	var code int
	switch req.Action {
	case "start":
		code, _ = c.startIn(req.Again)
	case "cancel":
		c.cancel()
	case "disconnect":
		if c.leave != nil {
			if err := c.leave(); err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
		}
		code, _ = c.disconnect()
	default:
		writeError(w, http.StatusBadRequest, "action must be start, cancel or disconnect.")
		return
	}
	if code == 0 {
		code = http.StatusOK
	}
	writeJSON(w, code, c.status())
}
