package main

// Every session the agent has had: chats, channels, routines, the terminal
// and the helpers it started itself. Activity lists them and Usage adds them
// up. The agent keeps the counts, Azaris knows the names and channels.

import (
	"cmp"
	"context"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	sessionPage  = 200
	sessionPages = 10
	// draftSession starts the name of the hidden sessions routines are drafted in.
	draftSession = "routine-draft-"
)

type agentSession struct {
	ID       string   `json:"id"`
	Source   string   `json:"source"` // web, a channel, routine, agent, draft, cli or subagent
	Title    string   `json:"title"`
	Model    string   `json:"model,omitempty"`
	Started  int64    `json:"startedAt,omitempty"`
	Active   int64    `json:"activeAt"`
	Messages int      `json:"messages,omitempty"`
	Input    int64    `json:"input"`
	Output   int64    `json:"output"`
	Cost     *float64 `json:"cost"` // US dollars; null when the agent doesn't know
	Parent   string   `json:"parent,omitempty"`
	Routine  string   `json:"routine,omitempty"` // the routine's name
}

type hermesSessionRow struct {
	ID        string   `json:"id"`
	Source    string   `json:"source"`
	Model     string   `json:"model"`
	Title     string   `json:"title"`
	Preview   string   `json:"preview"`
	Started   float64  `json:"started_at"`
	Active    float64  `json:"last_active"`
	Messages  int      `json:"message_count"`
	Input     int64    `json:"input_tokens"`
	Output    int64    `json:"output_tokens"`
	Estimated *float64 `json:"estimated_cost_usd"`
	Actual    *float64 `json:"actual_cost_usd"`
	Parent    string   `json:"parent_session_id"`
}

type transcriptMessage struct {
	ID   string `json:"id"`
	Role string `json:"role"` // user | assistant | tool | note
	Tool string `json:"tool,omitempty"`
	At   int64  `json:"at,omitempty"`
	Text string `json:"text"`
}

