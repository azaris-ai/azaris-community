package main

// GET /api/events: one stream with every agent's changes, so a page can show
// what happens in chats and agents that are not open. A client reads the
// current state first and again after every reconnect; nothing is replayed.

import (
	"encoding/json"
	"maps"
	"net/http"
	"sync"
	"time"
)

const eventKeepalive = 20 * time.Second

type eventHub struct {
	mu   sync.Mutex
	subs map[chan []byte]struct{}
}

func newEventHub() *eventHub { return &eventHub{subs: map[chan []byte]struct{}{}} }

// publish never waits. A client that falls far behind is disconnected, and
// reads the current state again when it reconnects.
func (h *eventHub) publish(v any) {
	raw, err := json.Marshal(v)
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for sub := range h.subs {
		select {
		case sub <- raw:
		default:
			delete(h.subs, sub)
			close(sub)
		}
	}
}

func (h *eventHub) subscribe() (<-chan []byte, func()) {
	sub := make(chan []byte, 256)
	h.mu.Lock()
	h.subs[sub] = struct{}{}
	h.mu.Unlock()
	return sub, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if _, open := h.subs[sub]; open {
			delete(h.subs, sub)
			close(sub)
		}
	}
}

// publish sends one of this agent's events.
func (s *server) publish(fields map[string]any) {
	if s.events == nil {
		return
	}
	event := maps.Clone(fields)
	event["agent"] = s.id
	switch event["type"] {
	case "update":
		event["unread"] = s.unreadUpdates()
	case "review":
		event["waiting"] = s.waitingReviews()
	}
	s.events.publish(event)
}

func init() {
	handle("/api/events", route{shared: true, serve: (*server).handleEvents})
}

func (s *server) handleEvents(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	sub, cancel := s.events.subscribe()
	defer cancel()
	out, ok := openStream(w)
	if !ok || !out.send(map[string]string{"type": "ready"}) {
		return
	}
	beat := time.NewTicker(eventKeepalive)
	defer beat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case raw, open := <-sub:
			if !open || !out.write("data: "+string(raw)+"\n\n") {
				return
			}
		case <-beat.C:
			if !out.write(": keepalive\n\n") {
				return
			}
		}
	}
}

// eventStream writes server-sent events.
type eventStream struct {
	w  http.ResponseWriter
	rc *http.ResponseController
}

func openStream(w http.ResponseWriter) (eventStream, bool) {
	out := eventStream{w, http.NewResponseController(w)}
	// The server's read timeout covers a whole request. A stream outlives it.
	_ = out.rc.SetReadDeadline(time.Time{})
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	return out, out.rc.Flush() == nil
}

func (s eventStream) write(text string) bool {
	if _, err := s.w.Write([]byte(text)); err != nil {
		return false
	}
	return s.rc.Flush() == nil
}

func (s eventStream) send(v any) bool {
	raw, err := json.Marshal(v)
	return err == nil && s.write("data: "+string(raw)+"\n\n")
}
