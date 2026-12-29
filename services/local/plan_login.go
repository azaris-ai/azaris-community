package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// One interactive plan sign-in process at a time. The dialog ID binds submit
// and cancel to a specific attempt, including when two tabs race.
type planFlow struct {
	provider string
	id       string
	input    io.WriteCloser
	cancel   context.CancelFunc
	done     chan struct{}
	success  bool // read only after done closes
}

// Caller holds opMu.
func (s *planSessions) stopLogin() {
	if flow := s.login; flow != nil {
		s.login = nil
		flow.input.Close()
		flow.cancel()
		<-flow.done
	}
}

func claudeURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.EscapedPath() != "/oauth/authorize" || u.RawQuery == "" || u.Fragment != "" || strings.ContainsAny(raw, "\\ \t\r\n") {
		return false
	}
	switch u.Host {
	case "claude.ai", "platform.claude.com", "console.anthropic.com":
		return true
	}
	return false
}

func (s *planSessions) startLogin(ctx context.Context, n *nativeSession, id string) string {
	s.stopLogin()
	life, cancel := context.WithTimeout(s.ctx, 15*time.Minute)
	cmd := n.command(life, "web-login")
	input, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return ""
	}
	output, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		input.Close()
		if output != nil {
			output.Close()
		}
		cancel()
		return ""
	}
	f := &planFlow{provider: n.provider, id: id, input: input, cancel: cancel, done: make(chan struct{})}
	s.login = f
	link := make(chan string, 1)
	go func() {
		defer close(f.done)
		line, err := bufio.NewReader(io.LimitReader(output, 8192)).ReadString('\n')
		raw := strings.TrimSuffix(line, "\n")
		if err == nil && claudeURL(raw) {
			link <- raw
		} else {
			cancel()
		}
		f.success = cmd.Wait() == nil
		cancel()
	}()
	select {
	case u := <-link:
		return u
	case <-ctx.Done():
	case <-time.After(20 * time.Second):
	case <-f.done:
	}
	s.stopLogin()
	return ""
}

func (m *managedRuntime) servePlanLogin(w http.ResponseWriter, r *http.Request, provider string) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		writeError(w, 405, "POST required.")
		return
	}
	s := m.plans
	n := s.native[provider]
	if n == nil {
		writeError(w, 404, "This plan is unavailable.")
		return
	}
	var req struct {
		Action  string `json:"action"`
		Attempt string `json:"attempt"`
		Code    string `json:"code"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || !sessionIDRE.MatchString(req.Attempt) || (req.Action != "code" && req.Code != "") {
		writeError(w, 400, "Invalid sign-in request.")
		return
	}
	s.opMu.Lock()
	defer s.opMu.Unlock()
	if s.ctx.Err() != nil {
		writeError(w, 503, "Agent is shutting down.")
		return
	}
	same := s.login != nil && s.login.id == req.Attempt && s.login.provider == provider
	switch req.Action {
	case "start":
		link := s.startLogin(r.Context(), n, req.Attempt)
		if link == "" {
			writeError(w, 503, "The provider didn’t return a sign-in link. Try again.")
			return
		}
		writeJSON(w, 200, map[string]string{"url": link})
		return
	case "cancel":
		if same {
			s.stopLogin()
		}
	case "code":
		if !same {
			writeError(w, 409, "Sign-in expired. Start again.")
			return
		}
		if len(req.Code) == 0 || len(req.Code) > 512 || strings.IndexFunc(req.Code, func(c rune) bool { return c < 33 || c > 126 }) >= 0 {
			writeError(w, 400, "Paste the code Claude showed you.")
			return
		}
		f := s.login
		_, sendErr := io.WriteString(f.input, req.Code+"\n")
		if sendErr == nil {
			select {
			case <-f.done:
			case <-r.Context().Done():
				s.stopLogin()
				return
			case <-time.After(30 * time.Second):
				s.stopLogin()
				writeError(w, 504, "Sign-in timed out. Start again.")
				return
			}
		}
		s.stopLogin()
		if sendErr != nil || !f.success {
			writeError(w, 400, "Sign-in was unsuccessful. Start again.")
			return
		}
		n.usage.forget() // it may be another account now
		s.keepPass()
		// Recheck the CLI's subscription status before changing the billing source.
		m.opMu.Lock()
		code, msg := m.changeConnection(setupRequest{Provider: &n.provider})
		m.opMu.Unlock()
		s.announce()
		if code != 200 {
			writeError(w, code, msg)
			return
		}
	default:
		writeError(w, 400, "Unknown sign-in action.")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
