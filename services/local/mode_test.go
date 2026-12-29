package main

import (
	"net/http"
	"strings"
	"testing"
)

func TestModeChanged(t *testing.T) {
	h := newHarness(t, config{}, replayBackend{})
	r := h.post(chatBody("hello", sid1), func(req *http.Request) {
		req.Header.Set("X-Azaris-Workspace", "managed")
	})
	defer r.Body.Close()
	if r.StatusCode != http.StatusConflict || !strings.Contains(decodeError(t, r), "mode") {
		t.Fatalf("expected a mode change conflict, got HTTP %d", r.StatusCode)
	}
}
