package hostruntime

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// Agent is a client for one agent's API (Hermes' api_server) over the Unix
// socket Lima forwards it to. No TCP anywhere on the Mac side.
type Agent struct {
	Socket string
	APIKey string
	client *http.Client
}

func (a *Agent) http() *http.Client {
	if a.client == nil {
		sock := a.Socket
		a.client = &http.Client{Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sock)
			},
			ResponseHeaderTimeout: 60 * time.Second,
		}}
	}
	return a.client
}

func (a *Agent) do(ctx context.Context, method, path string, body any) (*http.Response, error) {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://agent"+path, r)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if a.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+a.APIKey)
	}
	return a.http().Do(req)
}

// APIError is a non-2xx answer from the agent.
type APIError struct {
	Status int
	Detail string
}

func (e *APIError) Error() string { return fmt.Sprintf("agent answered %d: %s", e.Status, e.Detail) }

func check(resp *http.Response) error {
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return nil
	}
	detail, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
	return &APIError{Status: resp.StatusCode, Detail: strings.TrimSpace(string(detail))}
}

// Healthy reports whether the agent's API answers /health with 2xx.
func (a *Agent) Healthy(ctx context.Context) error {
	resp, err := a.do(ctx, http.MethodGet, "/health", nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return check(resp)
}

// StartRun starts a run (POST /v1/runs) and returns its id.
func (a *Agent) StartRun(ctx context.Context, input, sessionID string) (string, error) {
	payload := map[string]any{"input": input}
	if sessionID != "" {
		payload["session_id"] = sessionID
	}
	resp, err := a.do(ctx, http.MethodPost, "/v1/runs", payload)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if err := check(resp); err != nil {
		return "", err
	}
	var out struct {
		RunID string `json:"run_id"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return "", err
	}
	if out.RunID == "" {
		return "", fmt.Errorf("agent started a run without an id")
	}
	return out.RunID, nil
}

// RunEvent is one server-sent event from a run's stream, passed through.
type RunEvent struct {
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}

// terminalEvents end a run's stream.
var terminalEvents = map[string]bool{"run.completed": true, "run.failed": true, "run.cancelled": true, "run.interrupted": true}

// Events streams a run's events to emit until a terminal event, the stream
// ending, or ctx. Data that isn't JSON is passed as a JSON string.
func (a *Agent) Events(ctx context.Context, runID string, emit func(RunEvent) error) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://agent/v1/runs/"+runID+"/events", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "text/event-stream")
	if a.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+a.APIKey)
	}
	resp, err := a.http().Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if err := check(resp); err != nil {
		return err
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	var event string
	var data []string
	flush := func() (bool, error) {
		if len(data) == 0 && event == "" {
			return false, nil
		}
		raw := strings.Join(data, "\n")
		name := event
		var probe struct {
			Event string `json:"event"`
		}
		payload := json.RawMessage(raw)
		if !json.Valid(payload) {
			payload, _ = json.Marshal(raw)
		} else if name == "" && json.Unmarshal(payload, &probe) == nil {
			name = probe.Event
		}
		event, data = "", nil
		if name == "" {
			return false, nil
		}
		if err := emit(RunEvent{Event: name, Data: payload}); err != nil {
			return true, err
		}
		return terminalEvents[name], nil
	}
	for sc.Scan() {
		line := sc.Text()
		switch {
		case line == "":
			if done, err := flush(); err != nil || done {
				return err
			}
		case strings.HasPrefix(line, ":"):
		case strings.HasPrefix(line, "event:"):
			event = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		case strings.HasPrefix(line, "data:"):
			data = append(data, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
	if _, err := flush(); err != nil {
		return err
	}
	return sc.Err()
}

// Approve answers a run's pending approval ("once", "session", "always", "deny").
func (a *Agent) Approve(ctx context.Context, runID, choice string) error {
	resp, err := a.do(ctx, http.MethodPost, "/v1/runs/"+runID+"/approval", map[string]string{"choice": choice})
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return check(resp)
}

// Stop interrupts a run.
func (a *Agent) Stop(ctx context.Context, runID string) error {
	resp, err := a.do(ctx, http.MethodPost, "/v1/runs/"+runID+"/stop", map[string]string{})
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return check(resp)
}
