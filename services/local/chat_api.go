package main

// The chat endpoints. chat_store.go keeps the chats and chat_turns.go runs
// the replies; this file reads requests and answers them.

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	chatBodyLimit   = 4 << 20
	importBodyLimit = 32 << 20
	maxDraft        = 1 << 20
)

func init() {
	handle("/api/chats", route{serve: (*server).handleChats})
	handle("/api/chats/delete", route{serve: (*server).handleDeleteChat})
	handle("/api/chats/import", route{serve: (*server).handleImport})
	handle("/api/chat", route{serve: (*server).handleChat})
	handle("/api/chat/queue", route{serve: (*server).handleQueue})
	handle("/api/chat/stop", route{serve: (*server).handleStop})
	handle("/api/chat/stream", route{stream: true, serve: (*server).handleChatStream})
}

// readBody decodes one POST. It answers the request itself when it can't.
func readBody(w http.ResponseWriter, r *http.Request, limit int64, into any) bool {
	if !allowMethods(w, r, http.MethodPost) {
		return false
	}
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit)).Decode(into)
	if err == nil {
		return true
	}
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		writeError(w, http.StatusRequestEntityTooLarge, "This message is too long. Attach it as a file instead.")
	} else {
		writeError(w, http.StatusBadRequest, "The request could not be read. Reload the page.")
	}
	return false
}

func chatID(w http.ResponseWriter, id string) (string, bool) {
	if !sessionIDRE.MatchString(id) {
		writeError(w, http.StatusBadRequest, "Choose a chat.")
		return "", false
	}
	return strings.ToLower(id), true
}

func writeChatError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errNoChat):
		writeError(w, http.StatusNotFound, "This chat no longer exists.")
	case errors.Is(err, errNoResume):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, errChatsClosed):
		writeError(w, http.StatusServiceUnavailable, err.Error())
	default:
		log.Printf("chats: could not save or read a chat (%T)", err)
		writeError(w, http.StatusInternalServerError, "This chat could not be saved. Check that this computer has free disk space.")
	}
}

func (s *server) handleChats(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	if r.Method == http.MethodPost {
		s.changeChat(w, r)
		return
	}
	c := s.chats
	if !r.URL.Query().Has("id") {
		c.mu.Lock()
		list := []chatSummary{}
		for _, rec := range c.store.list() {
			list = append(list, c.summary(rec))
		}
		c.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"chats": list})
		return
	}
	id, ok := chatID(w, r.URL.Query().Get("id"))
	if !ok {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	msgs, more, err := c.store.page(id, strings.ToLower(r.URL.Query().Get("before")), chatPage)
	if err != nil {
		writeChatError(w, err)
		return
	}
	rec := c.store.chats[id]
	queue := rec.Queue
	if queue == nil {
		queue = []queuedMessage{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"chat": c.summary(rec), "messages": msgs, "queue": queue, "draft": rec.Draft, "more": more})
}

// chatChoice reads a chat's own model and effort. An empty value goes back
// to the agent's.
type chatChoice struct {
	Model         *string `json:"model"`
	ModelProvider *string `json:"modelProvider"`
	Effort        *string `json:"effort"`
}

func (c chatChoice) set() bool { return c.Model != nil || c.ModelProvider != nil || c.Effort != nil }

// over applies the change to what the chat had.
func (c chatChoice) over(old turnChoice) (turnChoice, bool) {
	for _, f := range []struct {
		from *string
		to   *string
	}{{c.Model, &old.Model}, {c.ModelProvider, &old.Provider}, {c.Effort, &old.Effort}} {
		if f.from != nil {
			*f.to = *f.from
		}
	}
	if old.Effort != "" && !efforts[old.Effort] || (old.Model == "") != (old.Provider == "") {
		return old, false
	}
	return old, old.Model == "" || validCredentialModel(old.Model)
}

func (rec *chatRecord) choice() turnChoice {
	return turnChoice{Provider: rec.ModelProvider, Model: rec.Model, Effort: rec.Effort}
}

func (rec *chatRecord) choose(c turnChoice) {
	rec.ModelProvider, rec.Model, rec.Effort = c.Provider, c.Model, c.Effort
}