var sessionID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,255}$`)

func init() {
	// It waits for the agent, so it must not keep the agent from being deleted.
	handle("/api/sessions", route{stream: true, serve: (*server).handleSessions})
}

// hermes is the agent's own API, or nil when it isn't running.
func (s *server) hermes() *hermesBackend {
	switch b := s.backend.(type) {
	case *hermesBackend:
		return b
	case *managedRuntime:
		if h, proc := b.current(); proc != nil {
			return h
		}
	}
	return nil
}

func (s *server) handleSessions(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	if id := r.URL.Query().Get("id"); id != "" {
		if !sessionID.MatchString(id) {
			writeError(w, 400, "This session doesn't exist.")
			return
		}
		messages, ok := s.transcript(r.Context(), id)
		if !ok {
			writeError(w, 404, "This session isn't here anymore, or your agent isn't running.")
			return
		}
		writeJSON(w, 200, map[string]any{"messages": messages})
		return
	}
	sessions, counted := s.allSessions(r.Context())
	provider, plan := s.modelSource()
	writeJSON(w, 200, map[string]any{"sessions": sessions, "counted": counted, "provider": provider, "plan": plan})
}

// modelSource is where the agent's model comes from. On a plan or on this
// computer nothing is paid per token, so a price would be made up.
func (s *server) modelSource() (provider string, plan bool) {
	m, ok := s.backend.(*managedRuntime)
	if !ok {
		return "", false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.settings != nil {
		provider = m.settings.Provider
	}
	return provider, m.memory != nil || slices.ContainsFunc(append(slices.Clone(planProviders), nativeProviders...),
		func(p managedProvider) bool { return p.ID == provider })
}

// allSessions lists them, the last used first. counted reports whether the
// agent answered with its counts.
func (s *server) allSessions(ctx context.Context) (out []agentSession, counted bool) {
	routines := s.routineChats()
	s.chats.mu.Lock()
	known := map[string]agentSession{}
	for _, rec := range s.chats.store.list() {
		if rec.Deleted {
			continue
		}
		row := agentSession{ID: rec.ID, Source: rec.Source, Title: rec.Title, Model: rec.Model, Active: rec.UpdatedAt}
		if name := routines[rec.ID]; name != "" || rec.Source == "routine" {
			row.Source, row.Routine = "routine", cmp.Or(name, rec.Title)
		}
		known[rec.ID] = row
	}
	s.chats.mu.Unlock()

	rows, counted := s.hermes().listSessions(ctx)
	out = []agentSession{}
	for _, h := range rows {
		row, ours := known[h.ID]
		delete(known, h.ID)
		if !ours {
			row = agentSession{ID: h.ID, Source: h.Source, Title: strings.Join(strings.Fields(cmp.Or(h.Title, h.Preview)), " ")}
			switch {
			case strings.HasPrefix(h.ID, draftSession):
				row.Source, row.Title = "draft", "Routine draft"
			case strings.HasPrefix(h.ID, tidySession):
				row.Source, row.Title = "draft", "Dictation"
			case strings.HasPrefix(h.ID, learnSession):
				row.Source, row.Title = "draft", "Learning from your chats"
			case h.Source == "api_server" || h.Source == "":
				row.Source = chatSourceWeb
			case h.Source == "oneshot" || h.Source == "tui":
				row.Source = "cli" // a chat on the Terminal page
			}
		}
		if h.Parent != "" && !ours {
			row.Source = "subagent"
		}
		row.Model = cmp.Or(h.Model, row.Model)
		row.Started, row.Messages, row.Input, row.Output, row.Parent = int64(h.Started*1000), h.Messages, h.Input, h.Output, h.Parent
		row.Active = max(row.Active, int64(h.Active*1000), row.Started)
		row.Cost = cmp.Or(h.Actual, h.Estimated)
		out = append(out, row)
	}
	for _, row := range known {
		out = append(out, row)
	}
	slices.SortFunc(out, func(a, b agentSession) int {
		return cmp.Or(cmp.Compare(b.Active, a.Active), strings.Compare(a.ID, b.ID))
	})
	return out, counted
}

// routineChats names the routine of each run that is still listed.
func (s *server) routineChats() map[string]string {
	names := map[string]string{}
	if s.workspace.routines != nil {
		for _, t := range s.workspace.routines.tasksNow() {
			for _, run := range t.Runs {
				names[run.ChatID] = t.Name
			}
		}
	}
	return names
}

func (h *hermesBackend) listSessions(ctx context.Context) (rows []hermesSessionRow, ok bool) {
	if h == nil {
		return nil, false
	}
	seen := map[string]bool{}
	for page := range sessionPages {
		var reply struct {
			Data []hermesSessionRow `json:"data"`
			More bool               `json:"has_more"`
		}
		if !h.session(ctx, http.MethodGet, fmt.Sprintf("?include_children=true&limit=%d&offset=%d", sessionPage, page*sessionPage), &reply) {
			return rows, page > 0
		}
		for _, row := range reply.Data {
			if !seen[row.ID] {
				seen[row.ID] = true
				rows = append(rows, row)
			}
		}
		if !reply.More {
			break
		}
	}
	return rows, true
}

// hermesSession is the agent's own count of one chat.
func (s *server) hermesSession(chat string) (hermesSessionRow, bool) {
	h := s.hermes()
	if h == nil || chat == "" {
		return hermesSessionRow{}, false
	}
	var reply struct {
		hermesSessionRow
		Session *hermesSessionRow `json:"session"`
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if !h.session(ctx, http.MethodGet, "/"+chat, &reply) {
		return hermesSessionRow{}, false
	}
	if reply.Session != nil {
		return *reply.Session, true
	}
	return reply.hermesSessionRow, reply.ID != ""
}

// transcript is a chat as it is kept here, or else as the agent keeps it.
func (s *server) transcript(ctx context.Context, id string) ([]transcriptMessage, bool) {
	s.chats.mu.Lock()
	kept, _, err := s.chats.store.page(id, "", 500)
	s.chats.mu.Unlock()
	out := []transcriptMessage{}
	if err == nil {
		for _, m := range kept {
			for _, step := range m.Steps {
				if step.Kind == "tool" {
					out = append(out, transcriptMessage{ID: m.ID + "." + step.ID, Role: "tool", Tool: step.Tool, At: step.At, Text: cmp.Or(step.Detail, step.Label)})
				}
			}
			text := m.Text
			if m.Error != nil {
				text = strings.TrimSpace(text + "\n\n" + m.Error.Message)
			}
			out = append(out, transcriptMessage{ID: m.ID, Role: m.Role, At: m.At, Text: text})
		}
		return out, true
	}
	h := s.hermes()
	if h == nil {
		return nil, false
	}
	var reply struct {
		Data []struct {
			ID   any     `json:"id"`
			Role string  `json:"role"`
			Text any     `json:"content"`
			Tool string  `json:"tool_name"`
			At   float64 `json:"timestamp"`
		} `json:"data"`
	}
	if !h.session(ctx, http.MethodGet, "/"+id+"/messages?order=latest&limit=500&tool_preview_chars=4000", &reply) {
		return nil, false
	}
	for _, m := range reply.Data {
		out = append(out, transcriptMessage{ID: fmt.Sprint(m.ID), Role: m.Role, Tool: m.Tool, At: int64(m.At * 1000), Text: messageText(m.Text)})
	}
	return out, true
}

// messageText is a message's text, whether it came as text or in parts.
func messageText(content any) string {
	switch v := content.(type) {
	case string:
		return v
	case []any:
		var parts []string
		for _, item := range v {
			if part, ok := item.(map[string]any); ok {
				if text, ok := part["text"].(string); ok {
					parts = append(parts, text)
				}
			}
		}
		return strings.Join(parts, "\n\n")
	}
	return ""
}
