package main

// /api/apps: what the Integrations page shows and does. Answers never hold a
// key, only which ones are saved.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"io"
	"log"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

const maxAppBody = 64 << 10

func init() {
	handle("/api/apps", route{shared: true, serve: (*server).handleApps})
	handle("/api/apps/catalog", route{shared: true, serve: (*server).handleAppCatalog})
}

func (s *server) handleAppCatalog(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	type card struct {
		ID      string     `json:"id"`
		Name    string     `json:"name"`
		Kind    string     `json:"kind"`
		About   string     `json:"about,omitempty"`
		How     []string   `json:"how,omitempty"`
		Steps   []string   `json:"steps,omitempty"`
		Scopes  []string   `json:"scopes,omitempty"`
		Link    *appLink   `json:"link,omitempty"`
		Fields  []appField `json:"fields,omitempty"`
		Max     int        `json:"max"`
		Noun    string     `json:"noun,omitempty"`
		Example string     `json:"example,omitempty"`
		More    string     `json:"more,omitempty"`
		Label   string     `json:"label,omitempty"`
		Switch  *appSwitch `json:"switch,omitempty"`
		OwnApp  bool       `json:"ownApp,omitempty"`
		Return  string     `json:"return,omitempty"` // an own app's redirect address
	}
	cards := map[string]card{}
	for id, a := range appSpecs {
		c := card{a.ID, a.Name, a.Kind, a.About, a.How, a.Steps, a.Scopes, a.Link, a.Fields, a.Max, a.Noun, a.Example, a.More, a.Label, a.Switch, a.OwnApp, ""}
		if a.OwnApp && a.OAuth != nil {
			c.Return, _, _ = s.agents.apps.returnTo(*a.OAuth, cmp.Or(r.URL.Query().Get("origin"), "http://"+r.Host))
		}
		cards[id] = c
	}
	more := make([]directoryApp, 0, len(appDirectory))
	for _, d := range appDirectory {
		if !d.Tile {
			more = append(more, d)
		}
	}
	writeJSON(w, 200, map[string]any{"apps": cards, "more": more})
}

type toolkitView struct {
	ID        string     `json:"id"`
	Connected bool       `json:"connected"`
	Allow     bool       `json:"allow"`
	Access    *appAccess `json:"access,omitempty"`
	Switch    string     `json:"switch"`
	What      string     `json:"what"`
}

type accountView struct {
	ID        string            `json:"id"`
	App       string            `json:"app"`
	Label     string            `json:"label,omitempty"`
	Values    map[string]string `json:"values,omitempty"`
	Saved     []string          `json:"saved,omitempty"` // the secret fields that have a value
	SignedIn  bool              `json:"signedIn,omitempty"`
	Allow     bool              `json:"allow,omitempty"`
	Access    *appAccess        `json:"access,omitempty"`
	Checked   int64             `json:"checked,omitempty"`
	Problem   string            `json:"problem,omitempty"`
	Reconnect bool              `json:"reconnect,omitempty"`
	Tools     int               `json:"tools"`
	Always    []alwaysView      `json:"always,omitempty"`
	Toolkits  []toolkitView     `json:"toolkits,omitempty"`
}

type alwaysView struct {
	Agent string `json:"agent"`
	Tool  string `json:"tool"`
	Name  string `json:"name"`
}

type appsView struct {
	Available bool          `json:"available"`
	Reason    string        `json:"reason,omitempty"`
	Accounts  []accountView `json:"accounts"`
	Relink    []appRelink   `json:"relink,omitempty"`
	Agents    []agentInfo   `json:"agents"`
}

