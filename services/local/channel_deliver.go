package main

// Messages the agent starts itself: a routine's result, a note to the owner.
// They go to a channel the owner connected, and land in the conversation
// there, so an answer to one makes sense to the agent.

import (
	"cmp"
	"context"
	"log"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"
)

// ChannelTarget is a place a message to the owner can go.
type ChannelTarget struct {
	ID    string `json:"id"` // for DeliverToChannel
	Name  string `json:"name"`
	Place string `json:"place,omitempty"` // a channel chosen in its settings; "" is the owner's own chat
}

// targetOrder is the order to offer them in, and to pick from when nobody chose.
var targetOrder = []string{"imessage", "telegram", "slack", "discord", "buzz", "whatsapp_cloud"}

var errNoTarget = plainError("This channel isn't connected. Your owner can connect it under Ways to talk.")

// landing is the conversation a message ended up in.
type landing struct {
	key    string
	shared bool
	title  string
	posts  []string // the IDs of its messages
}

// channelOutlet is a connected channel that can reach the owner.
type channelOutlet interface {
	// target is where a message would go. ok is false when it can't be sent now.
	target() (t ChannelTarget, ok bool)
	tell(ctx context.Context, r channelReply) (landing, error)
}

func (s *server) outlet(channel string) channelOutlet {
	if s.workspace == nil {
		return nil
	}
	if channel == "telegram" {
		if b := s.workspace.telegram; b != nil {
			return b
		}
		return nil
	}
	if m := s.workspace.channels; m != nil {
		if session := m.session(channel); session != nil {
			return session
		}
	}
	return nil
}

// ChannelTargets lists where DeliverToChannel can send right now.
func (s *server) ChannelTargets() []ChannelTarget {
	list := []ChannelTarget{}
	for _, id := range targetOrder {
		if out := s.outlet(id); out != nil {
			if t, ok := out.target(); ok {
				list = append(list, t)
			}
		}
	}
	return list
}

// DeliverToChannel sends the owner a message on a channel they connected.
// target is an ID from ChannelTargets, or "" for the first of them.
func (s *server) DeliverToChannel(ctx context.Context, target, text string) error {
	target, at, err := s.sendOwner(ctx, target, text)
	if err == nil && s.chats != nil && at.key != "" {
		if at.shared {
			s.chats.keepPosts(target, at.posts...)
		}
		s.chats.wasTold(target, at, strings.TrimSpace(text))
	}
	return err
}

// sendOwner only sends. What other people wrote goes out this way: their words
// don't belong in the conversation the agent has with its owner.
func (s *server) sendOwner(ctx context.Context, target, text string) (string, landing, error) {
	if target == "" {
		if list := s.ChannelTargets(); len(list) > 0 {
			target = list[0].ID
		}
	}
	out := s.outlet(target)
	if out == nil {
		return target, landing{}, errNoTarget
	}
	if _, ok := out.target(); !ok {
		return target, landing{}, errNoTarget
	}
	if text = strings.TrimSpace(text); text == "" {
		return target, landing{}, plainError("There is nothing to send.")
	}
	var posts []string
	at, err := out.tell(ctx, channelReply{text: text, sent: func(id string) { posts = append(posts, id) }})
	at.posts = posts
	return target, at, err
}

const (
	toldLimit = 6000 // characters the agent is reminded of
	toldFor   = 72 * time.Hour
)

// wasTold keeps a message the agent sent by itself in its conversation. The
// agent's own history doesn't have it, so the next turn starts with a note.
func (c *chats) wasTold(source string, at landing, text string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}
	rec := c.store.chats[c.chatForLocked(source, at.key, at.shared)]
	fresh := rec == nil
	if fresh {
		rec = &chatRecord{chatSummary: chatSummary{ID: newUUID(), Source: source, Title: cmp.Or(at.title, channelTitles[source])}, Key: at.key, Shared: at.shared, OwnWords: at.shared}
		if at.title != "" {
			rec.Named = "user"
		}
	} else if err := c.store.load(rec); err != nil {
		return
	}
	m := chatMessage{ID: newUUID(), Role: "assistant", At: nowMs(), Text: text}
	rec.seen(m)
	rec.UpdatedAt = m.At
	rec.Told = limitText(strings.TrimSpace(rec.Told+"\n\n"+text), toldLimit)
	if err := c.store.save(rec); err != nil {
		log.Printf("chats: could not save a chat (%T)", err)
		return
	}
	c.store.chats[rec.ID] = rec
	if err := c.store.add(rec, m); err != nil {
		log.Printf("chats: could not save a message (%T)", err)
		if fresh {
			c.store.drop(rec.ID)
			return
		}
	}
	c.changed(rec)
}

