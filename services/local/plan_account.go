package main

// What the app shows about a plan's sign-in: whose it is, which plan, whether
// the provider stopped accepting it, and how much of the plan is used. Tokens
// are read on this side only and never leave it.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/mail"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type planAccount struct {
	Account string `json:"account,omitempty"` // the email it is signed in as
	Plan    string `json:"plan,omitempty"`    // "Plus", "Pro", …
	Expired bool   `json:"expired,omitempty"` // the provider wants a new sign-in
}

type authTokens struct {
	Access  string `json:"access_token"`
	Refresh string `json:"refresh_token"`
	ID      string `json:"id_token"`
	Status  string `json:"last_status"`
}

type authProvider struct {
	Tokens    authTokens `json:"tokens"`
	Access    string     `json:"access_token"` // some providers keep them flat
	LastError struct {
		Relogin bool `json:"relogin_required"`
	} `json:"last_auth_error"`
}

func (c *grokLogin) readAuth() (map[string]json.RawMessage, error) {
	fi, err := os.Lstat(c.authPath())
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() || fi.Size() > 4<<20 {
		return nil, errors.New("unexpected auth store")
	}
	return c.readAuthAt(c.authPath())
}

func (c *grokLogin) readAuthAt(path string) (map[string]json.RawMessage, error) {
	var raw []byte
	err := as(c.user, func() (err error) {
		raw, err = os.ReadFile(path)
		return err
	})
	if err != nil {
		return nil, err
	}
	store := map[string]json.RawMessage{}
	return store, json.Unmarshal(raw, &store)
}

// account describes the saved session without its tokens.
func (c *grokLogin) account() (a planAccount) {
	store, err := c.readAuth()
	if err != nil {
		return a
	}
	var providers map[string]authProvider
	var pool map[string][]authTokens
	_ = json.Unmarshal(store["providers"], &providers)
	_ = json.Unmarshal(store["credential_pool"], &pool)
	p := providers[c.provider.Hermes]
	entries := pool[c.provider.Hermes]
	usable := p.Tokens.Access != "" || p.Access != ""
	for _, token := range []string{p.Tokens.Access, p.Tokens.ID, p.Access} {
		a.read(token)
	}
	dead := len(entries) > 0
	for _, e := range entries {
		if e.Status != "dead" && e.Access != "" {
			dead, usable = false, true
		}
		a.read(e.Access)
	}
	a.Expired = dead || (p.LastError.Relogin && !usable)
	return a
}

// read takes the email out of a token. It is not checked: this only
// decides what the owner sees about their own account.
func (a *planAccount) read(token string) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return
	}
	var claims struct {
		Email string `json:"email"`
	}
	if json.Unmarshal(raw, &claims) != nil {
		return
	}
	if at, err := mail.ParseAddress(claims.Email); a.Account == "" && err == nil && len(claims.Email) <= 254 {
		a.Account = at.Address
	}
}

// --- signing in again while a session is in use ---

func (c *grokLogin) sidePath() string { return filepath.Join(c.hermesHome, ".azaris", "sign-in") }

func (c *grokLogin) sideHome() (string, error) {
	path := c.sidePath()
	return path, as(c.user, func() error {
		if err := os.RemoveAll(path); err != nil {
			return err
		}
		return os.MkdirAll(path, 0o700)
	})
}

func (c *grokLogin) dropSideHome() {
	_ = as(c.user, func() error { return os.RemoveAll(c.sidePath()) })
}

// adopt puts the session made in home in place of the one in use.
func (c *grokLogin) adopt(home string) error {
	side := &grokLogin{provider: c.provider, user: c.user, dir: c.dir, hermesHome: home}
	if !side.Connected() {
		return errors.New("no session was saved")
	}
	fresh, err := side.readAuthAt(side.authPath())
	if err != nil {
		return err
	}
	return c.replaceSession(fresh)
}

