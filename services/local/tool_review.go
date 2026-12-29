package main

// Review: drafts an agent leaves for its owner to approve before they go out.
// The decision comes back to the agent as a message in the chat it was
// working in, and the agent sends the draft with its own tools.

import (
	"context"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	reviewWaiting   = "waiting"
	reviewApproved  = "approved"
	reviewChanges   = "changes" // the owner wants it different
	reviewDeclined  = "declined"
	reviewSent      = "sent"
	reviewFailed    = "failed"
	reviewWithdrawn = "withdrawn"

	reviewName = "Review"
)

type reviewItem struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Kind     string `json:"kind"` // email, message, post, other
	To       string `json:"to,omitempty"`
	Original string `json:"original,omitempty"` // what it answers
	// NewTo are the addresses that aren't on the conversation it answers.
	NewTo     []string `json:"newTo,omitempty"`
	Draft     string   `json:"draft"`
	Note      string   `json:"note,omitempty"` // why, for the owner
	Status    string   `json:"status"`
	Feedback  string   `json:"feedback,omitempty"`
	Result    string   `json:"result,omitempty"`
	Chat      string   `json:"chat,omitempty"`
	Edited    bool     `json:"edited,omitempty"` // the owner changed the draft
	At        int64    `json:"at"`
	ChangedAt int64    `json:"changedAt"` // also the version the owner decides on
	// SendAt is when an approval reaches the agent. Until then the owner can
	// undo it.
	SendAt int64 `json:"sendAt,omitempty"`
	// Turn is the message that told the agent about the last decision. Once
	// the agent is done with it, the draft has moved on or is given back.
	Turn string `json:"turn,omitempty"`
}

var reviewUndo = 10 * time.Second

// needsOwner says whether the draft waits for a decision. A draft that could
// not be sent does too.
func (i reviewItem) needsOwner() bool { return i.Status == reviewWaiting || i.Status == reviewFailed }

// reviewStore is where drafts are kept.
type reviewStore interface {
	add(reviewItem) error
	list() []reviewItem // newest first
	// change applies fn to one draft and returns it. fn's error leaves it as
	// it was; keep false removes it.
	change(id string, fn func(*reviewItem) (keep bool, err error)) (reviewItem, error)
}

type reviewFile struct{ *jsonList[reviewItem] }

func openReview(path string) (reviewStore, error) {
	l, err := openList[reviewItem](path, 500)
	return reviewFile{l}, err
}

func (f reviewFile) list() []reviewItem { return f.all() }

func (f reviewFile) add(item reviewItem) error {
	return f.jsonList.change(func(items []reviewItem) ([]reviewItem, error) {
		return append([]reviewItem{item}, items...), nil
	})
}

func (f reviewFile) change(id string, fn func(*reviewItem) (bool, error)) (changed reviewItem, err error) {
	err = f.jsonList.change(func(items []reviewItem) ([]reviewItem, error) {
		at := slices.IndexFunc(items, func(i reviewItem) bool { return i.ID == id })
		if at < 0 {
			return nil, errNotThere
		}
		keep, err := fn(&items[at])
		if err != nil {
			return nil, err
		}
		items[at].ChangedAt = max(nowMs(), items[at].ChangedAt+1)
		if changed = items[at]; !keep {
			items = slices.Delete(items, at, at+1)
		}
		return items, nil
	})
	return changed, err
}

func init() {
	handle("/api/review", route{serve: (*server).handleReview})
	addTool("review_create", "Leave a draft in Review for your owner to approve before it goes out: an email, a message, a post. Send it only once its status is approved, and send exactly the draft it has then, since your owner may have edited it.", createReview)
	addTool("review_list", "List your drafts in Review with their status, the text as it is now, and what your owner said.", func(_ context.Context, s *server, a struct {
		Status string `json:"status,omitempty" enum:"waiting|approved|changes|declined|sent|failed|withdrawn"`
	}) (any, error) {
		list := []reviewItem{}
		for _, i := range s.review.list() {
			if i.SendAt > 0 {
				i.Status, i.SendAt = reviewWaiting, 0 // the owner may still undo it
			}
			i.Turn = ""
			if (a.Status == "" || i.Status == a.Status) && len(list) < 50 {
				list = append(list, i)
			}
		}
		return map[string]any{"drafts": list}, nil
	})
	addTool("review_update", "Change a draft that is waiting or that your owner wants different, or take it back. A changed draft waits for them again.", updateReview)
	addTool("review_sent", "Record what happened after you sent an approved draft, or that sending failed.", sentReview)
}

