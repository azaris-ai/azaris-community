package main

// Until 0.6 every agent had its own connections: integrations.json,
// provider-tools.json with a file for each sign-in, and
// mail/mail_calendar.json. They move into the shared store on the first start.

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const (
	oldAppsFile     = "integrations.json"
	oldProviderFile = "provider-tools.json"
	oldProviderDir  = "provider-tools"
	oldMailFile     = "mail_calendar.json"
)

// openApps opens the store with the first agent, and brings in what this
// agent had to itself.
func (s *server) openApps(ctx context.Context, dir string, offline bool) error {
	h, state := s.agents.apps, filepath.Join(dir, managedStateDir)
	if s.id == defaultAgent {
		h.offline = offline
		if err := h.open(state); err != nil {
			return err
		}
		if !offline {
			go h.keepFresh(ctx)
		}
	}
	if err := h.adopt(s.id, state, s.user, s.id == defaultAgent && onlyAgent(state)); err != nil {
		// The old files are still there, so the next start tries again.
		log.Printf("apps: %v", err)
	}
	if !offline {
		go h.catchUp(ctx)
	}
	return nil
}

func onlyAgent(state string) bool {
	raw, err := os.ReadFile(filepath.Join(state, "agents.json"))
	var list []json.RawMessage
	return errors.Is(err, os.ErrNotExist) || json.Unmarshal(raw, &list) == nil && len(list) < 2
}

type oldKey struct {
	EndpointURL string `json:"endpointUrl"`
	HeaderMode  string `json:"headerMode"`
	APIKey      string `json:"apiKey"`
	Name        string `json:"name"`
}

type oldApps struct {
	Inkbox   *oldKey `json:"inkbox"`
	Composio *oldKey `json:"composio"`
	GitHub   *struct {
		Label string `json:"accountLabel"`
		Token string `json:"token"`
	} `json:"github"`
	Custom    map[string]*oldKey `json:"custom"`
	Providers map[string]struct {
		Values map[string]string `json:"values"`
		OAuth  bool              `json:"oauth"`
	} `json:"providers"`
	Email *struct {
		Provider string `json:"provider"`
		Username string `json:"username"`
		Password string `json:"password"`
	} `json:"email"`
	Calendar *struct {
		Username string `json:"username"`
		Password string `json:"password"`
	} `json:"apple_calendar"`
}

type oldGrant struct {
	Upstream      string `json:"upstream"`
	TokenEndpoint string `json:"token_endpoint"`
	ClientID      string `json:"client_id"`
	ClientSecret  string `json:"client_secret"`
	Resource      string `json:"resource"`
	AccessToken   string `json:"access_token"`
	RefreshToken  string `json:"refresh_token"`
	ExpiresAt     int64  `json:"expires_at"`
	Scope         string `json:"scope"`
}