func (h *appsHub) view(agents []agentInfo) appsView {
	state := h.snapshot()
	v := appsView{Available: h.dir != "" && !h.offline, Accounts: []accountView{}, Relink: state.Relink, Agents: agents}
	switch {
	case h.offline:
		v.Reason = "Apps need the internet, and Local mode has no access to it. Use Live to connect them."
	case h.external:
		v.Reason = "Azaris doesn't run this agent, so it can't connect apps for it. Connect them on the machine that runs your Hermes gateway."
	case h.dir == "":
		v.Reason = "This is a demo. Set up your own workspace to connect apps."
	}
	for _, a := range state.Accounts {
		spec := appSpecs[a.App]
		if spec == nil {
			continue
		}
		view := accountView{ID: a.ID, App: a.App, Label: a.Label, Values: map[string]string{}, SignedIn: a.Grant != nil, Allow: a.Allow, Access: a.Access,
			Checked: a.Checked, Problem: a.Problem, Reconnect: a.Reconnect}
		for _, f := range spec.Fields {
			switch value := a.Values[f.Key]; {
			case value == "":
			case f.Secret || f.Multiline:
				view.Saved = append(view.Saved, f.Key)
			default:
				view.Values[f.Key] = value
			}
		}
		if login := a.Values["login"]; login != "" && a.App == appGitHub {
			view.Values["login"] = login
		}
		if a.App == appCustom {
			// The address may be a secret itself.
			view.Values["host"], view.Saved = hostOf(a.Values["url"]), []string{"url"}
			if a.Values["token"] != "" {
				view.Saved = append(view.Saved, "token")
			}
		}
		if e := a.Values["endpoint"]; e != "" {
			view.Values["host"] = hostOf(e)
		}
		h.mu.Lock()
		for _, tool := range h.tools[a.ID] {
			if spec.Script || a.App == appComposio || spec.rule(tool.Name, tool.Annotations, a.Allow) != toolHidden {
				view.Tools++
			}
		}
		h.mu.Unlock()
		for _, y := range a.Always {
			view.Always = append(view.Always, alwaysView{y.Agent, y.Tool, yesName(y.Tool)})
		}
		for _, kit := range sortedNames(a.Toolkits) {
			t := a.Toolkits[kit]
			label, what := guardSwitch(kit)
			view.Toolkits = append(view.Toolkits, toolkitView{kit, t.Connected, t.Allow, t.Access, label, what})
		}
		v.Accounts = append(v.Accounts, view)
	}
	return v
}

type appAction struct {
	Action  string            `json:"action"`
	App     string            `json:"app"`
	Account string            `json:"account"`
	Toolkit string            `json:"toolkit"`
	Label   *string           `json:"label"`
	Values  map[string]string `json:"values"`
	Origin  string            `json:"origin"`
	Address string            `json:"address"` // where a sign-in ended
	State   string            `json:"state"`
	On      bool              `json:"on"`
	From    string            `json:"from"` // the iCloud mailbox whose password a calendar uses too
	Access  *appAccess        `json:"access"`
	Agent   string            `json:"agent"`
	Tool    string            `json:"tool"`
}

func (r *agentRegistry) infos() []agentInfo {
	r.mu.Lock()
	defer r.mu.Unlock()
	list := []agentInfo{}
	for _, slot := range r.slots {
		if slot != nil {
			list = append(list, slot.info)
		}
	}
	return list
}

func (s *server) handleApps(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	h, agents := s.agents.apps, s.agents.infos()
	if r.Method == http.MethodGet {
		writeJSON(w, 200, h.view(agents))
		return
	}
	var a appAction
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAppBody))
	dec.DisallowUnknownFields()
	if dec.Decode(&a) != nil || dec.Decode(&struct{}{}) != io.EOF {
		writeError(w, 400, "This change could not be read.")
		return
	}
	if v := h.view(agents); !v.Available {
		writeError(w, 409, v.Reason)
		return
	}
	extra, err := h.act(r.Context(), a, agents)
	if err != nil {
		writeJSON(w, 422, map[string]any{"error": plainText(err), "state": h.view(agents)})
		return
	}
	if extra == nil {
		extra = map[string]any{}
	}
	extra["state"] = h.view(agents)
	writeJSON(w, 200, extra)
}

