package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const planCLI = "/usr/local/bin/azaris-plan"
const claudePlugin = "claude-subscription-directsdk-experimental"

var nativeProviders = []managedProvider{
	{ID: "claude-plan", Name: "Claude plan", Hermes: claudePlugin, BaseURL: "process://" + claudePlugin, Model: "claude-opus-5-6"},
}

func nativeProvider(id string) (managedProvider, bool) {
	for _, p := range nativeProviders {
		if p.ID == id {
			return p, true
		}
	}
	return managedProvider{}, false
}

// The status helper returns only sign-in state, expiry, a mark that tells
// accounts apart and the plan's name. Claude Code and Hermes own their own
// credentials and never return session tokens.
type nativeSession struct {
	mu            sync.Mutex
	user          *agentUser
	cli, provider string
	plans         string // the folder with the sign-ins
	authenticated bool
	expires       int64
	mark, plan    string      // which account, without saying whose; "Max"
	asked         bool        // whether it is signed in, since this server started
	usage         usageMemory // of the plan
}

// "0", or with what is known of the account: "0 1f0c…9a max"
var nativeStatus = regexp.MustCompile(`^(\d{1,12})(?: ([a-f0-9]{16}))?(?: (pro|max|ultra|team|enterprise))?$`)

func newNativeSessions(dir string, user *agentUser) map[string]*nativeSession {
	info, err := os.Stat(planCLI)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&0111 == 0 {
		return nil
	}
	sessions := make(map[string]*nativeSession)
	for _, p := range nativeProviders {
		sessions[p.ID] = &nativeSession{cli: planCLI, provider: p.ID, plans: dir, user: user}
	}
	return sessions
}

func (n *nativeSession) connected() bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.authenticated && (n.expires == 0 || n.expires > time.Now().Unix())
}

// known is whether it was asked since this server started.
func (n *nativeSession) known() bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.asked
}

func (n *nativeSession) command(ctx context.Context, action string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, n.cli, action, n.provider)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "LANG=C.UTF-8", "PYTHONDONTWRITEBYTECODE=1", "AZARIS_PLANS=" + n.plans}
	setProcessGroup(cmd)
	runAs(n.user, cmd)
	cmd.Cancel = func() error { signalGroup(cmd, true); return nil }
	return cmd
}

func (n *nativeSession) check(ctx context.Context, action string) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	cmd := n.command(ctx, action)
	out, err := cmd.Output()
	if err != nil {
		// It says nothing about the sign-in: this computer may be waking up.
		return errors.New("cannot check sign-in")
	}
	n.asked, n.authenticated = true, false
	n.expires, n.mark, n.plan = 0, "", ""
	said := strings.TrimSpace(string(out))
	if said == "offline" {
		return nil
	}
	found := nativeStatus.FindStringSubmatch(said)
	if found == nil || action == "disconnect" {
		return errors.New("unexpected sign-in status")
	}
	n.authenticated, n.mark = true, found[2]
	n.expires, _ = strconv.ParseInt(found[1], 10, 64)
	if found[3] != "" {
		n.plan = strings.ToUpper(found[3][:1]) + found[3][1:]
	}
	return nil
}

func (m *managedRuntime) serveNativePlan(n *nativeSession, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	action := "status"
	switch r.Method {
	case http.MethodGet:
	case http.MethodPost:
		var req struct {
			Action string `json:"action"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || req.Action != "disconnect" {
			writeError(w, 400, "Only local sign-out is available here.")
			return
		}
		m.plans.opMu.Lock()
		defer m.plans.opMu.Unlock()
		if err := m.plans.leave(n.provider); err != nil {
			writeError(w, 500, err.Error())
			return
		}
		if flow := m.plans.login; flow != nil && flow.provider == n.provider {
			m.plans.stopLogin()
		}
		action = "disconnect"
	default:
		writeError(w, 405, "GET or POST required.")
		return
	}
	if err := n.check(r.Context(), action); err != nil {
		writeError(w, 503, "Could not verify the local account.")
		return
	}
	if action == "disconnect" {
		n.usage.forget()
		m.plans.keepPass()
		m.plans.announce()
	}
	connected := n.connected()
	state := "idle"
	if connected {
		state = "connected"
	}
	writeJSON(w, 200, map[string]any{"available": true, "connected": connected, "state": state})
}