// replaceSession swaps this provider's part of the auth store. Everything
// else in the file stays.
func (c *grokLogin) replaceSession(fresh map[string]json.RawMessage) error {
	var unlock func()
	err := as(c.user, func() (err error) {
		unlock, err = lockFile(filepath.Join(filepath.Dir(c.authPath()), "auth.lock"))
		return err
	})
	if err != nil {
		return err
	}
	defer unlock()
	store, err := c.readAuth()
	if errors.Is(err, fs.ErrNotExist) {
		store, err = map[string]json.RawMessage{"version": json.RawMessage("1")}, nil
	}
	if err != nil {
		return err
	}
	for _, part := range []string{"providers", "credential_pool"} {
		now, next := map[string]json.RawMessage{}, map[string]json.RawMessage{}
		_ = json.Unmarshal(store[part], &now)
		_ = json.Unmarshal(fresh[part], &next)
		if now == nil {
			now = map[string]json.RawMessage{}
		}
		delete(now, c.provider.Hermes)
		if v, ok := next[c.provider.Hermes]; ok {
			now[c.provider.Hermes] = v
		}
		if store[part], err = json.Marshal(now); err != nil {
			return err
		}
	}
	if active, ok := fresh["active_provider"]; ok {
		store["active_provider"] = active
	}
	raw, err := json.MarshalIndent(store, "", "  ")
	if err != nil {
		return err
	}
	return as(c.user, func() error { return putFile(c.authPath(), raw, c.fileMode()) })
}

// --- usage ---

type usageWindow struct {
	Label string  `json:"label"`
	Used  float64 `json:"used"`
	Reset string  `json:"reset,omitempty"`
	Model string  `json:"model,omitempty"` // the only model it limits
	// Minutes is how long the whole window is, when that is known.
	Minutes int `json:"minutes,omitempty"`
}

type planUsage struct {
	Windows []usageWindow `json:"windows"`
	// Banked is how many usage resets the account has saved up.
	Banked  int   `json:"banked,omitempty"`
	Checked int64 `json:"checked"` // Unix ms; 0 when it was never read
	Stale   bool  `json:"stale,omitempty"`
}

type usageMemory struct {
	mu   sync.Mutex // held while the provider is asked, so pages share one question
	last planUsage
	whom string
}

var modelWindow = regexp.MustCompile(`^([A-Z][A-Za-z0-9 .-]{0,30}) week$`)

// name gives the window one of our own names. Each provider has other words.
func (w *usageWindow) name(theirs string) {
	w.Label = "Plan usage"
	switch strings.ToLower(theirs) {
	case "5h", "5-hour", "5 hours", "session", "current session":
		w.Label, w.Minutes = "Session", 5*60
	case "weekly", "week", "7d", "7-day", "7 days", "current week":
		w.Label, w.Minutes = "Weekly", 7*24*60
	case "monthly", "month", "monthly allowance":
		w.Label = "Monthly"
		if t, err := time.Parse(time.RFC3339, w.Reset); err == nil {
			w.Minutes = int(t.Sub(t.AddDate(0, -1, 0)).Minutes())
		}
	default:
		if m := modelWindow.FindStringSubmatch(theirs); m != nil {
			w.Label, w.Model, w.Minutes = "Weekly", m[1], 7*24*60
		}
	}
}

// The Hermes CLI knows how to refresh credentials. Keep account data, error
// details and human-readable provider fields out of the browser and logs.
func readUsage(r io.Reader, provider string) (planUsage, error) {
	var snapshot struct {
		Provider string `json:"provider"`
		Windows  []struct {
			Used  *float64 `json:"used_percent"`
			Reset string   `json:"resets_at"`
			Label string   `json:"label"`
		} `json:"windows"`
	}
	if json.NewDecoder(io.LimitReader(r, 64<<10)).Decode(&snapshot) != nil || snapshot.Provider != provider {
		return planUsage{}, errors.New("unavailable")
	}
	usage := planUsage{Windows: []usageWindow{}, Checked: nowMs()}
	for _, v := range snapshot.Windows {
		if v.Used == nil || *v.Used < 0 || *v.Used > 100 {
			continue
		}
		item := usageWindow{Used: *v.Used}
		if t, err := time.Parse(time.RFC3339, v.Reset); err == nil {
			item.Reset = t.UTC().Format(time.RFC3339)
		}
		item.name(v.Label)
		usage.Windows = append(usage.Windows, item)
		if len(usage.Windows) == 6 {
			break
		}
	}
	return usage, nil
}

// ask runs one of Hermes' programs as the agent and reads what it prints.
func (c *grokLogin) ask(ctx context.Context, wait time.Duration, read func(io.Reader) error, name string, args ...string) error {
	return c.askWith(ctx, nil, wait, read, name, args...)
}

func (c *grokLogin) askWith(ctx context.Context, extra []string, wait time.Duration, read func(io.Reader) error, name string, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env, cmd.Dir = append(c.childEnv(), extra...), c.hermesHome
	setProcessGroup(cmd)
	runAs(c.user, cmd)
	cmd.Cancel = func() error { signalGroup(cmd, true); return nil }
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	err = read(pipe)
	pipe.Close()
	return errors.Join(err, cmd.Wait())
}
