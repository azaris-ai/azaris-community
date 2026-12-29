package main

import (
	"os"
	"regexp"
	"strings"
)

// These are Hermes provider IDs. Anthropic expects the root URL for the
// Messages API.
func additionalProviders() []managedProvider {
	providers := []managedProvider{
		{ID: "anthropic", Name: "Anthropic", Hermes: "anthropic", BaseURL: "https://api.anthropic.com", KeyEnv: "ANTHROPIC_API_KEY", Model: "claude-opus-5-6"},
		{ID: "xai", Name: "xAI", Hermes: "xai", BaseURL: "https://api.grok.com/v1", KeyEnv: "XAI_API_KEY", Model: "grok-4.7"},
	}
	// Only the operator can choose a custom endpoint. There is no portable
	// default model ID for OpenAI-compatible services.
	if base := customProviderURL(os.Getenv("AZARIS_CUSTOM_BASE_URL")); base != "" {
		providers = append(providers, managedProvider{ID: "custom", Name: "OpenAI-compatible", Hermes: "custom", BaseURL: base, KeyEnv: "OPENAI_API_KEY"})
	}
	return providers
}

var providerPath = regexp.MustCompile(`^[A-Za-z0-9._~/-]*$`)

// Keep the base unambiguous across Go, YAML, the Python HTTP client and
// the saved-key origin check. Never treat a URL as a place for credentials.
func customProviderURL(raw string) string {
	u, err := parseStrictHTTPSURL(raw, false)
	if err != nil || strings.ContainsAny(raw, "?#%") || !providerPath.MatchString(u.Path) {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if strings.HasSuffix(host, ".") || strings.HasSuffix(u.Host, ":") || strings.HasPrefix(host[strings.LastIndexByte(host, '.')+1:], "0x") {
		return ""
	}
	path := strings.TrimSuffix(u.Path, "/")
	if path != "" && !safeModelPath(strings.TrimPrefix(path, "/")) {
		return ""
	}
	return "https://" + host + path
}
