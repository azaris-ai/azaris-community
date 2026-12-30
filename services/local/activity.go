package main

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// activityStream carries everything about a turn that is not reply text:
// steps, requests for the owner and what the agent should know about where
// it is talking. A backend finds it in its context.
type activityStream struct {
	background   bool // nobody is there to answer
	instructions string
	images       []string // data URLs
	key          string   // names this turn, so starting it twice runs it once
	resume       string   // follow this earlier run instead of starting one
	partial      string   // what that run already wrote
	reset        func()   // drop it: the run is replayed from its start

	started func(run string) error         // the agent accepted the turn
	tool    func(id, name, preview string) // a tool call began
	result  func(id string, failed bool)   // and ended
	thought func(text string)              // what it thought before its next step
	musing  func(delta string)             // the same thought while it is still thinking
	summing func(over bool)                // it sums up a chat that got long
	plan    func([]planItem)               // its task list, whole, after it changed
	helper  func(helperNews)               // work it handed to a copy of itself
	ask     func(p prompt)                 // it needs the owner
	settle  func(key string)               // it stopped waiting
}

type activityKey struct{}

// prompt is one approval or question the agent waits on.
type prompt struct {
	key      string // the agent's own ID for it
	approval bool
	secret   bool // the answer is private and never kept in the chat
	label    string
	detail   string
	plain    string // what it does, when that is known already
	open     bool   // plain isn't enough to decide on: show the detail with it
	choices  []string
	multi    bool
	later    bool // waits for the owner in the app when nobody can answer where the message came from
	respond  func(ctx context.Context, answer string) bool
}

type pendingReply struct {
	prompt
	busy bool
}

// The browser only receives an opaque, single-turn handle, never authority
// to supply run IDs, gateway paths, request IDs or execution generations.
type promptRegistry struct {
	mu      sync.Mutex
	entries map[string]*pendingReply
}

func (p *promptRegistry) add(id string, item prompt) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.entries == nil {
		p.entries = make(map[string]*pendingReply)
	}
	p.entries[id] = &pendingReply{prompt: item}
}

// remove forgets a request. It reports false while an answer is on its way.
func (p *promptRegistry) remove(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if item := p.entries[id]; item != nil && item.busy {
		return false
	}
	delete(p.entries, id)
	return true
}

func init() {
	handle("/api/respond", route{serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.prompts.ServeHTTP(w, r) }})
}

func (p *promptRegistry) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodPost) {
		return
	}
	var body struct {
		ID      string `json:"id"`
		Answer  any    `json:"answer"`  // text, or a list for a question that takes several
		Decline bool   `json:"decline"` // of a request for something private
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&body) != nil {
		writeError(w, 400, "Enter an answer.")
		return
	}
	answer, several := "", []string(nil)
	switch v := body.Answer.(type) {
	case string:
		answer = strings.TrimSpace(v)
	case []any:
		for _, item := range v {
			if text, ok := item.(string); ok && strings.TrimSpace(text) != "" {
				several = append(several, strings.TrimSpace(text))
			}
		}
		answer = strings.Join(several, ", ")
	}
	if body.Decline {
		answer = ""
	} else if answer == "" {
		writeError(w, 400, "Enter an answer.")
		return
	}
	if len(several) > 1 && !p.takesSeveral(body.ID) {
		writeError(w, 400, "Unsupported choice.")
		return
	}
	if status, problem := p.answer(r.Context(), body.ID, answer); status != 200 {
		writeError(w, status, problem)
		return
	}
	writeJSON(w, 200, map[string]bool{"answered": true})
}

func (p *promptRegistry) takesSeveral(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.entries[id] == nil || p.entries[id].multi
}

// waiting reports whether a request still needs an answer.
func (p *promptRegistry) waiting(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.entries[id] != nil
}

// answer passes an answer on to the agent. "" declines a request for
// something private.
func (p *promptRegistry) answer(ctx context.Context, id, answer string) (status int, problem string) {
	p.mu.Lock()
	item := p.entries[id]
	if item == nil || item.busy {
		p.mu.Unlock()
		return 409, "Request is no longer available."
	}
	if (answer == "" && !item.secret) || (item.approval && !slices.Contains(item.choices, answer)) {
		p.mu.Unlock()
		return 400, "Unsupported choice."
	}
	item.busy = true
	p.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	ok := item.respond(ctx, answer)
	p.mu.Lock()
	defer p.mu.Unlock()
	if !ok {
		item.busy = false
		return 409, "Could not deliver the answer."
	}
	delete(p.entries, id)
	return 200, ""
}
