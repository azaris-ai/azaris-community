package main

// The apps of one agent, for its settings: the same choice as "Who can use
// it" on an app's card, seen from the agent.

import (
	"cmp"
	"net/http"
	"strconv"
	"strings"
)

type agentApp struct {
	ID      string `json:"id"`  // an account, or account/toolkit for an app reached through Composio
	App     string `json:"app"` // its tile
	Name    string `json:"name"`
	Account string `json:"account,omitempty"` // whose it is
	On      bool   `json:"on"`
}

func init() {
	handle("/api/agent/apps", route{serve: (*server).handleAgentApps})
}

// kitTile is the tile a Composio app has on the page.
func kitTile(kit string) string {
	for _, d := range appDirectory {
		if d.Toolkit == kit {
			return d.ID
		}
	}
	return kit
}

// whose is what tells the accounts of one app apart: the owner's name for it
// and the sign-in behind it.
func (a *appAccount) whose() string {
	own, who := a.Label, strings.TrimPrefix(a.Values["login"], "@")
	switch {
	case a.App == appCustom:
		if own = hostOf(a.Values["url"]); own == a.Label {
			own = ""
		}
	case who == "" && appSpecs[a.App].Label != "":
		who = a.Values[appSpecs[a.App].Label]
	}
	if own != "" && who != "" && !strings.EqualFold(own, who) {
		return own + " · " + who
	}
	return cmp.Or(own, who)
}

// agentApps lists every account with its own switch.
func (h *appsHub) agentApps(agent string) []agentApp {
	state, out, count := h.snapshot(), []agentApp{}, map[string]int{}
	for _, a := range state.Accounts {
		spec := appSpecs[a.App]
		if spec == nil {
			continue
		}
		row := agentApp{ID: a.ID, App: a.App, Name: spec.Name, Account: a.whose(), On: a.Access.allows(agent)}
		if a.App == appCustom {
			row.Name = a.name()
		}
		out = append(out, row)
		for _, kit := range sortedNames(a.Toolkits) {
			if t := a.Toolkits[kit]; t.Connected {
				out = append(out, agentApp{ID: a.ID + "/" + kit, App: kitTile(kit), Name: toolkitName(kit), On: row.On && t.Access.allows(agent)})
			}
		}
	}
	for _, row := range out {
		count[row.Name]++
	}
	seen := map[string]int{}
	for i := range out {
		row := &out[i]
		if seen[row.Name]++; row.Account == "" && count[row.Name] > 1 {
			row.Account = "Account " + strconv.Itoa(seen[row.Name])
		}
	}
	return out
}

// setAgentApp switches one account, or one app behind Composio, on or off for
// one agent.
func (h *appsHub) setAgentApp(agent, id string, on bool, agents []agentInfo) error {
	set := func(access **appAccess) {
		next := &appAccess{Later: *access == nil || (*access).Later, Agents: map[string]bool{}}
		all := next.Later
		for _, a := range agents {
			next.Agents[a.ID] = (*access).allows(a.ID)
			if a.ID == agent {
				next.Agents[a.ID] = on
			}
			all = all && next.Agents[a.ID]
		}
		if *access = next; all {
			*access = nil
		}
	}
	found := false
	err := h.change(func(s *appsState) error {
		for _, a := range s.Accounts {
			if a.ID == id {
				found = true
				set(&a.Access)
			}
			for kit, t := range a.Toolkits {
				if !t.Connected || a.ID+"/"+kit != id {
					continue
				}
				found = true
				if on && !a.Access.allows(agent) {
					return plainError("This app comes through " + appSpecs[a.App].Name + ", which is off for this agent. Switch that on first.")
				}
				set(&t.Access)
			}
		}
		if !found {
			return plainError("This app isn't connected any more.")
		}
		return nil
	})
	if err == nil {
		h.changed()
		h.publish(map[string]any{"type": "apps"})
	}
	return err
}

func (s *server) handleAgentApps(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	h, agent := s.agents.apps, cmp.Or(s.id, defaultAgent)
	if r.Method == http.MethodPost {
		var req struct {
			ID string `json:"id"`
			On bool   `json:"on"`
		}
		if !readBody(w, r, 1024, &req) {
			return
		}
		if err := h.setAgentApp(agent, req.ID, req.On, s.agents.infos()); err != nil {
			writeError(w, 404, plainText(err))
			return
		}
	}
	writeJSON(w, 200, map[string]any{"apps": h.agentApps(agent)})
}
