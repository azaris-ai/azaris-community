package main

// One sign-in per plan, for every agent of this account. A plan's tokens renew
// themselves and an old one can't be used again, so two copies of a sign-in
// would sign each other out. There is one store instead, in the plans folder:
//
//	plans/shared   Grok. Hermes' own files, which each
//	               agent's Hermes reaches through a link and one shared lock
//	plans/hermes   the home of Hermes' sign-in commands, with the same links
//	plans/claude   Claude Code's sign-in; see claude_pass.go
//	plans/codex    where chatgpt_limits.go runs Codex, empty in between
//
// The ChatGPT sign-in isn't among them. This server keeps it to itself and
// lets the agents' requests through; see chatgpt_login.go.
//
// In Live the folder is in memory, with a sealed copy on the disk; see
// plan_secrets.go. It belongs to a user of its own, h00, whose group every
// agent's Hermes is in. The agents' commands run on their own computer and
// can't reach it.

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

const (
	plansDir       = "plans" // under the main agent's managed dir
	sharedDir      = "shared"
	authStore      = "auth.json"
	sharedFileMode = 0o660
)

var (
	plansUser  = &agentUser{0} // "plans" in Dockerfile.live
	storeLocks = []string{"auth.lock"}
	// Where Hermes looks for each store in a home.
	storeLinks = map[string]string{authStore: authStore}
)

type planSessions struct {
	dir     string
	user    *agentUser // nil without separation
	chatgpt *chatgptLogin
	limits  *chatgptLimits
	relay   *chatgptRelay
	grok    *grokLogin
	native  map[string]*nativeSession

	ctx  context.Context
	stop context.CancelFunc

	// One sign-in or sign-out at a time. Take it before an agent's opMu,
	// never while holding one.
	opMu  sync.Mutex
	login *planFlow // guarded by opMu

	mu     sync.Mutex
	agents []*managedRuntime // the main one first; guarded by mu

	passMu  sync.Mutex // held while Claude's sign-in is renewed and handed out
	renewed time.Time  // the last try; guarded by passMu

	copy *planCopy // the sealed one on the disk; nil when dir is there itself
}

// newPlanSessions keeps the sign-ins in dir. With live they are there instead,
// in memory, and on the disk only sealed.
func newPlanSessions(ctx context.Context, dir, live string, user *agentUser) (*planSessions, error) {
	old := dir
	if live != "" {
		dir = live
	}
	if err := preparePlans(dir, user); err != nil {
		return nil, err
	}
	s := &planSessions{dir: dir, user: user, native: newNativeSessions(dir, user)}
	if live != "" {
		if err := s.load(filepath.Join(filepath.Dir(old), managedStateDir, plansSaved), old); err != nil {
			return nil, err
		}
	}
	s.ctx, s.stop = context.WithCancel(ctx)
	leave := func(id string) func() error {
		return func() error {
			s.opMu.Lock()
			defer s.opMu.Unlock()
			return s.leave(id)
		}
	}
	s.grok = newGrokLogin(s.ctx, dir)
	s.grok.user, s.grok.store, s.grok.leave = user, s.shared(authStore), leave(grokProvider.ID)
	s.grok.onChange = func(bool) { s.announce() }
	s.chatgpt = newChatGPTLogin(s.ctx, filepath.Join(filepath.Dir(old), managedStateDir, chatgptSaved))
	s.chatgpt.leave = leave(chatgptID)
	s.limits = newChatGPTLimits(s.ctx, filepath.Join(filepath.Dir(old), managedStateDir, chatgptLimitsSaved), filepath.Join(dir, codexDir), user)
	s.limits.plan = func() (planAccount, bool) { return s.chatgpt.account(), s.chatgpt.Connected() }
	s.limits.onChange = s.announce
	s.chatgpt.onChange = func(bool) {
		s.announce()
		go s.limits.follow()
	}
	if err := s.startRelay(); err != nil {
		return nil, err
	}
	go s.chatgpt.keep()
	s.dropCodex()
	if s.native != nil {
		go s.keepNative(s.native)
	}
	return s, nil
}