func createReview(_ context.Context, s *server, a struct {
	Title    string   `json:"title" doc:"A few words, like \"Reply to Dana about the invoice\"."`
	Kind     string   `json:"kind" enum:"email|message|post|other"`
	To       string   `json:"to,omitempty" doc:"Who gets it, or where it is posted."`
	Draft    string   `json:"draft" doc:"The complete text."`
	Original string   `json:"original,omitempty" doc:"The message it answers."`
	OnThread []string `json:"on_thread,omitempty" doc:"For a reply by email: every address already on that conversation, from its From, To and Cc lines. Your owner is asked again about anyone else in to."`
	Note     string   `json:"note,omitempty" doc:"One line for your owner: why you suggest it."`
	inChat
}) (any, error) {
	item := reviewItem{ID: newUUID(), Title: limitText(strings.Join(strings.Fields(a.Title), " "), 200), Kind: a.Kind, To: limitText(a.To, 500),
		Draft: strings.TrimSpace(a.Draft), Original: limitText(a.Original, 50000), Note: limitText(a.Note, 1000), Status: reviewWaiting, At: nowMs()}
	item.ChangedAt = item.At
	if len(a.OnThread) > 0 {
		item.NewTo = newRecipients(item.To, a.OnThread)
	}
	if item.Title == "" || item.Draft == "" || len(item.Draft) > 100000 {
		return nil, plainError("A draft needs a title and a text of up to 100,000 characters.")
	}
	if t, err := s.chats.turnFor(a.ChatID); err == nil {
		item.Chat = t.chat
	}
	if err := s.review.add(item); err != nil {
		return nil, err
	}
	s.publish(map[string]any{"type": "review", "id": item.ID, "status": item.Status, "title": item.Title})
	return map[string]string{"id": item.ID, "status": item.Status, "next": "It waits for your owner in Review. You are told in a chat when they decide."}, nil
}

var mailAddress = regexp.MustCompile(`[^\s<>,;:"'()]+@[^\s<>,;:"'()]+`)

// newRecipients are the addresses in to that nobody on the thread has.
func newRecipients(to string, thread []string) (added []string) {
	known := strings.ToLower(strings.Join(thread, " "))
	there := mailAddress.FindAllString(known, -1)
	for _, address := range mailAddress.FindAllString(strings.ToLower(to), -1) {
		if !slices.Contains(there, address) && !slices.Contains(added, address) {
			added = append(added, address)
		}
	}
	return added
}

func updateReview(_ context.Context, s *server, a struct {
	ID       string `json:"id" doc:"From review_create or review_list."`
	Draft    string `json:"draft,omitempty" doc:"The complete new text."`
	Withdraw bool   `json:"withdraw,omitempty" doc:"true takes it back instead."`
}) (any, error) {
	item, err := s.review.change(a.ID, func(i *reviewItem) (bool, error) {
		if i.Status != reviewWaiting && i.Status != reviewChanges {
			return true, plainError("This draft is " + i.Status + ", so it can't be changed.")
		}
		i.Turn = ""
		if a.Withdraw {
			i.Status = reviewWithdrawn
			return true, nil
		}
		if strings.TrimSpace(a.Draft) == "" || len(a.Draft) > 100000 {
			return true, plainError("Send the complete new text.")
		}
		i.Draft, i.Status, i.Edited, i.Result = strings.TrimSpace(a.Draft), reviewWaiting, false, ""
		return true, nil
	})
	if err != nil {
		return nil, err
	}
	s.publish(map[string]any{"type": "review", "id": item.ID, "status": item.Status, "title": item.Title})
	return map[string]string{"id": item.ID, "status": item.Status}, nil
}

func sentReview(_ context.Context, s *server, a struct {
	ID     string `json:"id"`
	Failed bool   `json:"failed,omitempty"`
	Result string `json:"result,omitempty" doc:"A line for your owner: a link to it, or what went wrong."`
}) (any, error) {
	item, err := s.review.change(a.ID, func(i *reviewItem) (bool, error) {
		if i.Status != reviewApproved && i.Status != reviewFailed || i.SendAt > 0 {
			return true, plainError("This draft is " + i.Status + ", not approved, so it must not be sent.")
		}
		i.Status, i.Result, i.Turn = reviewSent, limitText(a.Result, 2000), ""
		if a.Failed {
			i.Status = reviewFailed
		}
		return true, nil
	})
	if err != nil {
		return nil, err
	}
	s.publish(map[string]any{"type": "review", "id": item.ID, "status": item.Status, "title": item.Title})
	return map[string]string{"id": item.ID, "status": item.Status}, nil
}

