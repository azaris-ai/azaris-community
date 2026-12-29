package main

import (
	"strings"
	"time"
)

// catalogModel is what the model picker knows about a model: its name, price
// tag, context and abilities. The provider's own list decides which models a
// key or plan can run. An ID missing here still works and shows without
// these details.
type catalogModel struct {
	OpenRouter string // ID on OpenRouter
	Native     string // ID on the vendor's own API
	Name       string
	Vendor     string
	// List prices in US dollars per million tokens, from OpenRouter's public
	// model list (December 2026). Providers can change them at any time.
	Input, Output     float64
	ContextK          int
	Vision, Reasoning bool
	Recommended       bool // tested with Azaris agents
	Added             string
}

var modelCatalog = []catalogModel{
	// OpenAI
	{OpenRouter: "openai/gpt-6.2-sol", Native: "gpt-6.2-sol", Name: "GPT-6.2 Sol", Vendor: "openai", Input: 2, Output: 10, ContextK: 1050, Vision: true, Reasoning: true, Recommended: true, Added: "2026-11-17"},
	{OpenRouter: "openai/gpt-6.2-astra", Native: "gpt-6.2-astra", Name: "GPT-6.2 Astra", Vendor: "openai", Input: 8, Output: 40, ContextK: 1050, Vision: true, Reasoning: true, Recommended: true, Added: "2026-11-17"},
	{OpenRouter: "openai/gpt-6.1-sol", Native: "gpt-6.1-sol", Name: "GPT-6.1 Sol", Vendor: "openai", Input: 2, Output: 10, ContextK: 1050, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-29"},
	{OpenRouter: "openai/gpt-6-astra", Native: "gpt-6-astra", Name: "GPT-6 Astra", Vendor: "openai", Input: 10, Output: 50, ContextK: 1050, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-04"},
	{OpenRouter: "openai/gpt-6-sol", Native: "gpt-6-sol", Name: "GPT-6 Sol", Vendor: "openai", Input: 2, Output: 10, ContextK: 1050, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-22"},
	{OpenRouter: "openai/gpt-6-luna", Native: "gpt-6-luna", Name: "GPT-6 Luna", Vendor: "openai", Input: 0.10, Output: 0.50, ContextK: 1050, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-22"},
	{OpenRouter: "openai/gpt-5.6-sol", Native: "gpt-5.6-sol", Name: "GPT-5.6 Sol", Vendor: "openai", Input: 2, Output: 10, ContextK: 1050, Vision: true, Reasoning: true, Added: "2026-07-09"},
	{OpenRouter: "openai/gpt-5.6-terra", Native: "gpt-5.6-terra", Name: "GPT-5.6 Terra", Vendor: "openai", Input: 2, Output: 12, ContextK: 1050, Vision: true, Reasoning: true, Recommended: true, Added: "2026-07-09"},
	{OpenRouter: "openai/gpt-5.6-luna", Native: "gpt-5.6-luna", Name: "GPT-5.6 Luna", Vendor: "openai", Input: 0.20, Output: 1.20, ContextK: 1050, Vision: true, Reasoning: true, Added: "2026-07-09"},
	{OpenRouter: "openai/gpt-5.5", Native: "gpt-5.5", Name: "GPT-5.5", Vendor: "openai", Input: 5, Output: 30, ContextK: 1050, Vision: true, Reasoning: true, Recommended: true, Added: "2026-04-24"},
	{OpenRouter: "openai/gpt-5.4", Native: "gpt-5.4", Name: "GPT-5.4", Vendor: "openai", Input: 2.5, Output: 15, ContextK: 1050, Vision: true, Reasoning: true, Added: "2026-03-05"},
	{OpenRouter: "openai/gpt-5.4-mini", Native: "gpt-5.4-mini", Name: "GPT-5.4 Mini", Vendor: "openai", Input: 0.75, Output: 4.5, ContextK: 400, Vision: true, Reasoning: true, Added: "2026-03-17"},
	{OpenRouter: "openai/gpt-6.3-astra", Native: "gpt-6.3-astra", Name: "GPT-6.3 Astra", Vendor: "openai", Input: 8, Output: 40, ContextK: 1050, Vision: true, Reasoning: true, Added: "2026-12-11"},
	{OpenRouter: "openai/gpt-6.1-terra", Native: "gpt-6.1-terra", Name: "GPT-6.1 Terra", Vendor: "openai", Input: 1, Output: 5, ContextK: 1050, Vision: true, Reasoning: true, Added: "2026-10-26"},

	// Anthropic
	{OpenRouter: "anthropic/claude-opus-5.6", Native: "claude-opus-5-6", Name: "Claude Opus 5.6", Vendor: "anthropic", Input: 4, Output: 20, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-12-21"},
	{OpenRouter: "anthropic/claude-sonnet-5.6", Native: "claude-sonnet-5-6", Name: "Claude Sonnet 5.6", Vendor: "anthropic", Input: 2, Output: 10, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-12-21"},
	{OpenRouter: "anthropic/claude-sonnet-5.5", Native: "claude-sonnet-5-5", Name: "Claude Sonnet 5.5", Vendor: "anthropic", Input: 2, Output: 10, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-28"},
	{OpenRouter: "anthropic/claude-opus-5.5", Native: "claude-opus-5-5", Name: "Claude Opus 5.5", Vendor: "anthropic", Input: 4, Output: 20, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-22"},
	{OpenRouter: "anthropic/claude-fable-5.1", Native: "claude-fable-5-1", Name: "Claude Fable 5.1", Vendor: "anthropic", Input: 10, Output: 50, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-01"},
	{OpenRouter: "anthropic/claude-sonnet-5", Native: "claude-sonnet-5", Name: "Claude Sonnet 5", Vendor: "anthropic", Input: 2, Output: 10, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-06-30"},
	{OpenRouter: "anthropic/claude-opus-5", Native: "claude-opus-5", Name: "Claude Opus 5", Vendor: "anthropic", Input: 5, Output: 25, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-07-24"},
	{OpenRouter: "anthropic/claude-fable-5", Native: "claude-fable-5", Name: "Claude Fable 5", Vendor: "anthropic", Input: 10, Output: 50, ContextK: 1000, Vision: true, Reasoning: true, Added: "2026-06-09"},
	{OpenRouter: "anthropic/claude-opus-4.8", Native: "claude-opus-4-8", Name: "Claude Opus 4.8", Vendor: "anthropic", Input: 5, Output: 25, ContextK: 1000, Vision: true, Reasoning: true, Added: "2026-05-27"},
	{OpenRouter: "anthropic/claude-sonnet-4.6", Native: "claude-sonnet-4-6", Name: "Claude Sonnet 4.6", Vendor: "anthropic", Input: 3, Output: 15, ContextK: 1000, Vision: true, Reasoning: true, Added: "2026-02-17"},
	{OpenRouter: "anthropic/claude-sonnet-4.5", Native: "claude-sonnet-4-5", Name: "Claude Sonnet 4.5", Vendor: "anthropic", Input: 3, Output: 15, ContextK: 1000, Vision: true, Reasoning: true, Added: "2025-09-29"},
	{OpenRouter: "anthropic/claude-haiku-4.5", Native: "claude-haiku-4-5", Name: "Claude Haiku 4.5", Vendor: "anthropic", Input: 1, Output: 5, ContextK: 200, Vision: true, Reasoning: true, Added: "2025-10-15"},
	{OpenRouter: "anthropic/claude-fable-5.2", Native: "claude-fable-5-2", Name: "Claude Fable 5.2", Vendor: "anthropic", Input: 8, Output: 40, ContextK: 1000, Vision: true, Reasoning: true, Added: "2026-11-09"},
	{OpenRouter: "anthropic/claude-haiku-5.5", Native: "claude-haiku-5-5", Name: "Claude Haiku 5.5", Vendor: "anthropic", Input: 0.10, Output: 0.50, ContextK: 1000, Vision: true, Reasoning: true, Added: "2026-10-07"},

	// Google
	{OpenRouter: "google/gemini-3.8-flash", Native: "gemini-3.8-flash", Name: "Gemini 3.8 Flash", Vendor: "google", Input: 0.825, Output: 4.125, ContextK: 1048, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-02"},
	{OpenRouter: "google/gemini-3.5-flash-lite", Native: "gemini-3.5-flash-lite", Name: "Gemini 3.5 Flash Lite", Vendor: "google", Input: 0.30, Output: 2.50, ContextK: 1048, Vision: true, Reasoning: true, Recommended: true, Added: "2026-07-21"},
	{OpenRouter: "google/gemini-4-neon", Native: "gemini-4-neon", Name: "Gemini 4 Neon", Vendor: "google", Input: 3, Output: 15, ContextK: 1048, Vision: true, Reasoning: true, Added: "2026-11-18"},
	{OpenRouter: "google/gemini-4-hydrogen", Native: "gemini-4-hydrogen", Name: "Gemini 4 Hydrogen", Vendor: "google", Input: 1.5, Output: 7.5, ContextK: 1048, Vision: true, Reasoning: true, Added: "2026-11-12"},
	{OpenRouter: "google/gemini-4-carbon", Native: "gemini-4-carbon", Name: "Gemini 4 Carbon", Vendor: "google", Input: 4, Output: 20, ContextK: 1048, Vision: true, Reasoning: true, Added: "2026-11-10"},
	{OpenRouter: "google/gemini-4-argon", Native: "gemini-4-argon", Name: "Gemini 4 Argon", Vendor: "google", Input: 4, Output: 20, ContextK: 1048, Vision: true, Reasoning: true, Added: "2026-10-13"},

	// xAI
	{OpenRouter: "x-ai/grok-4.7", Native: "grok-4.7", Name: "Grok 4.7", Vendor: "xai", Input: 2, Output: 6, ContextK: 500, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-21"},
	{OpenRouter: "x-ai/grok-4.6", Native: "grok-4.6", Name: "Grok 4.6", Vendor: "xai", Input: 2, Output: 6, ContextK: 500, Vision: true, Reasoning: true, Added: "2026-08-12"},

	// Moonshot
	{OpenRouter: "moonshotai/kimi-k3", Name: "Kimi K3", Vendor: "moonshot", Input: 3, Output: 15, ContextK: 1048, Vision: true, Reasoning: true, Recommended: true, Added: "2026-07-16"},

	// Z.ai
	{OpenRouter: "z-ai/glm-5.3-prime", Name: "GLM 5.3 Prime", Vendor: "zai", Input: 2.80, Output: 8.80, ContextK: 1000, Reasoning: true, Recommended: true, Added: "2026-09-23"},
	{OpenRouter: "z-ai/glm-5.3", Name: "GLM 5.3", Vendor: "zai", Input: 1.40, Output: 4.40, ContextK: 1048, Reasoning: true, Recommended: true, Added: "2026-08-18"},
	{OpenRouter: "z-ai/glm-5.3-flash", Name: "GLM 5.3 Flash", Vendor: "zai", Input: 0.15, Output: 0.50, ContextK: 1048, Vision: true, Reasoning: true, Recommended: true, Added: "2026-08-26"},

	// Qwen
	{OpenRouter: "qwen/qwen3.8-max-0902", Name: "Qwen 3.8 Max", Vendor: "qwen", Input: 2, Output: 6, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-09-03"},
	{OpenRouter: "qwen/qwen3.8-flash", Name: "Qwen 3.8 Flash", Vendor: "qwen", Input: 0.15, Output: 0.47, ContextK: 1000, Vision: true, Reasoning: true, Recommended: true, Added: "2026-08-26"},

	// DeepSeek
	{OpenRouter: "deepseek/deepseek-v4-pro-0813", Name: "DeepSeek V4 Pro", Vendor: "deepseek", Input: 0.66, Output: 1.98, ContextK: 1048, Reasoning: true, Recommended: true, Added: "2026-08-12"},
	{OpenRouter: "deepseek/deepseek-v4-flash-0731", Name: "DeepSeek V4 Flash", Vendor: "deepseek", Input: 0.01, Output: 1.28, ContextK: 1048, Reasoning: true, Added: "2026-07-31"},

	// MiniMax
	{OpenRouter: "minimax/minimax-m3", Name: "MiniMax M3", Vendor: "minimax", Input: 0.30, Output: 1.20, ContextK: 1048, Vision: true, Reasoning: true, Recommended: true, Added: "2026-05-31"},

	// Mistral
	{OpenRouter: "mistralai/mistral-medium-3-5", Name: "Mistral Medium 3.5", Vendor: "mistral", Input: 1.50, Output: 7.50, ContextK: 262, Vision: true, Reasoning: true, Recommended: true, Added: "2026-04-30"},
}

var vendorOrder = []string{"openai", "anthropic", "google", "xai", "moonshot", "zai", "qwen", "deepseek", "minimax", "mistral", "other"}

func vendorRank(vendor string) int {
	for i, v := range vendorOrder {
		if v == vendor {
			return i
		}
	}
	return len(vendorOrder)
}

// catalogEntry finds a model by the ID a connection to provider uses.
func catalogEntry(provider, id string) (catalogModel, bool) {
	for _, m := range modelCatalog {
		if (provider == "openrouter" && m.OpenRouter == id) || (provider != "openrouter" && m.Native == id) {
			return m, true
		}
	}
	return catalogModel{}, false
}

// costTag is $ under $1 per million tokens (three input to one output), $$
// under $5, $$$ under $15 and $$$+ above.
func costTag(input, output float64) string {
	switch blended := (3*input + output) / 4; {
	case blended < 1:
		return "$"
	case blended < 5:
		return "$$"
	case blended < 15:
		return "$$$"
	}
	return "$$$+"
}

func recentlyAdded(added string, now time.Time) bool {
	at, err := time.Parse("2006-01-02", added)
	return err == nil && now.Sub(at) < 14*24*time.Hour
}

var efforts = map[string]bool{"low": true, "medium": true, "high": true, "xhigh": true, "max": true}

// supportsMaxEffort follows the effort levels Hermes declares per model
// (agent/reasoning_effort.py). Hermes lowers a level the model lacks.
func supportsMaxEffort(id string) bool {
	bare := strings.ToLower(id[strings.LastIndexByte(id, '/')+1:])
	if strings.HasPrefix(bare, "claude-") {
		// Claude 4.5 and earlier use a thinking budget without effort levels.
		norm := strings.ReplaceAll(bare, ".", "-")
		for _, old := range []string{"claude-3", "-4-0", "-4-1", "-4-2025", "-4-5"} {
			if strings.Contains(norm, old) {
				return false
			}
		}
		return true
	}
	for _, prefix := range []string{"gpt-5.6", "gpt-6-", "gpt-6.1-sol", "gpt-6.2-", "gpt-6.3-", "kimi-k3", "glm-5.3", "deepseek-v4"} {
		if strings.HasPrefix(bare, prefix) {
			return true
		}
	}
	return false
}