func (s *server) changeChat(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID       string  `json:"id"`
		Title    *string `json:"title"`
		Pinned   *bool   `json:"pinned"`
		Archived *bool   `json:"archived"`
		Read     *bool   `json:"read"`
		Draft    *string `json:"draft"`
		chatChoice
	}
	if !readBody(w, r, chatBodyLimit, &req) {
		return
	}
	id, ok := chatID(w, req.ID)
	if !ok {
		return
	}
	title := ""
	if req.Title != nil {
		if title = strings.Join(strings.Fields(*req.Title), " "); title == "" || utf8.RuneCountInString(title) > 200 {
			writeError(w, http.StatusBadRequest, "Enter a title of up to 200 characters.")
			return
		}
	}
	if req.Draft != nil && len(*req.Draft) > maxDraft {
		writeError(w, http.StatusRequestEntityTooLarge, "This draft is too long to keep.")
		return
	}
	c := s.chats
	c.mu.Lock()
	defer c.mu.Unlock()
	rec := c.store.chats[id]
	if rec == nil {
		// A late change to a deleted chat must not bring it back.
		if c.store.wasDeleted(id) || req.Title == nil && req.Draft == nil && !req.set() && req.Pinned == nil && req.Archived == nil {
			writeChatError(w, errNoChat)
			return
		}
		rec = &chatRecord{chatSummary: chatSummary{ID: id, Source: chatSourceWeb, UpdatedAt: nowMs()}, index: []messageRef{}}
	}
	before, choice := *rec, rec.choice()
	if req.set() {
		if choice, ok = req.over(choice); !ok {
			writeError(w, http.StatusBadRequest, "Choose a model and an effort from the list.")
			return
		}
		rec.choose(choice)
	}
	if req.Title != nil {
		rec.Title, rec.Named = title, "user"
	}
	if req.Pinned != nil {
		rec.Pinned = *req.Pinned
	}
	if req.Archived != nil {
		rec.Archived = *req.Archived
	}
	if req.Read != nil {
		rec.Unread = !*req.Read
	}
	if req.Draft != nil {
		rec.Draft = *req.Draft
	}
	if c.closed {
		*rec = before
		writeChatError(w, errChatsClosed)
		return
	}
	if err := c.store.save(rec); err != nil {
		*rec = before
		writeChatError(w, err)
		return
	}
	c.store.chats[id] = rec
	c.changed(rec)
	writeJSON(w, http.StatusOK, map[string]any{"chat": c.summary(rec)})
}

func (s *server) handleDeleteChat(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if !readBody(w, r, 4<<10, &req) {
		return
	}
	id, ok := chatID(w, req.ID)
	if !ok {
		return
	}
	if err := s.chats.remove(id); err != nil && !errors.Is(err, errNoChat) {
		writeChatError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *server) handleChat(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID   string   `json:"sessionId"`
		TurnID      string   `json:"turnId"`
		Message     string   `json:"message"`
		Attachments []string `json:"attachments"`
		Steer       bool     `json:"steer"`
		Resume      bool     `json:"resume"`
		Suggestions *bool    `json:"suggestions"` // false: don't write any for this reply
		Goal        bool     `json:"goal"`        // the message is the chat's new goal
		GoalTurns   int      `json:"goalTurns"`   // how many turns it gets, 0 for the usual
		Voice       bool     `json:"voice"`       // it was said, and the reply is read aloud
		chatChoice
	}
	if !readBody(w, r, chatBodyLimit, &req) {
		return
	}
	id, ok := chatID(w, req.SessionID)
	if !ok {
		return
	}
	turn := strings.ToLower(req.TurnID)
	if req.Resume {
		turn = ""
	} else if !sessionIDRE.MatchString(turn) {
		writeError(w, http.StatusBadRequest, "This message has no ID. Reload the page.")
		return
	}
	text := strings.ReplaceAll(strings.TrimSpace(req.Message), "\x00", "")
	if text == "" && len(req.Attachments) == 0 && !req.Resume {
		writeError(w, http.StatusBadRequest, "Write a message first.")
		return
	}
	if s.workspace.managed && !s.workspace.configured() {
		writeJSON(w, http.StatusConflict, map[string]any{"error": msgNotSetUp, "code": "provider_missing"})
		return
	}
	goal := 0
	if req.Goal && !req.Resume {
		if s.plainAgent() || text == "" {
			writeError(w, http.StatusBadRequest, "This agent can't work on a goal by itself.")
			return
		}
		goal = goalTurns(req.GoalTurns)
	}
	// Files must not be tied to a chat that is gone.
	if s.chats.wasDeleted(id) {
		writeChatError(w, errNoChat)
		return
	}
	files, err := s.attach(id, req.Attachments)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	o := outgoing{chat: id, steer: req.Steer, resume: req.Resume, queuedMessage: queuedMessage{ID: turn, Text: text, Files: files, At: nowMs(),
		turnOptions: turnOptions{NoSuggestions: req.Suggestions != nil && !*req.Suggestions, Goal: goal, Voice: req.Voice}}}
	if req.set() {
		o.choice = &req.chatChoice
	}
	queued, err := s.chats.send(&o)
	if errors.Is(err, errBadChoice) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeChatError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"turnId": o.ID, "queued": queued})
}