func (h *appsHub) act(ctx context.Context, a appAction, agents []agentInfo) (map[string]any, error) {
	gone := plainError("This app isn't connected anymore. Reload the page.")
	var have *appAccount
	if a.Account != "" {
		if have = h.account(a.Account); have == nil {
			return nil, gone
		}
		a.App = have.App
	}
	spec := appSpecs[a.App]
	edit := func(fn func(*appAccount) error) error {
		if have == nil {
			return gone
		}
		err := h.change(func(s *appsState) error {
			if saved := s.find(have.ID); saved != nil {
				return fn(saved)
			}
			return gone
		})
		if err == nil {
			h.changed()
			h.publish(map[string]any{"type": "apps"})
		}
		return err
	}
	switch a.Action {
	case "connect", "sign-in", "device-start":
		if spec == nil {
			return nil, plainError("Azaris doesn't know this app.")
		}
		next, err := h.draft(spec, have, a)
		if err != nil {
			return nil, err
		}
		if a.Action == "connect" {
			if spec.Kind == "oauth" || spec.Kind == "device" {
				return nil, plainError(spec.Name + " connects with a sign-in.")
			}
			saved, err := h.connect(ctx, next)
			if err != nil {
				return nil, err
			}
			return map[string]any{"account": saved.ID}, nil
		}
		if have == nil && len(h.snapshot().of(spec.ID)) >= spec.Max {
			return nil, tooMany(spec)
		}
		if a.Action == "device-start" {
			if spec.Kind != "device" {
				return nil, plainError("This app has no sign-in with a code.")
			}
			start, err := h.startDevice(ctx, spec, next.ID, next.Label, next.Values)
			return map[string]any{"device": start}, err
		}
		if spec.Kind != "oauth" && spec.Kind != "custom" && spec.Kind != "composio" {
			return nil, plainError("This app has no sign-in.")
		}
		start, err := h.signIn(ctx, spec, next.ID, next.Label, a.Origin, next.Values)
		return map[string]any{"signIn": start}, err
	case "device-poll":
		saved, err := h.pollDevice(ctx, a.State)
		if err != nil || saved == nil {
			return map[string]any{"waiting": err == nil}, err
		}
		return map[string]any{"account": saved.ID}, nil
	case "finish":
		u, err := url.Parse(strings.TrimSpace(a.Address))
		if err != nil || u.Host == "" {
			return nil, plainError("Copy the whole address from the other tab. It starts with http.")
		}
		saved, err := h.finish(ctx, u.Query(), u.Scheme+"://"+u.Host+u.Path)
		if err != nil {
			return nil, err
		}
		return map[string]any{"account": saved.ID}, nil
	case "check":
		if have == nil {
			return nil, gone
		}
		return nil, h.recheck(ctx, have.ID)
	case "disconnect":
		if have == nil {
			return nil, gone
		}
		return nil, h.disconnect(have.ID)
	case "rename":
		label := ""
		if a.Label != nil {
			label = strings.TrimSpace(*a.Label)
		}
		if err := validateDisplayLabel(label, maxLabelRunes); err != nil {
			return nil, plainError(err.Error())
		}
		return nil, edit(func(s *appAccount) error { s.Label = label; return nil })
	case "switch":
		if err := edit(func(s *appAccount) error {
			if a.Toolkit != "" {
				t := s.toolkit(a.Toolkit)
				if t == nil {
					return gone
				}
				t.Allow = a.On
				return nil
			}
			s.Allow = a.On
			return nil
		}); err != nil || a.Toolkit != "" || have.App == appComposio {
			return nil, err
		}
		// The app may offer other tools now.
		h.recheck(ctx, have.ID)
		return nil, nil
	case "access":
		if a.Access != nil {
			for id := range a.Access.Agents {
				if !slices.ContainsFunc(agents, func(x agentInfo) bool { return x.ID == id }) {
					delete(a.Access.Agents, id)
				}
			}
			if a.Access.Agents == nil {
				a.Access.Agents = map[string]bool{}
			}
		}
		return nil, edit(func(s *appAccount) error {
			if a.Toolkit != "" {
				t := s.toolkit(a.Toolkit)
				if t == nil {
					return gone
				}
				t.Access = a.Access
				return nil
			}
			s.Access = a.Access
			return nil
		})
	case "forget":
		return nil, edit(func(s *appAccount) error {
			s.Always = slices.DeleteFunc(s.Always, func(y appYes) bool { return y == appYes{a.Agent, a.Tool} })
			return nil
		})
	case "composio":
		return h.composioApp(ctx, have, a.Toolkit, a.On)
	case "dismiss":
		err := h.change(func(s *appsState) error { s.Relink = nil; return nil })
		h.publish(map[string]any{"type": "apps"})
		return nil, err
	}
	return nil, plainError("This change isn't known. Reload the page.")
}

