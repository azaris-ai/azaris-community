package main

import (
	"net/http"
	"net/url"
	"strings"
)

const (
	grokProviderID = "xai-oauth"
	grokUsage      = "https://grok.com/dashboard"
)

var grokProvider = managedProvider{ID: "supergrok", Name: "Grok subscription", Hermes: grokProviderID, BaseURL: "https://api.x.ai/v1", Model: "grok-4.7"}

var planProviders = []managedProvider{chatgptProvider, grokProvider}

func planProvider(id string) (managedProvider, bool) {
	for _, p := range planProviders {
		if p.ID == id {
			return p, true
		}
	}
	return nativeProvider(id)
}

func (m *managedRuntime) servePlan(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/subscriptions/")
	if id == "limits" {
		m.serveLimits(w, r)
		return
	}
	if n := m.plans.native[id]; n != nil {
		m.serveNativePlan(n, w, r)
		return
	}
	switch id {
	case chatgptID:
		m.plans.chatgpt.ServeHTTP(w, r)
	case chatgptLimitsID:
		m.plans.limits.ServeHTTP(w, r)
	case grokProvider.ID:
		m.plans.grok.ServeHTTP(w, r)
	default:
		writeError(w, 404, "Unknown subscription.")
	}
}

// Accept only the provider's interactive page. A URL emitted by a subprocess
// is never an instruction to open an arbitrary destination.
func grokVerificationLink(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || len(raw) > 512 {
		return ""
	}
	switch u.Host {
	case "auth.x.ai", "accounts.x.ai", "grok.com", "x.ai":
	default:
		return ""
	}
	for key := range u.Query() {
		if key != "user_code" && key != "code" && key != "userCode" {
			return ""
		}
	}
	return u.String()
}
