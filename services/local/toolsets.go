package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
)

func init() {
	handle("/api/toolsets", route{serve: (*server).handleToolsets})
}

var errNoToolsets = errors.New("no toolsets")

type toolset struct {
	Name        string   `json:"name"`
	Label       string   `json:"label"`
	Description string   `json:"description"`
	Enabled     bool     `json:"enabled"`
	Configured  *bool    `json:"configured,omitempty"`
	Tools       []string `json:"tools"`
}

// handleToolsets lists what the agent can use, for /tools in a chat.
func (s *server) handleToolsets(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	h, _ := s.backend.(*hermesBackend)
	if m, ok := s.backend.(*managedRuntime); ok && m.memory == nil {
		h, _ = m.current()
	}
	if h == nil {
		writeError(w, http.StatusConflict, "This agent has no list of tools right now.")
		return
	}
	list, err := h.toolsets(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, msgUnreachable)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"toolsets": list})
}

func (h *hermesBackend) toolsets(ctx context.Context) ([]toolset, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.endpoint("/v1/toolsets"), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+h.key)
	resp, err := h.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var body struct {
		Data []toolset `json:"data"`
	}
	if resp.StatusCode != http.StatusOK {
		return nil, errNoToolsets
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&body); err != nil {
		return nil, err
	}
	if body.Data == nil {
		body.Data = []toolset{}
	}
	return body.Data, nil
}
