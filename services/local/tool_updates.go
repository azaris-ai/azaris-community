package main

// Updates: short notes an agent leaves for its owner outside a conversation.

import (
	"cmp"
	"context"
	"net/http"
	"strings"
)

type agentUpdate struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Text  string `json:"text"`
	At    int64  `json:"at"`
	Read  bool   `json:"read"`
	Chat  string `json:"chat,omitempty"` // where the agent was working
	// Kind is routine for a routine's result, whose ID is in Routine. Else it
	// is a note.
	Kind    string `json:"kind,omitempty"`
	Routine string `json:"routine,omitempty"`
	Reply   string `json:"reply,omitempty"` // the chat where the owner answered it
}

const (
	updateRoutine   = "routine"
	updateTextLimit = 100000 // characters
)

// updateStore is where updates are kept.
type updateStore interface {
	add(agentUpdate) error
	list() []agentUpdate // newest first
	// change applies fn to one update, or to every one when id is "". fn
	// returns false to remove it.
	change(id string, fn func(*agentUpdate) (keep bool)) error
}

type updateFile struct{ *jsonList[agentUpdate] }

func openUpdates(path string) (updateStore, error) {
	l, err := openList[agentUpdate](path, 500)
	return updateFile{l}, err
}

func (f updateFile) list() []agentUpdate { return f.all() }

func (f updateFile) add(u agentUpdate) error {
	return f.jsonList.change(func(items []agentUpdate) ([]agentUpdate, error) {
		return append([]agentUpdate{u}, items...), nil
	})
}

func (f updateFile) change(id string, fn func(*agentUpdate) bool) error {
	return f.jsonList.change(func(items []agentUpdate) ([]agentUpdate, error) {
		found := id == ""
		kept := items[:0]
		for _, u := range items {
			keep := true
			if id == "" || u.ID == id {
				found, keep = true, fn(&u)
			}
			if keep {
				kept = append(kept, u)
			}
		}
		if !found {
			return nil, errNotThere
		}
		return kept, nil
	})
}

const errNotThere = plainError("This is no longer there.")

func init() {
	handle("/api/updates", route{serve: (*server).handleUpdates})
	addTool("post_update", "Leave your owner a note on their Updates page, outside any conversation: a routine's news, or a result they are waiting for. In a conversation just reply instead. A routine's own final reply is already kept, so don't repeat it here.", postUpdate)
}

type updateArgs struct {
	Title   string `json:"title" doc:"A few words your owner sees first."`
	Text    string `json:"text" doc:"The note itself, in plain Markdown."`
	Channel string `json:"channel,omitempty" enum:"imessage|telegram|slack|discord|buzz|whatsapp_cloud" doc:"Also send it to your owner on this channel, when they connected it."`
	inChat
}

func postUpdate(ctx context.Context, s *server, a updateArgs) (any, error) {
	u := agentUpdate{ID: newUUID(), Title: limitText(strings.Join(strings.Fields(a.Title), " "), 200), Text: limitText(strings.TrimSpace(a.Text), updateTextLimit), At: nowMs()}
	if u.Title == "" || u.Text == "" {
		return nil, plainError("An update needs a title and a text.")
	}
	if t, err := s.chats.turnFor(a.ChatID); err == nil {
		u.Chat = t.chat
	}
	if err := s.postUpdate(u, true); err != nil {
		return nil, err
	}
	said := "It is on your owner's Updates page."
	if a.Channel != "" {
		name := cmp.Or(channelTitles[a.Channel], "This channel")
		if s.DeliverToChannel(ctx, a.Channel, u.Title+"\n\n"+u.Text) != nil {
			return said + " " + name + " can't be reached: they can connect it under Ways to talk.", nil
		}
		said += " It was also sent to their " + name + "."
	}
	return said, nil
}

// postUpdate adds an update and tells open pages. announce also asks them to
// notify the owner.
func (s *server) postUpdate(u agentUpdate, announce bool) error {
	if err := s.updates.add(u); err != nil {
		return err
	}
	event := map[string]any{"type": "update", "id": u.ID, "title": u.Title}
	if announce {
		event["preview"] = previewText(u.Text)
	}
	s.publish(event)
	return nil
}

func (s *server) unreadUpdates() (n int) {
	for _, u := range s.updates.list() {
		if !u.Read {
			n++
		}
	}
	return n
}

func (s *server) handleUpdates(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	if r.Method == http.MethodPost {
		var req struct {
			ID     string `json:"id"` // "" means every update
			Read   *bool  `json:"read"`
			Delete bool   `json:"delete"`
			Reply  bool   `json:"reply"` // open the chat to answer it in
		}
		if !readBody(w, r, 4<<10, &req) {
			return
		}
		if req.Reply {
			chat, err := s.replyToUpdate(req.ID)
			if writePlain(w, err, "The chat could not be opened.") {
				writeJSON(w, http.StatusOK, map[string]string{"chat": chat})
			}
			return
		}
		if req.Read == nil && !req.Delete {
			writeError(w, http.StatusBadRequest, "Choose what to change.")
			return
		}
		err := s.updates.change(req.ID, func(u *agentUpdate) bool {
			if req.Read != nil {
				u.Read = *req.Read
			}
			return !req.Delete
		})
		if !writePlain(w, err, "Updates could not be saved.") {
			return
		}
		s.publish(map[string]any{"type": "update"})
	}
	writeJSON(w, http.StatusOK, map[string]any{"updates": s.updates.list(), "unread": s.unreadUpdates()})
}

// writePlain answers with an error, if there is one.
func writePlain(w http.ResponseWriter, err error, other string) bool {
	if err == nil {
		return true
	}
	if err == errNotThere {
		writeError(w, http.StatusNotFound, err.Error())
	} else if plain, ok := err.(plainError); ok {
		writeError(w, http.StatusConflict, string(plain))
	} else {
		writeError(w, http.StatusInternalServerError, other)
	}
	return false
}

// replyToUpdate opens the chat where the owner answers an update. It starts
// with the update as the agent's own message. The same update always leads to
// the same chat, until that chat is deleted.
func (s *server) replyToUpdate(id string) (string, error) {
	if id == "" {
		return "", errNotThere
	}
	chat := newUUID()
	var from agentUpdate
	err := s.updates.change(id, func(u *agentUpdate) bool {
		if u.Reply != "" && s.chats.exists(u.Reply) {
			chat = u.Reply
		}
		u.Reply, u.Read = chat, true
		from = *u
		return true
	})
	if err != nil || s.chats.exists(chat) {
		return chat, err
	}
	return chat, s.chats.openWith(chat, from.Title, from.Text)
}

func (c *chats) exists(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.store.chats[id] != nil
}

// openWith makes a chat that begins with something the agent said earlier.
func (c *chats) openWith(id, title, text string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return errChatsClosed
	}
	rec := &chatRecord{chatSummary: chatSummary{ID: id, Source: chatSourceWeb, Title: title}, Named: "user", Told: limitText(text, toldLimit)}
	m := chatMessage{ID: newUUID(), Role: "assistant", At: nowMs(), Text: text}
	rec.seen(m)
	if err := c.store.save(rec); err != nil {
		return err
	}
	c.store.chats[id] = rec
	if err := c.store.add(rec, m); err != nil {
		c.store.drop(id)
		return err
	}
	c.changed(rec)
	return nil
}
