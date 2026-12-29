package main

// A client for the apps' own MCP servers, over streamable HTTP.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	mcpAnswerLimit = 8 << 20
	mcpToolLimit   = 1000
	appCallTime    = 5 * time.Minute
	appCheckTime   = 45 * time.Second
)

// errRefused means the app no longer accepts the saved key or sign-in.
var errRefused = plainError("The app refused the saved sign-in or key.")

// refusal is that, in words for the card.
type refusal struct{ plainError }

func (r refusal) Unwrap() error { return r.plainError }

func refused(err error) bool {
	var r refusal
	return errors.Is(err, errRefused) || errors.As(err, &r)
}

// mcpLink is the open session with one account's server.
type mcpLink struct {
	mu       sync.Mutex
	session  string
	version  string
	started  bool
	endpoint string
	next     int
}

// reach is where an account's server is and how to sign in to it.
type reach struct {
	endpoint string
	headers  map[string]string
}

func (h *appsHub) client(timeout time.Duration) *http.Client {
	c := *h.net.httpClient
	c.Timeout = timeout
	if t, ok := c.Transport.(*http.Transport); ok {
		t = t.Clone()
		t.ResponseHeaderTimeout = timeout
		c.Transport = t
	}
	return &c
}

func (l *mcpLink) post(ctx context.Context, c *http.Client, at reach, method string, params, target any, notify bool) (int, error) {
	l.mu.Lock()
	l.next++
	id, session, version := l.next, l.session, l.version
	l.mu.Unlock()
	message := map[string]any{"jsonrpc": "2.0", "method": method, "params": params}
	if !notify {
		message["id"] = id
	}
	raw, err := json.Marshal(message)
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, at.endpoint, bytes.NewReader(raw))
	if err != nil {
		return 0, plainError("This server address doesn't work.")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("User-Agent", "azaris-community/1.0")
	for k, v := range at.headers {
		req.Header.Set(k, v)
	}
	if version != "" {
		req.Header.Set("MCP-Protocol-Version", version)
	}
	if session != "" {
		req.Header.Set("Mcp-Session-Id", session)
	}
	resp, err := c.Do(req)
	if err != nil {
		return 0, reachError(ctx, err)
	}
	defer resp.Body.Close()
	switch code := resp.StatusCode; {
	case code >= 300 && code < 400:
		return code, plainError("The server answered with a redirect, which isn't followed because the key would go with it. Use the address it leads to.")
	case code == 401:
		return code, errRefused
	case code == 403:
		return code, plainError("The app doesn't allow this with the saved key or sign-in.")
	case code == 429:
		return code, plainError("The app is getting too many requests. Try again in a minute.")
	case code >= 400:
		return code, plainError(fmt.Sprintf("The app's server answered with an error (HTTP %d). Try again shortly.", code))
	}
	if s := resp.Header.Get("Mcp-Session-Id"); s != "" && method == "initialize" && len(s) <= 1024 && !strings.ContainsFunc(s, func(r rune) bool { return r < 33 || r > 126 }) {
		l.mu.Lock()
		l.session = s
		l.mu.Unlock()
	}
	if notify {
		return resp.StatusCode, nil
	}
	return resp.StatusCode, readAnswer(ctx, resp, id, target)
}

func reachError(ctx context.Context, err error) error {
	switch {
	case errors.Is(err, errBlockedAddress):
		return plainError("This address is on a private network. Only servers on the internet can be connected.")
	case errors.Is(ctx.Err(), context.Canceled):
		return ctx.Err()
	case ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded):
		return plainError("The app took too long to answer. Try again.")
	}
	return plainError("Could not reach the app. Check the address and your internet connection.")
}

