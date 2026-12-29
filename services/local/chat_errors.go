package main

// Why a reply failed, in plain words with one thing to do about it. Matching
// is on the provider's own error text, so the patterns are generous. Order
// matters: a spent allowance is an HTTP 429 too, so it comes before the
// general rate limit. Unrecognized errors keep their words, without links or
// keys. Never guess a diagnosis.

import (
	"regexp"
	"strings"
)

const (
	aiSettings      = "/app/settings/agent#ai-model"
	storageSettings = "/app/settings/agent#storage"
	actionSettings  = "/app/settings/agent"
)

type knownError struct {
	pattern *regexp.Regexp
	chatError
}

func explain(pattern, code, message, fix, label, href string) knownError {
	return knownError{regexp.MustCompile("(?i)" + pattern), chatError{Code: code, Message: message, Fix: fix, Action: &chatAction{label, href}}}
}

var knownErrors = []knownError{
	explain(`storage is full|no space left on device|ENOSPC`, "storage_full",
		"Your agent's storage is full.",
		"It has no space left, so it can't start replies or save its work. Free up space, then send your message again.",
		"Free up space", storageSettings),
	explain(`requires more credits|can only afford|fewer max_tokens`, "credits_short",
		"Your AI account is almost out of credits.",
		"There isn't enough credit left on the key this agent runs on to answer. Add credit with your provider, then send your message again.",
		"Open provider settings", aiSettings),
	explain(`your agent is stopped`, "agent_stopped",
		"Your agent is stopped.",
		"Start it again in Settings, then send your message again.",
		"Start your agent", "/app/settings/agent#controls"),
	explain(`AI isn't set up|no (llm|model|inference) provider (is )?configured|connect a plan or an api key`, "provider_missing",
		"This agent's AI isn't set up.",
		"It has no model provider it can use right now. Connect a plan or an API key in Settings.",
		"Open provider settings", aiSettings),
	explain(`key limit exceeded`, "key_limit",
		"This agent's API key reached its spending limit.",
		"Raise the limit with your provider, or switch the provider in Settings.",
		"Open provider settings", aiSettings),
	explain(`guardrail restrictions|blocked by guardrail`, "model_blocked",
		"This agent's AI account refused the model it asked for.",
		"Your provider's own rules don't allow this model on the key. Choose another model in Settings.",
		"Choose a model", aiSettings),
	explain(`user not found\.?$`, "key_paused",
		"This agent's AI key is paused.",
		"The key this agent runs on is disabled or restricted right now. Check its status with the provider, or connect another one in Settings.",
		"Open provider settings", aiSettings),
	explain(`insufficient_quota|insufficient credits|exceeded your current quota|credit balance is too low|billing hard limit|purchase more credits|payment required|\b402\b`, "quota_exhausted",
		"Your AI account is out of credits.",
		"The AI account powering this agent has used up its allowance, so it can't answer right now. Add credits (or wait for your plan to reset), then send your message again.",
		"Check model provider", aiSettings),
	explain(`usage limit of your chatgpt plan|subscription_sharing_usage_limit`, "subscription_limit",
		"Your ChatGPT plan has hit its usage limit.",
		"OpenAI shows when it resets. It can also be a limit set there for Azaris alone. To keep going now, choose another AI model in Settings.",
		"Manage usage", chatgptUsage),
	explain(`chatgpt plan can't be used here|subscription_sharing_user_not_eligible`, "auth_invalid",
		"OpenAI doesn't let Azaris use this ChatGPT plan.",
		"Some plans and workspaces can't be used in other apps. Sign in with another ChatGPT account, or use an API key.",
		"Open provider settings", aiSettings),
	explain(`usage.?limit|hit your .{0,20}limit|limit (will )?reset|weekly limit|plan limit|usage cap|out of (usage|messages)`, "subscription_limit",
		"Your AI plan has hit its usage limit.",
		"The subscription powering this agent has used up its included allowance for now. It resets on your plan's schedule, often within a few hours, or you can switch the provider in Settings.",
		"Check usage", aiSettings),
	explain(`missing (?:access|refresh)_token|token refresh failed|sign-in has expired|token .*expired|expired .*token`, "auth_invalid",
		"Your AI provider sign-in has expired.",
		"Reconnect it in Settings, then send your message again.",
		"Reconnect provider", aiSettings),
	explain(`invalid_api_key|incorrect api key|invalid x-api-key|authentication_error|no auth credentials|invalid api key|unauthorized|\b401\b`, "auth_invalid",
		"Your AI account's key isn't working.",
		"The API key or sign-in powering this agent was rejected. It may have been revoked, rotated or expired. Reconnect it in Settings and your agent will pick right back up.",
		"Reconnect provider", aiSettings),
	explain(`model_not_found|does not exist or you do not have access|unknown model|invalid model|not a valid model|model .*(not found|deprecated|decommissioned)`, "model_unavailable",
		"The selected AI model isn't available.",
		"Your provider doesn't offer the model this agent is set to use. It may need a different plan, or the name changed. Pick a different model in Settings.",
		"Choose a model", aiSettings),
	explain(`rate.?limit|too many requests|overloaded|\b429\b|\b529\b`, "rate_limited",
		"Your AI provider is rate-limiting right now.",
		"Too many requests in a short window. This usually clears on its own. Give it a minute and try again.",
		"Check model provider", aiSettings),
	explain(`context.?length|maximum context|too many tokens|prompt is too long`, "too_long",
		"This chat is too long for the model.",
		"Start a new chat, or pick a model with a larger context window in Settings.",
		"Choose a model", aiSettings),
	explain(`\bHTTP 5\d\d\b|bad gateway|service unavailable|internal server error|connection error|timed? ?out`, "provider_outage",
		"Your AI provider isn't answering right now.",
		"This is usually a short problem on their side. Try again in a few minutes.",
		"Check model provider", aiSettings),
}

