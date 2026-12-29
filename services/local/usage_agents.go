package main

// Which agent uses how much of a plan. A plan's own limits don't say, so this
// adds up what each agent wrote down about its calls to the model. It reads
// their records itself, so an agent that is stopped counts too.

import (
	"cmp"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const usageDays = 7

// planCalls is what one agent used of one plan.
type planCalls struct {
	Plan   string  `json:"plan"`
	Tokens int64   `json:"tokens"` // new input and output, as the Usage page counts them
	Weight float64 `json:"weight"`
	Chats  int     `json:"chats"`
}

type agentUse struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Tokens int64   `json:"tokens"`
	Chats  int     `json:"chats"`
	Share  float64 `json:"share"` // of what all agents used of the plan, 0 to 1
}

type planUse struct {
	Provider string     `json:"provider"`
	Agents   []agentUse `json:"agents"` // the one that used most first
}

// usagePlans is the plan behind each name an agent has for its provider.
var usagePlans = map[string]string{
	chatgptProvider.Hermes: chatgptID,
	"openai-codex":         chatgptID, // from before the sign-in was Azaris's
	grokProvider.Hermes:    grokProvider.ID,
	claudePlugin:           "claude-plan",
}

func init() {
	handle("/api/usage/agents", route{shared: true, serve: (*server).handleAgentUsage})
}

func (s *server) handleAgentUsage(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	servers := s.agents.servers()
	calls, failed := make([][]planCalls, len(servers)), make([]bool, len(servers))
	since := time.Now().AddDate(0, 0, -usageDays)
	turns := make(chan struct{}, 4)
	var wait sync.WaitGroup
	for i, one := range servers {
		m, ok := one.backend.(*managedRuntime)
		if !ok {
			continue
		}
		wait.Go(func() {
			turns <- struct{}{}
			defer func() { <-turns }()
			var err error
			if calls[i], err = m.callsSince(r.Context(), since); err != nil && r.Context().Err() == nil {
				log.Printf("usage: an agent's records can't be read: %v", err)
				failed[i] = true
			}
		})
	}
	wait.Wait()
	plans, missing := []*planUse{}, []string{}
	for i, one := range servers {
		if failed[i] {
			missing = append(missing, one.agentName())
		}
		for _, c := range calls[i] {
			at := slices.IndexFunc(plans, func(p *planUse) bool { return p.Provider == c.Plan })
			if at < 0 {
				at, plans = len(plans), append(plans, &planUse{Provider: c.Plan})
			}
			plans[at].Agents = append(plans[at].Agents, agentUse{ID: cmp.Or(one.id, defaultAgent), Name: one.agentName(), Tokens: c.Tokens, Chats: c.Chats, Share: c.Weight})
		}
	}
	for _, p := range plans {
		var all float64
		for _, a := range p.Agents {
			all += a.Share
		}
		for i := range p.Agents {
			p.Agents[i].Share /= all
		}
		slices.SortStableFunc(p.Agents, func(a, b agentUse) int { return cmp.Compare(b.Share, a.Share) })
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"days": usageDays, "agents": len(servers), "plans": plans, "missing": missing})
}

// callsSince adds up the calls in chats that were used since then. An agent
// keeps one sum for each chat, so a chat counts whole.
func (m *managedRuntime) callsSince(ctx context.Context, since time.Time) ([]planCalls, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	names := make([]string, 0, len(usagePlans))
	for name := range usagePlans {
		names = append(names, name+"="+usagePlans[name])
	}
	slices.Sort(names)
	out, err := m.python(ctx, planCallsScript, filepath.Join(m.hermesHome, "state.db"), strconv.FormatInt(since.Unix(), 10), strings.Join(names, ",")).Output()
	if err != nil {
		return nil, err
	}
	var calls []planCalls
	if err := json.Unmarshal(out, &calls); err != nil {
		return nil, err
	}
	return slices.DeleteFunc(calls, func(c planCalls) bool { return !(c.Weight > 0) }), nil
}

// Plans don't publish what they count. The weights are close to what the same
// calls cost at list prices: an answer counts five times as much as new input,
// and input the provider still had from the call before a tenth.
const planCallsScript = `
import json, os, sqlite3, sys
path, since, names = sys.argv[1], float(sys.argv[2]), dict(n.split("=") for n in sys.argv[3].split(","))
found = {}
if os.path.exists(path):
    db = sqlite3.connect(path, timeout=5)
    db.execute("PRAGMA query_only = 1")
    if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'session_model_usage'").fetchone():
        for name, chat, new, out, read, write in db.execute(
            "SELECT billing_provider, session_id, SUM(input_tokens), SUM(output_tokens), SUM(cache_read_tokens), SUM(cache_write_tokens)"
            " FROM session_model_usage WHERE last_seen >= ? AND billing_provider IN (" + ",".join("?" * len(names)) + ")"
            " GROUP BY billing_provider, session_id", (since, *names)):
            plan = found.setdefault(names[name], [0, 0.0, set()])
            plan[0] += new + out
            plan[1] += new + 5 * out + read / 10 + write * 1.25
            plan[2].add(chat)
print(json.dumps([{"plan": p, "tokens": t, "weight": w, "chats": len(c)} for p, (t, w, c) in sorted(found.items())]))
`