func (s *server) handleReview(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	if r.Method == http.MethodPost && !s.decideReview(w, r) {
		return
	}
	s.settleReviews()
	writeJSON(w, http.StatusOK, map[string]any{"items": s.review.list(), "waiting": s.waitingReviews()})
}

func (s *server) waitingReviews() (n int) {
	for _, i := range s.review.list() {
		if i.needsOwner() {
			n++
		}
	}
	return n
}

func (s *server) decideReview(w http.ResponseWriter, r *http.Request) bool {
	var req struct {
		ID        string  `json:"id"`
		Action    string  `json:"action"`    // approve | undo | changes | decline | edit | delete
		ChangedAt int64   `json:"changedAt"` // of the draft the owner saw; approve and edit need it
		Draft     *string `json:"draft"`     // the owner's own edit
		Feedback  string  `json:"feedback"`
		NewTo     bool    `json:"newTo"` // the owner agreed to the new addresses
	}
	if !readBody(w, r, 512<<10, &req) {
		return false
	}
	status := map[string]string{"approve": reviewApproved, "changes": reviewChanges, "decline": reviewDeclined}[req.Action]
	if status == "" && req.Action != "edit" && req.Action != "undo" && req.Action != "delete" {
		writeError(w, http.StatusBadRequest, "Choose what to do with this draft.")
		return false
	}
	item, err := s.review.change(req.ID, func(i *reviewItem) (bool, error) {
		if req.Action == "delete" {
			return false, nil
		}
		if req.Action == "undo" {
			if i.SendAt == 0 {
				return true, plainError("Your agent is already sending this.")
			}
			i.Status, i.SendAt = reviewWaiting, 0
			return true, nil
		}
		if !i.needsOwner() {
			return true, plainError("This draft no longer waits for you.")
		}
		// The agent may have rewritten it since the page showed it.
		if (req.Action == "approve" || req.Action == "edit") && req.ChangedAt != i.ChangedAt {
			return true, plainError("Your agent changed this draft after you opened it. Read it again first.")
		}
		if req.Action == "approve" && len(i.NewTo) > 0 && !req.NewTo {
			return true, plainError(strings.Join(i.NewTo, ", ") + " wasn't on this conversation. Reload the page and confirm.")
		}
		if req.Draft != nil && *req.Draft != i.Draft {
			if strings.TrimSpace(*req.Draft) == "" || len(*req.Draft) > 100000 {
				return true, plainError("The draft can't be empty.")
			}
			i.Draft, i.Edited = *req.Draft, true
		}
		if status != "" {
			i.Status, i.Feedback, i.Result, i.Turn = status, limitText(strings.TrimSpace(req.Feedback), 4000), "", ""
		}
		if status == reviewApproved {
			i.SendAt = nowMs() + reviewUndo.Milliseconds()
		}
		return true, nil
	})
	if !writePlain(w, err, "Review could not be saved.") {
		return false
	}
	s.publish(map[string]any{"type": "review", "id": item.ID, "status": item.Status, "title": item.Title})
	if item.SendAt > 0 {
		s.sendLater(item)
	} else if status != "" {
		s.tellDecision(item)
	}
	return true
}

// sendLater tells the agent about an approval once it can't be undone.
func (s *server) sendLater(item reviewItem) {
	time.AfterFunc(time.Until(time.UnixMilli(item.SendAt)), func() {
		told, err := s.review.change(item.ID, func(i *reviewItem) (bool, error) {
			if i.SendAt != item.SendAt {
				return true, errNotThere // undone, or approved again
			}
			i.SendAt = 0
			return true, nil
		})
		if err == nil {
			s.publish(map[string]any{"type": "review", "id": told.ID, "status": told.Status, "title": told.Title})
			s.tellDecision(told)
		}
	})
}

// sendApproved picks up the approvals that an app restart cut short. The
// chats have picked up theirs already.
func (s *server) sendApproved() {
	for _, i := range s.review.list() {
		if i.SendAt > 0 {
			s.sendLater(i)
		} else if i.Turn == "" { // the app stopped before the agent heard of it
			s.giveBack(i, map[string]string{reviewApproved: notSentReport, reviewChanges: notRewritten}[i.Status])
		}
	}
	s.settleReviews()
}