func (a *appAccount) toolkit(kit string) *appToolkit {
	if a.App != appComposio || toolkitNames[kit] == "" && a.Toolkits[kit] == nil {
		return nil
	}
	if a.Toolkits == nil {
		a.Toolkits = map[string]*appToolkit{}
	}
	if a.Toolkits[kit] == nil {
		a.Toolkits[kit] = &appToolkit{}
	}
	return a.Toolkits[kit]
}

// draft is the account as it would be with what the owner typed.
func (h *appsHub) draft(spec *appSpec, have *appAccount, a appAction) (*appAccount, error) {
	next, old := &appAccount{App: spec.ID}, map[string]string(nil)
	if have != nil {
		next, old = have, have.Values
	}
	if have == nil && spec.PerAgent {
		next.Access = &appAccess{Agents: map[string]bool{cmp.Or(a.Agent, defaultAgent): true}}
	}
	if have == nil && spec.Switch != nil {
		next.Allow = a.On
	}
	if a.Label != nil {
		next.Label = strings.TrimSpace(*a.Label)
		if utf8.RuneCountInString(next.Label) > maxLabelRunes || strings.ContainsFunc(next.Label, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
			return nil, plainError("Use a shorter label.")
		}
	}
	if spec.Kind == "custom" {
		return next, h.draftCustom(next, a)
	}
	if spec.ID == appComposio {
		// A sign-in replaces the key, and a key the sign-in.
		if next.Grant = nil; a.Action == "sign-in" {
			next.Values = nil
			return next, nil
		}
	}
	if a.From != "" && spec.ID == appCalendar {
		state := h.snapshot()
		mailbox := state.find(a.From)
		if mailbox == nil || mailbox.App != appEmail || mailbox.Values["provider"] != "icloud" {
			return nil, plainError("That mailbox isn't connected any more. Reload the page.")
		}
		a.Values = maps.Clone(a.Values)
		if a.Values == nil {
			a.Values = map[string]string{}
		}
		a.Values["password"] = mailbox.Values["password"]
		a.Values["email"] = cmp.Or(strings.TrimSpace(a.Values["email"]), mailbox.Values["email"])
	}
	values, err := spec.clean(a.Values, old, h.insecure())
	if err != nil {
		return nil, err
	}
	if spec.ID == appComposio && old["endpoint"] != "" && a.Values["api_key"] == "" {
		values["endpoint"], values["header"] = old["endpoint"], old["header"]
	}
	// A second account needs a name, or nobody can tell them apart.
	if next.Values = values; next.Label == "" && spec.Max > 1 {
		next.Label = values[spec.Label]
		if u, err := url.Parse(next.Label); err == nil && u.Host != "" {
			next.Label = u.Host
		}
	}
	for _, other := range h.snapshot().of(spec.ID) {
		if other.ID == next.ID {
			continue
		}
		if next.Label != "" && strings.EqualFold(other.Label, next.Label) {
			return nil, plainError("You already have " + cmp.Or(spec.Noun, "account") + " “" + next.Label + "”. Use another label.")
		}
		if spec.Kind == "key" && maps.Equal(other.Values, values) || spec.ID == appGitHub && other.Values["token"] == values["token"] {
			return nil, plainError("This key is already connected.")
		}
		if next.Label == "" && spec.ID != appGitHub {
			return nil, plainError("Give this " + cmp.Or(spec.Noun, "account") + " a label, so your agents can tell them apart.")
		}
	}
	return next, nil
}