var (
	errorVisitLink    = regexp.MustCompile(`(?i)\s*(?:to increase(?: it)?,?\s*)?(?:visit|see|go to)\s+https?://\S+[^.]*\.?`)
	errorLink         = regexp.MustCompile(`https?://\S+`)
	errorKey          = regexp.MustCompile(`\b(?:sk|xai|gsk)[-_][A-Za-z0-9_-]{8,}|\bAIza[A-Za-z0-9_-]{8,}|(?i:bearer)\s+\S+`)
	errorPath         = regexp.MustCompile(`(?:/[\w.@-]+){2,}`)
	errorSpaces       = regexp.MustCompile(`\s{2,}`)
	errorDanglingStop = regexp.MustCompile(`\s*[:,;]?\s+\.`)
)

// explainError turns the raw text of a failed run into what the chat shows.
func explainError(raw string) *chatError {
	for _, k := range knownErrors {
		if k.pattern.MatchString(raw) {
			e := k.chatError
			e.raw = raw
			return &e
		}
	}
	for _, strip := range []*regexp.Regexp{errorVisitLink, errorLink, errorKey, errorPath} {
		raw = strip.ReplaceAllString(raw, "")
	}
	raw = errorDanglingStop.ReplaceAllString(errorSpaces.ReplaceAllString(raw, " "), ".")
	raw = strings.TrimRight(strings.TrimSpace(raw), " ,;:")
	if raw == "" || strings.HasPrefix(raw, "{") || strings.HasPrefix(raw, "<") {
		raw = msgUpstream
	}
	return &chatError{Code: "failed", Message: limitText(raw, 500)}
}

// appError is one of this app's own messages.
func appError(code, message string) event {
	e := &chatError{Code: code, Message: message}
	switch code {
	case "provider_missing", "agent_stopped":
		e = explainError(message)
	case "not_running":
		e.Fix = "Try again in a moment. If it keeps happening, restart it in Settings."
		e.Action = &chatAction{"Open settings", actionSettings}
	}
	return event{Type: "error", Message: e.Message, Err: e}
}

// ownGateway corrects the advice for an agent that Azaris doesn't run: there
// is nothing to restart in Settings.
func (s *server) ownGateway(end event) event {
	if _, outside := s.backend.(*hermesBackend); !outside || end.Err == nil || end.Err.Code != "not_running" {
		return end
	}
	e := *end.Err
	e.Fix, e.Action = "Check that your Hermes gateway is running, then send your message again.", nil
	if e.Message == msgAuth {
		e.Fix = "Start Azaris again with HERMES_API_KEY set to your gateway's API_SERVER_KEY."
	}
	end.Err = &e
	return end
}
