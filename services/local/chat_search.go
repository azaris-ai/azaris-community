package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxSearchHits  = 60
	searchTimeout  = 5 * time.Second
	snippetRunes   = 240
	maxSearchQuery = 200
)

func init() {
	handle("/api/chats/search", route{serve: (*server).handleChatSearch})
}

// chatHit is one chat that matches: its title, or its newest message with
// the words in it.
type chatHit struct {
	Agent   string `json:"agent"`
	Chat    string `json:"chat"`
	Title   string `json:"title"`
	Message string `json:"message,omitempty"`
	Snippet string `json:"snippet"`
	At      int64  `json:"at"`

	Archived bool `json:"archived,omitempty"`
}

// handleChatSearch answers GET /api/chats/search?q=. With all=1 it goes
// through every agent, the asking one first.
func (s *server) handleChatSearch(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if n := utf8.RuneCountInString(query); n < 2 || n > maxSearchQuery {
		writeError(w, http.StatusBadRequest, "Search for 2 to 200 characters.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), searchTimeout)
	defer cancel()
	hits := s.chats.search(ctx, query, maxSearchHits)
	if r.URL.Query().Get("all") == "1" && s.agents != nil {
		s.agents.mu.Lock()
		list := s.agents.list()
		s.agents.mu.Unlock()
		for _, a := range list {
			if a.ID == s.id || len(hits) >= maxSearchHits {
				continue
			}
			if slot := s.agents.acquire(a.ID); slot != nil {
				hits = append(hits, slot.server.chats.search(ctx, query, maxSearchHits-len(hits))...)
				slot.use.RUnlock()
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"hits": hits})
}

// search reads the messages without holding the lock, so a long search
// never delays a reply.
func (c *chats) search(ctx context.Context, query string, limit int) []chatHit {
	c.mu.Lock()
	var list []chatSummary
	for _, rec := range c.store.list() {
		list = append(list, rec.chatSummary)
	}
	c.mu.Unlock()
	slices.SortStableFunc(list, func(a, b chatSummary) int { return int(min(max(b.UpdatedAt-a.UpdatedAt, -1), 1)) })
	query = strings.ToLower(query)
	hits := []chatHit{}
	for _, chat := range list {
		if len(hits) >= limit || ctx.Err() != nil {
			break
		}
		hit := chatHit{Agent: c.s.id, Chat: chat.ID, Title: chat.Title, At: chat.UpdatedAt, Archived: chat.Archived}
		found := strings.Contains(strings.ToLower(chat.Title), query)
		c.mu.Lock()
		r, size, done, err := c.store.open(chat.ID)
		c.mu.Unlock()
		if err != nil {
			log.Printf("chats: could not search a chat (%T)", err)
			continue
		}
		err = eachLine(contextReader{ctx, io.NewSectionReader(r, 0, size)}, func(_ int64, line []byte) {
			var m struct {
				ID   string `json:"id"`
				Role string `json:"role"`
				Text string `json:"text"`
				At   int64  `json:"at"`
			}
			if json.Unmarshal(line, &m) != nil || m.Role == "note" {
				return
			}
			if snippet, ok := snippetAround(m.Text, query); ok {
				hit.Message, hit.Snippet, hit.At, found = m.ID, snippet, m.At, true
			}
		})
		done()
		if err != nil && !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, context.Canceled) {
			log.Printf("chats: could not search a chat (%T)", err)
		}
		if found {
			hits = append(hits, hit)
		}
	}
	return hits
}

type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (c contextReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

// snippetAround is the text near the first match, on one line. query is in
// lower case.
func snippetAround(text, query string) (string, bool) {
	at := strings.Index(strings.ToLower(text), query)
	if at < 0 {
		return "", false
	}
	// Lower case can have another length in a few scripts. Count in runes.
	start := utf8.RuneCountInString(strings.ToLower(text)[:at])
	runes := []rune(text)
	from := max(0, min(start, len(runes))-snippetRunes/3)
	for from > 0 && from < start && !unicode.IsSpace(runes[from-1]) {
		from++
	}
	to := min(len(runes), from+snippetRunes)
	out := strings.Join(strings.Fields(string(runes[from:to])), " ")
	if from > 0 {
		out = "…" + out
	}
	if to < len(runes) {
		out += "…"
	}
	return out, true
}