func (s *server) handleQueue(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID string `json:"sessionId"`
		Remove    string `json:"remove"`
		Clear     bool   `json:"clear"`
		Now       string `json:"now"` // stop the running reply and send this one
	}
	if !readBody(w, r, 4<<10, &req) {
		return
	}
	id, ok := chatID(w, req.SessionID)
	if !ok {
		return
	}
	queue, err := s.chats.editQueue(id, strings.ToLower(req.Remove), strings.ToLower(req.Now), req.Clear)
	if err != nil {
		writeChatError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"queue": queue})
}

func (s *server) handleStop(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID string `json:"sessionId"`
		TurnID    string `json:"turnId"`
	}
	if !readBody(w, r, 4<<10, &req) {
		return
	}
	id, ok := chatID(w, req.SessionID)
	if !ok {
		return
	}
	// Stopping what already ended is not a mistake.
	writeJSON(w, http.StatusOK, map[string]bool{"stopped": s.chats.stop(id, strings.ToLower(req.TurnID))})
}

func (s *server) handleChatStream(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	id, ok := chatID(w, r.URL.Query().Get("sessionId"))
	if !ok {
		return
	}
	s.chats.mu.Lock()
	t, known := s.chats.running[id], s.chats.store.chats[id] != nil
	s.chats.mu.Unlock()
	if t == nil && !known {
		writeChatError(w, errNoChat)
		return
	}
	out, ok := openStream(w)
	if !ok {
		return
	}
	if t == nil {
		out.send(map[string]string{"type": "idle"})
		return
	}
	t.watch(r.Context(), out)
}

// --- what the handlers ask of the engine ---

func (c *chats) wasDeleted(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.store.wasDeleted(id)
}

// remove deletes a chat, its files and what the agent keeps of it.
func (c *chats) remove(id string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	rec := c.store.chats[id]
	if rec == nil {
		return errNoChat
	}
	if err := c.store.remove(rec); err != nil {
		return err
	}
	for _, q := range rec.Queue {
		c.tell(q.ID, turnResult{err: errStopped})
	}
	t := c.running[id]
	if t != nil {
		t.stop()
	}
	c.s.publish(map[string]any{"type": "chatDeleted", "id": id})
	c.workers.Add(1)
	go func() {
		defer c.workers.Done()
		if t != nil {
			<-t.done // it may still be writing
		}
		c.s.removeFiles(id)
		if b, ok := c.s.backend.(forgetter); ok {
			b.Forget(c.ctx, id)
		}
		c.s.agents.learned.chatGone(c.s.id, id)
	}()
	return nil
}

func (c *chats) editQueue(id, remove, now string, clear bool) ([]queuedMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	rec := c.store.chats[id]
	if rec == nil {
		return nil, errNoChat
	}
	old, dropped := rec.Queue, []queuedMessage(nil)
	var first *queuedMessage
	queue := []queuedMessage{}
	for _, q := range old {
		switch {
		case clear || q.ID == remove:
			dropped = append(dropped, q)
		case q.ID == now:
			first = &q
		default:
			queue = append(queue, q)
		}
	}
	if first != nil {
		queue = jumpQueue(queue, *first)
	} else if len(dropped) == 0 {
		return queue, nil
	}
	rec.Queue = queue
	if err := c.store.save(rec); err != nil {
		rec.Queue = old
		return nil, err
	}
	for _, q := range dropped {
		c.tell(q.ID, turnResult{err: errStopped})
	}
	if t := c.running[id]; t != nil && first != nil {
		t.stop()
	}
	c.changed(rec)
	return queue, nil
}