func preparePlans(dir string, u *agentUser) error {
	shared, home, claude, codex := filepath.Join(dir, sharedDir), filepath.Join(dir, managedHermesDir), filepath.Join(dir, claudeDir), filepath.Join(dir, codexDir)
	if u == nil {
		for _, d := range []string{dir, shared, home, claude, codex} {
			if err := os.MkdirAll(d, 0o700); err != nil {
				return err
			}
		}
	} else {
		if err := ownFolder(dir, 0, 0o711); err != nil {
			return err
		}
		for d, mode := range map[string]fs.FileMode{home: 0o700, claude: 0o700, codex: 0o700, shared: 0o770} {
			if err := ownTree(d, u.id(), mode); err != nil {
				return err
			}
		}
	}
	err := as(u, func() error {
		if u != nil { // what an agent makes there belongs to the group
			if err := os.Chmod(shared, 0o770|os.ModeSetgid); err != nil {
				return err
			}
		}
		for _, name := range storeLocks {
			path := filepath.Join(shared, name)
			if _, err := os.Lstat(path); err == nil {
				continue
			}
			if err := os.WriteFile(path, nil, 0o600); err != nil {
				return err
			}
			if u != nil {
				if err := os.Chmod(path, sharedFileMode); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	for name := range storeLinks {
		if _, err := linkStore(u, home, filepath.Join(shared, name)); err != nil {
			return err
		}
	}
	return nil
}

func (s *planSessions) shared(name string) string { return filepath.Join(s.dir, sharedDir, name) }

// linkStore puts a link to a shared store in a Hermes home. When a file is
// there it changes nothing and returns what is in it.
func linkStore(u *agentUser, home, store string) (own []byte, err error) {
	path := filepath.Join(home, storeLinks[filepath.Base(store)])
	err = as(u, func() error {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return err
		}
		info, err := os.Lstat(path)
		switch {
		case errors.Is(err, fs.ErrNotExist):
		case err != nil:
			return err
		case info.Mode().IsRegular() && info.Size() > 0 && info.Size() < 4<<20:
			own, err = os.ReadFile(path)
			return err
		case info.Mode()&fs.ModeSymlink != 0:
			if to, _ := os.Readlink(path); to == store {
				return nil
			}
		}
		return replaceWithLink(store, path)
	})
	return own, err
}

func replaceWithLink(store, path string) error {
	tmp := path + ".link"
	_ = os.Remove(tmp)
	if err := os.Symlink(store, tmp); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// join gives an agent the account's plans. One that signed in by itself, in an
// earlier release, brings its sign-ins along. The first one for a plan stays,
// and the main agent comes first.
func (s *planSessions) join(m *managedRuntime) {
	s.passMu.Lock()
	err := s.bring(m)
	s.passMu.Unlock()
	if err != nil {
		// Its own sign-ins are still there. The next start tries again.
		log.Printf("plans: could not share the sign-ins with an agent: %v", err)
		return
	}
	s.mu.Lock()
	s.agents = append(s.agents, m)
	s.mu.Unlock()
	s.keepPass()
}

// part returns once nothing here writes to the agent's folder any more.
func (s *planSessions) part(m *managedRuntime) {
	s.passMu.Lock()
	defer s.passMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.agents = slices.DeleteFunc(s.agents, func(a *managedRuntime) bool { return a == m })
}

func (s *planSessions) everyone() []*managedRuntime {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.agents)
}

func (s *planSessions) announce() {
	for _, m := range s.everyone() {
		m.announce()
	}
}

func (s *planSessions) bring(m *managedRuntime) error {
	for name, take := range map[string]func(*managedRuntime, []byte) error{authStore: s.takeSessions} {
		own, err := linkStore(m.user, m.hermesHome, s.shared(name))
		if err != nil {
			return err
		}
		if own == nil {
			continue
		}
		if err := take(m, own); err != nil {
			return err
		}
		path := filepath.Join(m.hermesHome, storeLinks[name])
		if err := as(m.user, func() error { return replaceWithLink(s.shared(name), path) }); err != nil {
			return err
		}
	}
	return s.takeClaude(m)
}

// dropCodex removes the ChatGPT sign-in of earlier releases, which used a way
// in that OpenAI made for its own apps.
func (s *planSessions) dropCodex() {
	old := &grokLogin{provider: managedProvider{Hermes: "openai-codex"}, user: s.user, dir: s.dir, hermesHome: s.grok.hermesHome, store: s.grok.store}
	if !old.Connected() {
		return
	}
	if err := old.replaceSession(nil); err != nil {
		log.Printf("plans: could not remove the old ChatGPT sign-in: %v", err)
	}
}

// takeSessions copies an agent's Grok sign-in, unless there is one that works. Anything else in the file is made anew from the agent's key.
func (s *planSessions) takeSessions(m *managedRuntime, raw []byte) error {
	store := map[string]json.RawMessage{}
	if json.Unmarshal(raw, &store) != nil {
		return nil // Hermes couldn't use it either
	}
	own := &grokLogin{provider: s.grok.provider, user: m.user, dir: m.dir, hermesHome: m.hermesHome}
	if !own.Connected() || (s.grok.Connected() && (!s.grok.account().Expired || own.account().Expired)) {
		return nil
	}
	return s.grok.replaceSession(store)
}

func (s *planSessions) fileMode() fs.FileMode {
	if s.user == nil {
		return 0o600
	}
	return sharedFileMode
}

// leave moves every agent off a plan that is about to be signed out. An agent
// goes on with another plan of this account, or waits to be set up. Caller
// holds opMu.
func (s *planSessions) leave(id string) error {
	var main *managedRuntime
	for _, m := range s.everyone() { // the main agent first
		if m.ownPlans {
			main = m
		} else if main != nil {
			m.refollow(main)
		}
		if m.settingsNow().Provider != id {
			continue
		}
		m.opMu.Lock()
		code, message := m.changeConnection(setupRequest{Action: "disconnect", Provider: &id})
		m.opMu.Unlock()
		if code != 200 && m.settingsNow().Provider == id {
			return plainError(message)
		}
	}
	return nil
}

func (s *planSessions) close() {
	s.stop()
	s.grok.Close()
	s.relay.server.Close()
	s.opMu.Lock()
	defer s.opMu.Unlock()
	s.stopLogin()
}

func (s *planSessions) connected(id string) bool {
	if n := s.native[id]; n != nil {
		return n.connected()
	}
	switch id {
	case chatgptID:
		return s.chatgpt.Connected()
	case grokProvider.ID:
		return s.grok.Connected()
	}
	return false
}

func (s *planSessions) prepare(id string) error {
	// An agent on ChatGPT runs without the sign-in too: it says that it needs
	// one, and goes on by itself once there is one.
	if _, plan := planProvider(id); plan && id != chatgptID && !s.connected(id) {
		return errors.New("sign in again")
	}
	if id == "claude-plan" {
		s.keepPass()
	}
	return nil
}
