package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// hermesBackend talks to a Hermes API server at one fixed base URL taken from
// the environment. It uses the Runs API, and chat completions when a gateway
// has no Runs API. The API key stays on this side; the browser never sees it.
// A failed run's own error text only leaves here through explainError.
type hermesBackend struct {
	base   *url.URL
	key    string
	model  string
	client *http.Client
}

func newHermesBackend(cfg config) *hermesBackend {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil // never route the API key through an environment proxy
	tr.ResponseHeaderTimeout = 60 * time.Second
	return &hermesBackend{
		base:  cfg.HermesBase,
		key:   cfg.HermesKey,
		model: cfg.HermesModel,
		client: &http.Client{
			Transport: tr,
			// Don't follow redirects: the request (and its key) goes only to the configured host.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

func (h *hermesBackend) Mode() string { return "live" }

func (h *hermesBackend) endpoint(p string) string { return h.base.JoinPath(p).String() }

func (h *hermesBackend) Connected(ctx context.Context) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.endpoint("/health"), nil)
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+h.key)
	resp, err := h.client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

const (
	msgUnreachable = "Your agent isn't answering right now."
	msgAuth        = "Your agent rejected this app's key."
	msgBusy        = "Your agent is busy right now. Try again in a moment."
	msgUpstream    = "Your agent couldn't answer that. Try again."
	msgUnreadable  = "Your agent sent a reply this app couldn't read."
	msgInterrupted = "Your agent stopped before it finished this reply (it may have restarted). Send your message again."
)

var (
	evUnreachable = appError("not_running", msgUnreachable)
	evAuth        = appError("not_running", msgAuth)
	evBusy        = appError("busy", msgBusy)
)

type chatChunk struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
		FinishReason *string `json:"finish_reason"`
	} `json:"choices"`
	Error json.RawMessage `json:"error"`
}

func (h *hermesBackend) Reply(ctx context.Context, sessionID, message string, emit func(string) error) event {
	if stream, ok := ctx.Value(activityKey{}).(*activityStream); ok {
		if result, supported := h.run(ctx, sessionID, message, emit, stream); supported {
			return result
		}
		if stream.resume != "" {
			return evInterrupted
		}
	}
	messages := []map[string]any{{"role": "user", "content": inputParts(ctx, message)}}
	if stream, ok := ctx.Value(activityKey{}).(*activityStream); ok && stream.instructions != "" {
		messages = append([]map[string]any{{"role": "system", "content": stream.instructions}}, messages...)
	}
	body, _ := json.Marshal(h.apply(ctx, map[string]any{"stream": true, "messages": messages}))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.endpoint("/v1/chat/completions"), bytes.NewReader(body))
	if err != nil {
		return evUnreachable
	}
	req.Header.Set("Authorization", "Bearer "+h.key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("X-Hermes-Session-Id", sessionID)

	resp, err := h.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return evInterrupted
		}
		log.Printf("hermes: request failed: %T", err) // type only; error text can carry the URL
		return evUnreachable
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		log.Printf("hermes: chat completions returned HTTP %d", resp.StatusCode)
		switch resp.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			return evAuth
		case http.StatusTooManyRequests, http.StatusServiceUnavailable:
			return evBusy
		default:
			return evError(msgUpstream)
		}
	}
	if mt, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type")); mt != "text/event-stream" {
		log.Printf("hermes: unexpected content type %q", mt)
		return evError(msgUnreadable)
	}

	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
	eventName := ""
	finished := false
	for sc.Scan() {
		line := sc.Text()
		switch {
		case line == "":
			eventName = "" // end of one SSE event
			continue
		case strings.HasPrefix(line, "event:"):
			eventName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			continue
		case !strings.HasPrefix(line, "data:"):
			continue // comments (":"), id:, retry:
		}
		if eventName != "" && eventName != "message" {
			continue // side events; the Runs API reports steps in full
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			return evDone
		}
		var c chatChunk
		if err := json.Unmarshal([]byte(data), &c); err != nil {
			log.Printf("hermes: malformed stream chunk")
			return evError(msgUnreadable)
		}
		if len(c.Error) > 0 && string(c.Error) != "null" {
			log.Printf("hermes: error reported mid-stream")
			return h.failure(c.Error)
		}
		for _, ch := range c.Choices {
			if ch.Delta.Content != "" {
				if emit(ch.Delta.Content) != nil {
					return evInterrupted // browser went away
				}
			}
			if ch.FinishReason != nil && *ch.FinishReason != "" {
				finished = true
			}
		}
	}
	if ctx.Err() != nil || sc.Err() != nil {
		return evInterrupted
	}
	if finished {
		return evDone // finish_reason seen; tolerate a missing [DONE]
	}
	return evInterrupted // stream ended early
}