func readAnswer(ctx context.Context, resp *http.Response, id int, target any) error {
	odd := plainError("The app's server gave an answer that can't be read.")
	parse := func(data []byte) (mine bool, err error) {
		var m struct {
			ID     json.RawMessage `json:"id"`
			Result json.RawMessage `json:"result"`
			Error  *mcpError       `json:"error"`
		}
		if json.Unmarshal(data, &m) != nil || string(m.ID) != fmt.Sprint(id) {
			return false, nil
		}
		if m.Error != nil {
			return true, plainError("The app said: " + limitText(m.Error.Message, 500))
		}
		if json.Unmarshal(m.Result, target) != nil {
			return true, odd
		}
		return true, nil
	}
	kind, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	body := &io.LimitedReader{R: resp.Body, N: mcpAnswerLimit}
	if kind != "text/event-stream" {
		data, err := io.ReadAll(body)
		if err != nil {
			return reachError(ctx, err)
		}
		if mine, err := parse(data); mine {
			return err
		}
		return odd
	}
	// The answer may follow other messages, and the stream may stay open.
	reader, frame := bufio.NewReaderSize(body, 64<<10), []byte(nil)
	for {
		line, err := reader.ReadBytes('\n')
		text := bytes.TrimRight(line, "\r\n")
		if data, ok := bytes.CutPrefix(text, []byte("data:")); ok {
			frame = append(append(frame, bytes.TrimPrefix(data, []byte(" "))...), '\n')
		}
		if (len(text) == 0 || err != nil) && len(frame) > 0 {
			if mine, err := parse(frame); mine {
				return err
			}
			frame = nil
		}
		if err != nil {
			if err != io.EOF {
				return reachError(ctx, err)
			}
			return odd
		}
	}
}

// ask sends one request, opening a session first and again when the server
// has forgotten it.
func (l *mcpLink) ask(ctx context.Context, c *http.Client, at reach, method string, params, target any) error {
	for try := 0; ; try++ {
		if err := l.start(ctx, c, at); err != nil {
			return err
		}
		code, err := l.post(ctx, c, at, method, params, target, false)
		if code == http.StatusNotFound && try == 0 {
			l.mu.Lock()
			l.started, l.session = false, ""
			l.mu.Unlock()
			continue
		}
		return err
	}
}

func (l *mcpLink) start(ctx context.Context, c *http.Client, at reach) error {
	l.mu.Lock()
	ready := l.started && l.endpoint == at.endpoint
	if !ready {
		l.started, l.session, l.version, l.endpoint = false, "", "", at.endpoint
	}
	l.mu.Unlock()
	if ready {
		return nil
	}
	var hello struct {
		ProtocolVersion string `json:"protocolVersion"`
	}
	_, err := l.post(ctx, c, at, "initialize", map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{},
		"clientInfo": map[string]string{"name": "Azaris", "version": version}}, &hello, false)
	if err != nil {
		return err
	}
	if len(hello.ProtocolVersion) != 10 {
		return plainError("This doesn't look like an MCP server.")
	}
	l.mu.Lock()
	l.version, l.started = hello.ProtocolVersion, true
	l.mu.Unlock()
	_, err = l.post(ctx, c, at, "notifications/initialized", map[string]any{}, nil, true)
	return err
}

func (l *mcpLink) list(ctx context.Context, c *http.Client, at reach) ([]appTool, error) {
	list, cursor := []appTool{}, ""
	for range 50 {
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		var page struct {
			Tools      []appTool `json:"tools"`
			NextCursor string    `json:"nextCursor"`
		}
		if err := l.ask(ctx, c, at, "tools/list", params, &page); err != nil {
			return nil, err
		}
		for _, t := range page.Tools {
			if t.Name != "" && len(list) < mcpToolLimit {
				list = append(list, t)
			}
		}
		if cursor = page.NextCursor; cursor == "" {
			break
		}
	}
	return list, nil
}

// mcpResult is what a tool answers.
type mcpResult struct {
	Content    []json.RawMessage `json:"content"`
	Structured json.RawMessage   `json:"structuredContent,omitempty"`
	IsError    bool              `json:"isError,omitempty"`
	file       *mailFile         // for the agent's computer (apps_mail_files.go)
}

func (r mcpResult) text() string {
	var parts []string
	for _, raw := range r.Content {
		var c struct{ Type, Text string }
		if json.Unmarshal(raw, &c) == nil && c.Type == "text" {
			parts = append(parts, c.Text)
		}
	}
	if len(parts) == 0 && len(r.Structured) > 0 {
		return string(r.Structured)
	}
	return strings.Join(parts, "\n")
}

func textResult(text string) mcpResult {
	raw, _ := json.Marshal(map[string]string{"type": "text", "text": text})
	return mcpResult{Content: []json.RawMessage{raw}}
}