// adopt moves one agent's own connections into the shared store. Only that
// agent may use them until the owner says otherwise, unless it is the only
// one. The old files go once the new one is safely written.
func (h *appsHub) adopt(agent, stateDir string, user *agentUser, alone bool) error {
	var old oldApps
	mail, broken := filepath.Join(mailDir, oldMailFile), false
	read := func(name string, out any) bool {
		raw, err := os.ReadFile(filepath.Join(stateDir, name))
		if err == nil && json.Unmarshal(raw, out) != nil || ignoreMissing(err) != nil {
			broken = true
		}
		return err == nil
	}
	any := read(oldAppsFile, &old)
	any = read(oldProviderFile, &old) || any
	as(user, func() error { any = read(mail, &old) || any; return nil })
	if broken {
		return errors.New("the app connections of an earlier release can't be read")
	}
	signIns := filepath.Join(stateDir, oldProviderDir)
	if !any {
		return as(user, func() error { return emptyFolder(signIns) })
	}
	var found []*appAccount
	add := func(app, label string, values map[string]string, grant *appGrant) *appAccount {
		a := &appAccount{App: app, Label: label, Values: values, Grant: grant}
		found = append(found, a)
		return a
	}
	if c := old.Composio; c != nil && c.APIKey != "" {
		values := map[string]string{"api_key": c.APIKey}
		if !strings.HasPrefix(c.APIKey, "ck_") {
			values["endpoint"], values["header"] = c.EndpointURL, c.HeaderMode
		}
		add(appComposio, "", values, nil)
	}
	if i := old.Inkbox; i != nil && i.APIKey != "" {
		add(appInkbox, "", map[string]string{"api_key": i.APIKey}, nil)
	}
	if g := old.GitHub; g != nil && g.Token != "" {
		add(appGitHub, g.Label, map[string]string{"token": g.Token}, nil)
	}
	for _, slot := range slices.Sorted(maps.Keys(old.Custom)) {
		if c := old.Custom[slot]; c != nil && c.EndpointURL != "" {
			values := map[string]string{"url": c.EndpointURL}
			if c.APIKey != "" {
				values["token"] = c.APIKey
			}
			if c.Name == "" {
				c.Name = hostOf(c.EndpointURL)
			}
			add(appCustom, c.Name, values, nil)
		}
	}
	for _, id := range slices.Sorted(maps.Keys(old.Providers)) {
		p := old.Providers[id]
		if appSpecs[id] == nil {
			continue
		}
		if !p.OAuth {
			add(id, "", p.Values, nil)
			continue
		}
		var g oldGrant
		as(user, func() error { read(filepath.Join(oldProviderDir, id+".oauth.json"), &g); return nil })
		if g.AccessToken != "" {
			add(id, "", nil, &appGrant{Endpoint: g.Upstream, TokenURL: g.TokenEndpoint, ClientID: g.ClientID, ClientSecret: g.ClientSecret,
				Resource: g.Resource, Scope: g.Scope, Access: g.AccessToken, Refresh: g.RefreshToken, Expires: g.ExpiresAt})
		}
	}
	if m := old.Email; m != nil && m.Password != "" {
		values := map[string]string{"provider": m.Provider, "email": m.Username, "password": m.Password}
		if fixMailbox(values, false) == nil {
			add(appEmail, m.Username, values, nil)
		}
	}
	if m := old.Calendar; m != nil && m.Password != "" {
		add(appCalendar, "", map[string]string{"email": m.Username, "password": m.Password}, nil)
	}
	if err := h.change(func(s *appsState) error {
		for _, a := range found {
			s.take(a, agent, alone)
		}
		return nil
	}); err != nil {
		return err
	}
	return errors.Join(ignoreMissing(os.Remove(filepath.Join(stateDir, oldAppsFile))), ignoreMissing(os.Remove(filepath.Join(stateDir, oldProviderFile))),
		as(user, func() error {
			return errors.Join(emptyFolder(signIns), ignoreMissing(os.Remove(filepath.Join(stateDir, mail))))
		}))
}

// emptyFolder erases what is in a folder of the agent's. The folder itself is
// in one of the server's, where the agent's user can't change anything.
func emptyFolder(dir string) error {
	list, err := os.ReadDir(dir)
	err = ignoreMissing(err)
	for _, e := range list {
		err = errors.Join(err, os.RemoveAll(filepath.Join(dir, e.Name())))
	}
	return err
}

func ignoreMissing(err error) error {
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// take adds an adopted account, or opens the same one to one more agent.
func (s *appsState) take(a *appAccount, agent string, alone bool) {
	a.settle()
	for _, have := range s.of(a.App) {
		same := maps.Equal(have.Values, a.Values) && (have.Grant == nil) == (a.Grant == nil)
		if same && (a.Grant == nil || *have.Grant == *a.Grant) {
			if have.Access != nil {
				have.Access.Agents[agent] = true
			}
			return
		}
	}
	a.ID = s.freeID(a.App)
	if spec := appSpecs[a.App]; !alone || spec.PerAgent {
		a.Access = &appAccess{Agents: map[string]bool{agent: true}}
	}
	if a.Label == "" && a.ID != a.App {
		a.Label = appSpecs[a.App].Name + " " + strings.TrimPrefix(a.ID, a.App+"_")
	}
	s.Accounts = append(s.Accounts, a)
}
