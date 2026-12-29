package main

// Claude Code renews its sign-in with a token that works once, and it knows of
// no store that several users share. So its sign-in stays in the plans folder,
// where only this server has Claude Code renew it, and each agent gets a pass:
// the same file without the token that renews it. A pass lasts some hours, and
// Claude Code takes a new one up by itself.

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

const (
	claudeLogin   = ".credentials.json"
	claudeAccount = ".claude.json"
	passCheck     = 30 * time.Second
	passAhead     = 4*time.Minute + 30*time.Second // Claude Code renews in the last five
	passRetry     = time.Minute
)

// claudeSignIn is what Claude Code keeps of a sign-in.
type claudeSignIn struct {
	fields map[string]json.RawMessage
	who    json.RawMessage // the account, without tokens
}

func (c *claudeSignIn) renews() bool {
	var token string
	return c != nil && json.Unmarshal(c.fields["refreshToken"], &token) == nil && token != ""
}

func (c *claudeSignIn) ends() time.Time {
	var ms int64
	_ = json.Unmarshal(c.fields["expiresAt"], &ms)
	return time.UnixMilli(ms)
}

// pass is the sign-in without what renews it.
func (c *claudeSignIn) pass() []byte {
	fields := map[string]json.RawMessage{}
	for _, name := range []string{"accessToken", "expiresAt", "scopes", "subscriptionType", "rateLimitTier"} {
		if v, ok := c.fields[name]; ok {
			fields[name] = v
		}
	}
	raw, _ := json.Marshal(map[string]any{"claudeAiOauth": fields})
	return raw
}

// readClaude gives nil when nobody is signed in.
func readClaude(dir string, u *agentUser) (found *claudeSignIn, err error) {
	err = as(u, func() error {
		raw, err := os.ReadFile(filepath.Join(dir, claudeLogin))
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		var file struct {
			OAuth map[string]json.RawMessage `json:"claudeAiOauth"`
		}
		if json.Unmarshal(raw, &file) == nil && file.OAuth["accessToken"] != nil {
			found = &claudeSignIn{fields: file.OAuth, who: readState(dir)["oauthAccount"]}
		}
		return nil
	})
	return found, err
}

func readState(dir string) map[string]json.RawMessage {
	state := map[string]json.RawMessage{}
	if raw, err := os.ReadFile(filepath.Join(dir, claudeAccount)); err != nil || json.Unmarshal(raw, &state) != nil || state == nil {
		return map[string]json.RawMessage{}
	}
	return state
}

// sameAccount leaves out what Claude Code notes there as it learns it.
func sameAccount(a, b json.RawMessage) bool {
	var x, y struct{ AccountUUID, OrganizationUUID string }
	_, _ = json.Unmarshal(a, &x), json.Unmarshal(b, &y)
	return (a == nil) == (b == nil) && x == y
}

func (s *planSessions) claudeHome() string { return filepath.Join(s.dir, claudeDir) }

func (m *managedRuntime) claudeHome() string { return filepath.Join(m.stateDir, claudeDir) }

// takeClaude moves the sign-in an agent made itself. Caller holds passMu.
func (s *planSessions) takeClaude(m *managedRuntime) error {
	if err := as(m.user, func() error { return os.MkdirAll(m.claudeHome(), 0o700) }); err != nil {
		return err
	}
	own, err := readClaude(m.claudeHome(), m.user)
	if err != nil || !own.renews() {
		return err
	}
	if now, err := readClaude(s.claudeHome(), s.user); err != nil || now != nil {
		return err // the pass replaces its own
	}
	return writeClaude(s.claudeHome(), s.user, map[string]any{"claudeAiOauth": own.fields}, own.who)
}

func writeClaude(dir string, u *agentUser, login any, who json.RawMessage) error {
	raw, err := json.Marshal(login)
	if err != nil {
		return err
	}
	return as(u, func() error {
		state := readState(dir)
		if !sameAccount(state["oauthAccount"], who) {
			if delete(state, "oauthAccount"); who != nil {
				state["oauthAccount"] = who
			}
			all, err := json.MarshalIndent(state, "", "  ")
			if err != nil {
				return err
			}
			if err := writePrivateFile(filepath.Join(dir, claudeAccount), all); err != nil {
				return err
			}
		}
		if login == nil {
			if err := os.Remove(filepath.Join(dir, claudeLogin)); !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			return nil
		}
		return writePrivateFile(filepath.Join(dir, claudeLogin), raw)
	})
}

// keepNative finds out whether the Claude plan is signed in, so
// its models are on offer after a start, and keeps the passes good.
func (s *planSessions) keepNative(native map[string]*nativeSession) {
	for {
		for _, n := range native {
			if !n.known() && n.check(s.ctx, "status") == nil && n.connected() {
				s.announce()
			}
		}
		if !pause(s.ctx, passCheck) {
			return
		}
		s.keepPass()
	}
}

// keepPass has Claude Code renew a sign-in that is about to end, and gives
// every agent the current pass, or takes it away after a sign-out.
func (s *planSessions) keepPass() {
	s.passMu.Lock()
	defer s.passMu.Unlock()
	now, err := readClaude(s.claudeHome(), s.user)
	if err != nil {
		return
	}
	if n := s.native["claude-plan"]; n != nil && now.renews() && time.Until(now.ends()) < passAhead && time.Since(s.renewed) > passRetry {
		s.renewed = time.Now()
		_ = n.check(s.ctx, "status") // it renews what is about to end
		if now, err = readClaude(s.claudeHome(), s.user); err != nil {
			return
		}
	}
	for _, m := range s.everyone() {
		if now == nil {
			_ = writeClaude(m.claudeHome(), m.user, nil, nil)
		} else {
			_ = writeClaude(m.claudeHome(), m.user, json.RawMessage(now.pass()), now.who)
		}
	}
}
