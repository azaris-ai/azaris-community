package main

// What is left of every plan this account is signed in to, for the Usage page.
// Claude Code answers for the Claude plan with the sign-in it holds itself, so
// no token passes through here. For a ChatGPT plan it takes a sign-in of its own
// (chatgpt_limits.go), and without that a link to where ChatGPT shows its owner.
// For a Grok plan there is only the link: xAI tells it to its own program alone.

import (
	"errors"
	"io"
	"net/http"
	"sync"
	"time"
)

type planLimits struct {
	Provider string `json:"provider"`
	planAccount
	// Mark is the same for the same account, where its name isn't known.
	Mark string `json:"mark,omitempty"`
	// Unknown is a provider that doesn't say what is left.
	Unknown bool `json:"unknown,omitempty"`
	// Offer is one that would say, after a sign-in of its own.
	Offer bool `json:"offer,omitempty"`
	// Manage is where the provider shows its owner.
	Manage string    `json:"manage,omitempty"`
	Usage  planUsage `json:"usage"`
}

func (p *planLimits) whom() string { return p.Account + p.Mark }

// A reading this young is given again. Several pages can be open.
const limitsFresh = 30 * time.Second

func (u *usageMemory) forget() {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.last, u.whom = planUsage{}, ""
}

// serveLimits lists the plans with their last readings. With ?read=<plan> it
// reads that one now. A GET, so it never waits for the agent's settings.
func (m *managedRuntime) serveLimits(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if id := r.URL.Query().Get("read"); id != "" {
		plan, u := m.planLimits(id)
		if plan == nil || u == nil {
			writeError(w, 404, "No such plan is connected.")
			return
		}
		u.mu.Lock()
		defer u.mu.Unlock()
		if plan.whom() != u.whom {
			u.whom, u.last = plan.whom(), planUsage{}
		}
		if plan.Expired || time.Since(time.UnixMilli(u.last.Checked)) < limitsFresh {
			plan.Usage = u.last.shown(plan.Expired)
		} else if usage, err := m.readLimits(id); err == nil {
			u.last, plan.Usage = usage, usage
		} else {
			if again, more := m.planLimits(id); again != nil && more == nil { // that sign-in just ended
				again.Usage = planUsage{}.shown(true)
				writeJSON(w, 200, again)
				return
			}
			plan.Usage = u.last.shown(true)
		}
		writeJSON(w, 200, plan)
		return
	}
	ids := []string{chatgptID, "claude-plan", grokProvider.ID}
	found := make([]*planLimits, len(ids))
	var wait sync.WaitGroup
	for i, id := range ids {
		wait.Go(func() {
			plan, u := m.planLimits(id)
			if plan == nil {
				return
			}
			plan.Usage = planUsage{}.shown(true)
			// One that is being read has the page wait for that, not here.
			if u != nil && u.mu.TryLock() {
				if u.whom == plan.whom() {
					plan.Usage = u.last.shown(true)
				}
				u.mu.Unlock()
			}
			found[i] = plan
		})
	}
	wait.Wait()
	plans := []*planLimits{}
	for _, plan := range found {
		if plan != nil {
			plans = append(plans, plan)
		}
	}
	writeJSON(w, 200, map[string]any{"plans": plans})
}

func (u planUsage) shown(stale bool) planUsage {
	if u.Stale = stale; u.Windows == nil {
		u.Windows = []usageWindow{}
	}
	return u
}

// planLimits describes a plan that is signed in, and where its reading is
// kept. nil when it isn't signed in; no memory when its provider won't say.
func (m *managedRuntime) planLimits(id string) (*planLimits, *usageMemory) {
	plan := &planLimits{Provider: id}
	if n := m.plans.native[id]; n != nil {
		if !n.known() {
			_ = n.check(m.plans.ctx, "status")
		}
		if !n.connected() {
			return nil, nil
		}
		n.mu.Lock()
		plan.Mark, plan.Plan = n.mark, n.plan
		n.mu.Unlock()
		return plan, &n.usage
	}
	if !m.plans.connected(id) {
		return nil, nil
	}
	if id == chatgptID {
		limits := m.plans.limits
		plan.planAccount, plan.Manage = m.plans.chatgpt.account(), chatgptUsage
		if limits.connected() {
			plan.Plan = limits.session().Plan
			return plan, &limits.usage
		}
		plan.Unknown, plan.Offer = true, limits.available()
		return plan, nil
	}
	plan.Unknown, plan.planAccount, plan.Manage = true, m.plans.grok.account(), grokUsage
	return plan, nil
}

// readLimits goes on when the page is closed: Claude Code may be renewing its
// sign-in, and the next page wants the answer too.
func (m *managedRuntime) readLimits(id string) (usage planUsage, err error) {
	if id == chatgptID {
		return m.plans.limits.read()
	}
	login := m.plans.grok // Hermes, whichever plan it asks about
	prov, ok := nativeProvider(id)
	if !ok {
		return usage, errors.New("unknown plan")
	}
	extra := []string{"CLAUDE_CONFIG_DIR=" + m.plans.claudeHome()}
	err = login.askWith(m.plans.ctx, extra, 25*time.Second, func(out io.Reader) (err error) {
		usage, err = readUsage(out, prov.Hermes)
		return err
	}, login.hermesBin, "usage", "--provider", prov.Hermes, "--json")
	if err == nil && len(usage.Windows) == 0 {
		err = errors.New("no limits reported") // it says why in words meant for a terminal
	}
	return usage, err
}