// toldAt is what the agent lately posted by itself in a channel, for a new
// conversation there: it may be about that.
func (c *chats) toldAt(source, place string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	key, text := placeKey(place, ""), ""
	for _, rec := range slices.SortedFunc(maps.Values(c.store.chats), func(a, b *chatRecord) int { return cmp.Compare(b.UpdatedAt, a.UpdatedAt) }) {
		if nowMs()-rec.UpdatedAt > toldFor.Milliseconds() {
			break
		}
		if rec.Source == source && rec.Shared && rec.Told != "" && (rec.Key == key || strings.HasPrefix(rec.Key, key+":")) {
			if text != "" && len(text)+len(rec.Told) > toldLimit {
				break
			}
			text = strings.TrimSpace(rec.Told + "\n\n" + text)
		}
	}
	return limitText(text, toldLimit)
}

func toldNote(text string, shared bool) string {
	what := "since the last message here you sent your owner what follows. They may be answering it."
	if shared {
		what = "you posted what follows in this channel earlier. They may be asking about it."
	}
	return "[Note from Azaris: " + what + "]\n<sent_earlier>\n" + text + "\n</sent_earlier>"
}

// --- the agent's own tools for it ---

type ownerMessage struct {
	Text    string `json:"text" doc:"The whole message, the way you would text it."`
	Channel string `json:"channel,omitempty" enum:"imessage|telegram|slack|discord|buzz|whatsapp_cloud" doc:"Where to send it. Leave it out unless your owner asked for one."`
}

type customerNote struct {
	Text string `json:"text" doc:"What the customer needs, who they are and how to reach them, in a few sentences."`
	inChat
}

// customerTools are the only ones of Azaris' own that a customer's turn has.
var customerTools = map[string]agentTool{}

func init() {
	addTool("message_owner", "Send your owner a message now, on a channel they connected, or on their Updates page when there is none. Use it when they asked to be told, or for something that can't wait. In a conversation with them just reply instead.", messageOwner)
	customerTools["message_owner"] = newTool("message_owner", "Tell your owner about a customer who needs them: a refund, a complaint, or something you can't answer.", noteFromCustomer)
}

func messageOwner(ctx context.Context, s *server, a ownerMessage) (any, error) {
	text := strings.TrimSpace(a.Text)
	if text == "" {
		return nil, plainError("Write the message.")
	}
	if a.Channel == "" && len(s.ChannelTargets()) == 0 {
		if err := s.leaveNote("A message from "+s.agentName(), text, ""); err != nil {
			return nil, err
		}
		return "No channel is connected, so it is on your owner's Updates page.", nil
	}
	if err := s.DeliverToChannel(ctx, a.Channel, text); err != nil {
		return nil, err
	}
	return "Sent.", nil
}

func (s *server) leaveNote(title, text, chat string) error {
	return s.postUpdate(agentUpdate{ID: newUUID(), Title: limitText(title, 200), Text: limitText(text, updateTextLimit), At: nowMs(), Chat: chat}, true)
}

// noteLimit keeps a crowd of customers from flooding the owner's phone.
// Every note is on the Updates page either way.
const noteLimit = 12 // an hour

type noteTimes struct {
	mu sync.Mutex
	at []time.Time
}

func (n *noteTimes) allow(now time.Time) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.at = slices.DeleteFunc(n.at, func(t time.Time) bool { return now.Sub(t) > time.Hour })
	if len(n.at) >= noteLimit {
		return false
	}
	n.at = append(n.at, now)
	return true
}

// someoneWrote passes on what a colleague wrote in a Slack channel, when the
// owner asked for that. It falls back to the Updates page.
func (s *server) someoneWrote(where, title, text string) {
	if where != "updates" && s.notes.allow(time.Now()) {
		if _, _, err := s.sendOwner(context.Background(), where, title+"\n\n"+text); err == nil {
			return
		}
	}
	if err := s.leaveNote(title, text, ""); err != nil {
		log.Printf("channels: a note could not be saved (%T)", err)
	}
}

func noteFromCustomer(ctx context.Context, s *server, a customerNote) (any, error) {
	t, err := s.chats.turnFor(a.ChatID)
	if err != nil || t.saved.Access != accessCustomer {
		return nil, plainError("This only works while you answer a customer. Pass the chat_id from your instructions.")
	}
	text := strings.TrimSpace(a.Text)
	if text == "" {
		return nil, plainError("Write what the customer needs.")
	}
	title := "A customer needs you: " + cmp.Or(senderName(t.saved.From), "WhatsApp")
	if err := s.leaveNote(title, text, t.chat); err != nil {
		return nil, err
	}
	if s.notes.allow(time.Now()) {
		if _, _, err := s.sendOwner(ctx, "", title+"\n\n"+text); err != nil && err != errNoTarget {
			log.Printf("channels: a note about a customer could not be sent (%T)", err)
		}
	}
	return "Your owner has it. Tell the customer that somebody will get back to them, without promising when.", nil
}