// stop ends the running reply. With a turn ID it only stops that one, and
// takes it off the queue if it has not started.
func (c *chats) stop(id, turn string) bool {
	c.mu.Lock()
	t := c.running[id]
	if t != nil && (turn == "" || t.saved.ID == turn) {
		t.stop()
		if err := c.pauseGoal(c.store.chats[id]); err != nil {
			log.Printf("chats: could not stop a goal (%T)", err)
		}
		c.mu.Unlock()
		return true
	}
	called := t == nil && turn == "" && c.callOffWait(c.store.chats[id])
	c.mu.Unlock()
	if turn != "" {
		c.editQueue(id, turn, "", false)
	}
	return called
}

// --- moving a browser's old history here ---

type importedChat struct {
	ID            string        `json:"id"`
	Title         string        `json:"title"`
	UpdatedAt     int64         `json:"updatedAt"`
	Messages      []chatMessage `json:"messages"`
	Model         string        `json:"model"`
	ModelProvider string        `json:"modelProvider"`
	Effort        string        `json:"effort"`
}

func (s *server) handleImport(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Chats []importedChat `json:"chats"`
	}
	if !readBody(w, r, importBodyLimit, &req) {
		return
	}
	for i := range req.Chats {
		in := &req.Chats[i]
		if in.ID = strings.ToLower(in.ID); !sessionIDRE.MatchString(in.ID) {
			writeError(w, http.StatusBadRequest, "A chat in this browser's history has no valid ID.")
			return
		}
		seen := map[string]bool{}
		for j := range in.Messages {
			m := &in.Messages[j]
			if m.ID = strings.ToLower(m.ID); !sessionIDRE.MatchString(m.ID) || seen[m.ID] || (m.Role != "user" && m.Role != "assistant") {
				writeError(w, http.StatusBadRequest, "A message in this browser's history could not be read.")
				return
			}
			seen[m.ID] = true
			*m = chatMessage{ID: m.ID, Role: m.Role, At: m.At, Text: m.Text, Error: m.Error, Stopped: m.Stopped}
			if m.Error != nil {
				m.Error = &chatError{Code: "failed", Message: limitText(m.Error.Message, 1000)}
			}
		}
	}
	added := 0
	for _, in := range req.Chats {
		ok, err := s.chats.take(in)
		if err != nil {
			writeChatError(w, err)
			return
		}
		if ok {
			added++
		}
	}
	if added > 0 {
		s.notNew()
	}
	writeJSON(w, http.StatusOK, map[string]int{"imported": added})
}

// take adds one old chat. Messages the chat already has are skipped, so a
// second browser or a repeated import only adds what is new.
func (c *chats) take(in importedChat) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return false, errChatsClosed
	}
	if len(in.Messages) == 0 || c.store.wasDeleted(in.ID) {
		return false, nil
	}
	rec := c.store.chats[in.ID]
	fresh := rec == nil
	if fresh {
		rec = &chatRecord{chatSummary: chatSummary{ID: in.ID, Source: chatSourceWeb, Title: strings.Join(strings.Fields(limitText(in.Title, 200)), " ")}}
		if choice, ok := (chatChoice{&in.Model, &in.ModelProvider, &in.Effort}).over(turnChoice{}); ok {
			rec.choose(choice)
		}
		// Old titles were the first message, cut off. Anything else was typed.
		if first := in.Messages[0]; rec.Title != "" && rec.Title != "New chat" && !strings.HasPrefix(strings.Join(strings.Fields(first.Text), " "), rec.Title) {
			rec.Named = "user"
		} else {
			rec.Title = ""
		}
	}
	if err := c.store.load(rec); err != nil {
		return false, err
	}
	var add []chatMessage
	for _, m := range in.Messages {
		if !rec.has(m.ID) {
			add = append(add, m)
		}
	}
	if len(add) == 0 {
		return false, nil
	}
	for _, m := range add {
		rec.seen(m)
	}
	if fresh {
		if err := c.store.replace(rec, add); err != nil {
			return false, err
		}
	} else {
		have, _, err := c.store.page(in.ID, "", 1<<30)
		if err != nil {
			return false, err
		}
		all := append(add, have...)
		slices.SortStableFunc(all, func(a, b chatMessage) int { return int(min(max(a.At-b.At, -1), 1)) })
		if err := c.store.replace(rec, all); err != nil {
			return false, err
		}
		last := all[len(all)-1]
		rec.UpdatedAt = max(rec.UpdatedAt, last.At)
	}
	if err := c.store.save(rec); err != nil {
		return false, err
	}
	c.store.chats[rec.ID] = rec
	c.changed(rec)
	return true, nil
}