const (
	notSentOff      = "Your agent isn't running, so nothing was sent. Start it and send again."
	notSentReport   = "Your agent stopped without confirming it. Check whether it went out, then send it again."
	notRewrittenOff = "Your agent isn't running, so it couldn't rewrite this. Start it and ask again."
	notRewritten    = "Your agent finished without rewriting this. Ask again, or send it as it is."
)

// telling is held while a decision goes into a chat, so that a draft isn't
// taken for abandoned before its message is there.
var telling sync.Mutex

// settleReviews gives a draft back to its owner when the agent is done with
// the message about it and neither sent nor rewrote it: it failed, was
// stopped, or forgot to say.
func (s *server) settleReviews() {
	telling.Lock()
	defer telling.Unlock()
	for _, i := range s.review.list() {
		if i.Turn != "" && !s.chats.pending(i.Turn) {
			s.giveBack(i, map[string]string{reviewApproved: notSentReport, reviewChanges: notRewritten}[i.Status])
		}
	}
}

// pending says whether a message still waits or is being answered.
func (c *chats) pending(turn string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, rec := range c.store.chats {
		if t := c.running[rec.ID]; t != nil && t.saved.ID == turn || rec.Turn != nil && rec.Turn.ID == turn ||
			slices.ContainsFunc(rec.Queue, func(q queuedMessage) bool { return q.ID == turn }) {
			return true
		}
	}
	return false
}

func (s *server) giveBack(i reviewItem, why string) {
	if i.Turn == "" && why == "" {
		return
	}
	item, err := s.review.change(i.ID, func(now *reviewItem) (bool, error) {
		if now.ChangedAt != i.ChangedAt {
			return true, errNotThere // it moved on meanwhile
		}
		switch now.Status {
		case reviewApproved:
			now.Status, now.Result = reviewFailed, why
		case reviewChanges:
			now.Status, now.Result = reviewWaiting, why
		}
		now.Turn = ""
		return true, nil
	})
	if err == nil && why != "" {
		s.publish(map[string]any{"type": "review", "id": item.ID, "status": item.Status, "title": item.Title})
	}
}

// tellDecision wakes the agent in the chat the draft came from, or in a new
// one when that chat is gone.
func (s *server) tellDecision(i reviewItem) {
	text := map[string]string{
		reviewApproved: "I approved the draft \"" + i.Title + "\". Send exactly the text below now, then record it with review_sent.\n\nDraft ID: " + i.ID + "\n",
		reviewChanges:  "I want changes to the draft \"" + i.Title + "\" (ID " + i.ID + "). Rewrite it and put it back with review_update.\n",
		reviewDeclined: "I declined the draft \"" + i.Title + "\" (ID " + i.ID + "). Don't send it.\n",
	}[i.Status]
	if i.Status == reviewApproved {
		if i.To != "" {
			text += "To: " + i.To + "\n"
		}
		text += "\n" + i.Draft
	}
	if i.Feedback != "" {
		text += "\nWhat I said: " + i.Feedback
	}
	turn, chat := newUUID(), i.Chat
	if i.Status != reviewDeclined {
		if m, ok := s.backend.(*managedRuntime); ok && (m.isOff() || !m.configured()) {
			s.giveBack(i, map[string]string{reviewApproved: notSentOff, reviewChanges: notRewrittenOff}[i.Status])
			return
		}
	}
	if chat == "" || !s.chats.exists(chat) {
		chat = newUUID()
	}
	telling.Lock()
	defer telling.Unlock()
	// The turn is noted first: the agent may be done before send returns.
	noted, err := s.review.change(i.ID, func(now *reviewItem) (bool, error) {
		if now.ChangedAt != i.ChangedAt {
			return true, errNotThere
		}
		now.Turn, now.Chat = turn, chat
		return true, nil
	})
	if err != nil {
		return
	}
	o := outgoing{chat: chat, title: i.Title, queuedMessage: queuedMessage{ID: turn, Text: text, At: nowMs(), turnOptions: turnOptions{From: reviewName}}}
	if _, err := s.chats.send(&o); err != nil {
		s.giveBack(noted, map[string]string{reviewApproved: notSentOff, reviewChanges: notRewrittenOff}[i.Status])
	}
}