func (h *appsHub) draftCustom(next *appAccount, a appAction) error {
	v := maps.Clone(next.Values)
	if v == nil {
		v = map[string]string{}
	}
	for key, value := range a.Values {
		value = strings.TrimSpace(value)
		switch {
		case key != "url" && key != "token":
			return plainError("Unknown field.")
		case value != "":
			v[key] = value
		}
	}
	if v["url"] == "" {
		return plainError("Enter the server's address.")
	}
	if err := validateCustomHTTPSURL(v["url"], h.insecure()); err != nil {
		return plainError(err.Error())
	}
	if hostOf(v["url"]) != hostOf(next.Values["url"]) && a.Values["token"] == "" {
		delete(v, "token") // a key belongs to the server it was typed for
	}
	if a.Action == "sign-in" {
		delete(v, "token")
	} else {
		next.Grant = nil
	}
	if v["token"] != "" {
		if err := validateSecretValue(v["token"], 1); err != nil {
			return plainError(err.Error())
		}
	}
	next.Values = v
	others := h.snapshot().of(appCustom)
	if next.Label == "" {
		host := hostOf(v["url"])
		next.Label = host
		for n := 2; slices.ContainsFunc(others, func(o *appAccount) bool { return o.ID != next.ID && strings.EqualFold(o.Label, next.Label) }); n++ {
			next.Label = host + " " + strconv.Itoa(n)
		}
	}
	for _, other := range others {
		switch {
		case other.ID == next.ID:
		case other.Values["url"] == v["url"]:
			return plainError("This server is already connected.")
		case strings.EqualFold(other.Label, next.Label):
			return plainError("You already have a server with this name.")
		}
	}
	return nil
}

func (h *appsHub) disconnect(id string) error {
	err := h.change(func(s *appsState) error {
		s.Accounts = slices.DeleteFunc(s.Accounts, func(a *appAccount) bool { return a.ID == id })
		return nil
	})
	if err != nil {
		return err
	}
	h.setTools(id, nil)
	h.mu.Lock()
	for key := range h.yes {
		if strings.Contains(key, "|"+id+"|") {
			delete(h.yes, key)
		}
	}
	h.mu.Unlock()
	h.changed()
	h.publish(map[string]any{"type": "apps"})
	return nil
}

// composioApp checks one app in the owner's Composio account. With start, and
// when it isn't connected, it returns the page where the owner signs in to it.
// a may be nil.
func (h *appsHub) composioApp(ctx context.Context, a *appAccount, kit string, start bool) (map[string]any, error) {
	accounts := h.snapshot().of(appComposio)
	if len(accounts) == 0 {
		return nil, plainError("Connect your Composio account first.")
	}
	if toolkitNames[kit] == "" {
		return nil, plainError("Azaris doesn't know this app.")
	}
	if a == nil || a.App != appComposio {
		// An earlier release may have left more than one: the one that has it.
		a = accounts[max(0, slices.IndexFunc(accounts, func(c *appAccount) bool { return c.Toolkits[kit] != nil && c.Toolkits[kit].Connected }))]
	}
	ctx, cancel := context.WithTimeout(ctx, appCheckTime)
	defer cancel()
	manage := func(does string) (on, known bool, link string, err error) {
		toolkits := any([]string{kit})
		if does != "" {
			toolkits = []map[string]string{{"name": kit, "action": does}}
		}
		result, _, err := h.call(ctx, a, composioManage, map[string]any{"toolkits": toolkits}, true)
		if err != nil {
			return false, false, "", err
		}
		text := result.text()
		h.learn(a.ID, text)
		seen, links := readToolkits(text)
		if on, known = seen[kit]; !known {
			log.Printf("apps: Composio's answer about %s can't be read: %s", kit, outline(text))
		}
		return on, known, links[kit], nil
	}
	// Asked for an app by name only, Composio makes a new connection each time.
	// Its older servers look first, and know no actions.
	look, add := "list", "add"
	if !h.composioActs(a.ID) {
		look, add = "", ""
	}
	on, known, link, err := manage(look)
	if err == nil && !on && start && link == "" {
		on, known, link, err = manage(add)
	}
	switch {
	case err != nil:
		return nil, err
	case !on && link != "":
		return map[string]any{"connected": false, "url": link}, nil
	case !known && start:
		return nil, plainError("Composio couldn't open " + toolkitName(kit) + ". Try again, or connect it at dashboard.composio.dev.")
	case !known:
		return nil, plainError("Azaris couldn't tell from Composio's answer whether " + toolkitName(kit) + " is connected. Try again in a moment.")
	}
	return map[string]any{"connected": on}, nil
}

// composioActs reports whether an account's server takes an action for each app.
func (h *appsHub) composioActs(id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.ContainsFunc(h.tools[id], func(t appTool) bool {
		return t.Name == composioManage && bytes.Contains(t.InputSchema, []byte(`"action"`))
	})
}

func (s *appsState) dropRelink(id string) {
	s.Relink = slices.DeleteFunc(s.Relink, func(r appRelink) bool { return r.ID == id })
}
