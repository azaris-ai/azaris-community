package main

import (
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"slices"
	"strings"
)

// settings.json remains compatible with single-provider installations. Keep
// exactly one active connection. Never implicitly promote a backup on failure.
type savedCredential struct {
	Model   string `json:"model"`
	APIKey  string `json:"apiKey"`
	BaseURL string `json:"baseUrl,omitempty"`
}

func apiProviders() []managedProvider {
	return append(append([]managedProvider(nil), managedProviders...), additionalProviders()...)
}

func modelProvider(id string) (managedProvider, bool) {
	if p, ok := planProvider(id); ok {
		return p, true
	}
	return findManagedProvider(id)
}

func keyBinding(p managedProvider) string {
	if p.ID == "custom" {
		return p.BaseURL
	}
	return ""
}

func (s *managedSettingsFile) boundTo(p managedProvider) bool {
	return s.Provider == p.ID && s.BaseURL == keyBinding(p)
}

func (s *managedSettingsFile) credential(p managedProvider) (savedCredential, bool) {
	if s == nil {
		return savedCredential{}, false
	}
	if s.boundTo(p) && s.APIKey != "" {
		return savedCredential{s.Model, s.APIKey, s.BaseURL}, true
	}
	key, ok := s.Connections[p.ID]
	return key, ok && key.BaseURL == keyBinding(p) && key.APIKey != ""
}

// signedInPlan is a plan other than except that this agent could run on now.
func (m *managedRuntime) signedInPlan(except string) (managedProvider, bool) {
	if m.plans == nil {
		return managedProvider{}, false
	}
	for _, p := range append(slices.Clone(planProviders), nativeProviders...) {
		expired := p.ID == chatgptID && m.plans.chatgpt.account().Expired || p.ID == grokProvider.ID && m.plans.grok.account().Expired
		if p.ID != except && m.plans.connected(p.ID) && !expired {
			return p, true
		}
	}
	return managedProvider{}, false
}

func validCredentialModel(id string) bool {
	return modelRE.MatchString(id) && !strings.Contains(id, "..") && safeModelPath(id)
}

func (s *managedSettingsFile) validate() error {
	if validAPIKey(s.GatewayKey) != nil {
		return errors.New("invalid gateway settings")
	}
	if !efforts[s.Effort] {
		s.Effort = ""
	}
	for id, k := range s.Connections {
		p, ok := findManagedProvider(id)
		if !ok || k.BaseURL != keyBinding(p) || !validCredentialModel(k.Model) || validAPIKey(k.APIKey) != nil || id == s.Provider {
			delete(s.Connections, id)
		}
	}
	if s.Provider == "" && s.APIKey == "" && s.Model == "" {
		return nil
	}
	p, ok := modelProvider(s.Provider)
	gone := s.Provider == "gemini" || s.Provider == "google-ai-ultra" // offered by earlier builds
	if gone || s.Provider == "custom" && (!ok || !s.boundTo(p)) {
		// A changed operator endpoint cannot inherit a previous server's credential.
		s.Provider, s.APIKey, s.BaseURL, s.Model = "", "", "", ""
		return nil
	}
	if !ok || !s.boundTo(p) || !validCredentialModel(s.Model) {
		return errors.New("invalid model settings")
	}
	if _, plan := planProvider(s.Provider); plan {
		if s.APIKey != "" || !planModel(p, s.Model) {
			return errors.New("invalid subscription settings")
		}
	} else if validAPIKey(s.APIKey) != nil {
		return errors.New("invalid provider settings")
	}
	return nil
}

func (m *managedRuntime) configured() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.settings != nil && m.settings.Provider != ""
}

func (m *managedRuntime) savedKey(p managedProvider) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	k, ok := m.settings.credential(p)
	if !ok {
		return ""
	}
	return k.APIKey
}

func (m *managedRuntime) describeProvider(p managedProvider) setupProvider {
	view := setupProvider{ID: p.ID, Name: p.Name, Model: p.Model, BaseURL: keyBinding(p)}
	if _, plan := planProvider(p.ID); plan {
		view.Kind = "subscription"
		if m.plans != nil && m.plans.connected(p.ID) {
			view.Saved = true
			view.SavedModel = p.Model
			m.mu.Lock()
			if m.settings != nil && m.settings.Provider == p.ID {
				view.SavedModel = m.settings.Model
			}
			m.mu.Unlock()
		}
	} else if m.memory == nil {
		m.mu.Lock()
		key, saved := m.settings.credential(p)
		m.mu.Unlock()
		if saved {
			view.Saved = true
			view.SavedModel = key.Model
		}
	}
	return view
}

// Caller holds opMu. Never mutate a map in a published settings snapshot.
func (m *managedRuntime) changeConnection(req setupRequest) (int, string) {
	if m.closed || m.memory != nil {
		return 403, "Model changes are unavailable."
	}
	prov, ok := modelProvider(*req.Provider)
	if !ok {
		return 400, "Unknown provider."
	}
	m.mu.Lock()
	prev := m.settings
	m.mu.Unlock()
	next := managedSettingsFile{}
	if prev != nil {
		next = *prev
		next.Connections = maps.Clone(prev.Connections)
	}
	if next.Connections == nil {
		next.Connections = make(map[string]savedCredential)
	}
	followed := next.Follow
	if followed {
		// A choice made here is this agent's own. The main agent's keys
		// were never this one's to keep.
		next.Follow = false
		next.Connections = map[string]savedCredential{}
	}
	restart := true
	_, plan := planProvider(prov.ID)
	if req.Action == "effort" {
		if req.Model != nil || req.APIKey != nil || req.Effort == nil || !efforts[*req.Effort] {
			return 400, "Choose an effort from low to max."
		}
		if next.Provider != prov.ID {
			return 409, "The active model changed. Reload and try again."
		}
		if next.Effort == *req.Effort {
			return 200, ""
		}
		next.Effort = *req.Effort
	} else if req.Action == "fast" {
		if req.Model != nil || req.APIKey != nil || req.Effort != nil || req.Fast == nil || prov.ID != fastProvider {
			return 400, "Fast mode is on or off, for ChatGPT."
		}
		if next.Provider != prov.ID {
			return 409, "The active model changed. Reload and try again."
		}
		next.Fast = *req.Fast
		restart = false // each message says which it wants
	} else if req.Fast != nil {
		return 400, "Change Fast mode on its own."
	} else if req.Effort != nil {
		return 400, "Change effort on its own."
	} else if req.Action == "disconnect" {
		if req.Model != nil || req.APIKey != nil {
			return 400, "Disconnect takes only a provider."
		}
		if next.Provider == prov.ID {
			next.Provider, next.APIKey, next.Model, next.BaseURL = "", "", "", ""
			// Go on with a plan the agent is still signed in to. Another key is
			// billed for each message, so that one waits to be chosen.
			if p, ok := m.signedInPlan(prov.ID); ok {
				next.Provider, next.Model = p.ID, p.Model
			}
		} else {
			if _, ok := next.Connections[prov.ID]; !ok {
				return 404, "Connection not found."
			}
			restart = false
		}
		delete(next.Connections, prov.ID)
	} else {
		model := prov.Model
		if req.Model != nil && strings.TrimSpace(*req.Model) != "" {
			model = strings.TrimSpace(*req.Model)
		}
		if !validCredentialModel(model) {
			return 400, "Choose a valid model ID."
		}
		key := ""
		if req.APIKey != nil {
			key = strings.TrimSpace(*req.APIKey)
		}
		if plan {
			if key != "" || !planModel(prov, model) {
				return 400, "Use the subscription sign-in and one of its models."
			}
			if m.plans != nil {
				if n := m.plans.native[prov.ID]; n != nil && n.check(m.plans.ctx, "status") != nil {
					return 503, "Could not verify the local sign-in."
				}
			}
			if m.plans == nil || !m.plans.connected(prov.ID) {
				return 409, "Sign in to this subscription first."
			}
		} else {
			if key == "" {
				key = m.savedKey(prov)
			}
			if validAPIKey(key) != nil {
				return 400, "Enter a valid API key for this provider."
			}
		}
		if next.APIKey != "" && next.Provider != prov.ID && !followed {
			next.Connections[next.Provider] = savedCredential{next.Model, next.APIKey, next.BaseURL}
		}
		delete(next.Connections, prov.ID)
		next.Provider, next.APIKey, next.Model, next.BaseURL = prov.ID, key, model, keyBinding(prov)
	}
	if next.GatewayKey == "" {
		gk, err := newGatewayKey()
		if err != nil {
			return 500, "Could not create the gateway key."
		}
		next.GatewayKey = gk
	}
	data, _ := json.Marshal(next)
	if err := writeSecret(filepath.Join(m.stateDir, managedSettings), data); err != nil {
		return 500, "Could not save connections. Check the data volume."
	}
	m.mu.Lock()
	m.settings = &next
	tell := m.onConnection
	m.mu.Unlock()
	if tell != nil {
		go tell()
	}
	if restart {
		if err := m.applyLocked(); err != nil {
			// A failed switch must not leave the previous billable provider running.
			m.stopLocked()
			m.setErr("Saved, but the agent could not restart. Check provider settings.")
			return 500, "Saved, but " + err.Error() + "."
		}
	}
	return 200, ""
}
