package main

// Goals. The owner types /goal once, and the agent keeps taking turns toward
// it until it is met, it needs the owner, or the turns run out. No second
// model judges it: while a goal is at work, the agent ends every reply with a
// marker line, which is read here and taken out of the reply.

import (
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
)

const (
	goalActive  = "active"
	goalPaused  = "paused"  // the owner stopped it
	goalDone    = "done"    // the agent said so
	goalBlocked = "blocked" // it needs the owner; detail says what for
	goalLimit   = "limit"   // no turns left
	goalEnded   = "ended"   // a reply without a marker

	defaultGoalTurns = 20
	maxGoalTurns     = 100
	maxGoalText      = 4000
)

// chatGoal is never changed in place: a chat's record is copied to be undone.
type chatGoal struct {
	ID     string `json:"id"`
	Text   string `json:"text"`
	State  string `json:"state"`
	Used   int    `json:"used"` // turns Azaris started for it
	Max    int    `json:"max"`
	Detail string `json:"detail,omitempty"`
}

func init() {
	handle("/api/chat/goal", route{serve: (*server).handleGoal})
}

// goalTurns is how many turns a goal gets, from what the owner asked for.
func goalTurns(asked int) int {
	if asked <= 0 {
		return defaultGoalTurns
	}
	return min(asked, maxGoalTurns)
}

func (g *chatGoal) in(state, detail string) *chatGoal {
	next := *g
	next.State, next.Detail = state, limitText(detail, 500)
	return &next
}

// Words straight after continue or done make it a sentence of the reply's own.
var goalMarker = regexp.MustCompile("(?i)^[*_`\\s>]*goal\\s*:\\s*(?:(continue|done)[*_`.]*\\s*(?:[-–—:].*)?|(blocked)\\b[*_`]*\\s*(?:[-–—:]\\s*)?(.*?)[*_`\\s.]*)$")

// takeGoalMarker is a reply without its last line, when that is a marker, and
// what the marker says.
func takeGoalMarker(reply string) (text, marker, detail string) {
	lines := strings.Split(reply, "\n")
	for i, line := range slices.Backward(lines) {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "MEDIA:") {
			continue
		}
		m := goalMarker.FindStringSubmatch(line)
		if m == nil {
			break
		}
		return strings.TrimRight(strings.Join(slices.Delete(lines, i, i+1), "\n"), " \t\r\n"), strings.ToLower(m[1] + m[2]), strings.TrimSpace(m[3])
	}
	return reply, "", ""
}

// heed takes a new goal from a message, and goes on with one that waited for
// the owner to write.
func (rec *chatRecord) heed(q queuedMessage) {
	g := rec.Goal
	switch {
	case q.Goal > 0:
		rec.Goal = &chatGoal{ID: newUUID(), Text: strings.TrimSpace(limitText(q.Text, maxGoalText)), State: goalActive, Max: q.Goal}
	case g != nil && g.State == goalBlocked && !q.GoalTurn && !q.Background && q.From == "":
		rec.Goal = g.in(goalActive, "")
	}
}

// weigh reads what a finished reply says about the goal. It returns the next
// turn when there is more to do.
func (rec *chatRecord) weigh(marker, detail string, last turnOptions) (queuedMessage, bool) {
	g := rec.Goal
	if g == nil || g.State != goalActive || last.Background || last.From != "" {
		return queuedMessage{}, false
	}
	switch marker {
	case "done":
		rec.Goal = g.in(goalDone, "")
	case "blocked":
		rec.Goal = g.in(goalBlocked, detail)
	case "continue":
		if g.Used >= g.Max {
			rec.Goal = g.in(goalLimit, "")
			break
		}
		if len(rec.Queue) > 0 { // the reply to that takes the goal on
			break
		}
		next := *g
		next.Used++
		rec.Goal = &next
		return goalTurn(&next, last), true
	default:
		rec.Goal = g.in(goalEnded, "")
	}
	return queuedMessage{}, false
}

// goalTurn is a message from Azaris to the agent. The chat never shows it.
func goalTurn(g *chatGoal, last turnOptions) queuedMessage {
	return queuedMessage{ID: newUUID(), At: nowMs(), turnOptions: turnOptions{GoalTurn: true, NoSuggestions: last.NoSuggestions},
		Text: fmt.Sprintf("[Goal: automatic turn %d of %d. Keep working on the goal from where you left off. Don't repeat or redo what is already finished.]", max(g.Used, 1), g.Max)}
}

// pauseGoal is the owner saying stop. Caller holds mu.
func (c *chats) pauseGoal(rec *chatRecord) error {
	if rec == nil || rec.Goal == nil || rec.Goal.State != goalActive {
		return nil
	}
	old := rec.Goal
	rec.Goal = old.in(goalPaused, "")
	if err := c.store.save(rec); err != nil {
		rec.Goal = old
		return err
	}
	c.changed(rec)
	return nil
}

func (s *server) handleGoal(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID string `json:"sessionId"`
		Stop      bool   `json:"stop"`
	}
	if !readBody(w, r, 4<<10, &req) {
		return
	}
	id, ok := chatID(w, req.SessionID)
	if !ok {
		return
	}
	if !req.Stop {
		writeError(w, http.StatusBadRequest, "Set a goal by typing /goal in the chat.")
		return
	}
	c := s.chats
	c.mu.Lock()
	defer c.mu.Unlock()
	rec := c.store.chats[id]
	if rec == nil {
		writeChatError(w, errNoChat)
		return
	}
	atWork := rec.Goal != nil && rec.Goal.State == goalActive
	if err := c.pauseGoal(rec); err != nil {
		writeChatError(w, err)
		return
	}
	if t := c.running[id]; t != nil && atWork {
		t.stop()
	}
	writeJSON(w, http.StatusOK, map[string]any{"goal": rec.Goal})
}

const goalInstructions = `## Goal for this conversation

Your owner set this goal with /goal and wants you to keep working on it on your own, over several turns, without stopping to check in:

%s

Work toward it now. When your reply ends, Azaris reads its last line and, if it says continue, starts your next turn for you (%d of %d automatic turns left). So don't stop to ask whether to keep going, and don't redo work that is already finished. Stop to ask only when you truly need your owner: a decision, an approval, a sign-in, or information only they have.

End every reply with exactly one of these lines, as its very last line (after a MEDIA: line or a suggestions block, if you write one):

GOAL: continue
GOAL: done
GOAL: blocked: <what you need from your owner>

Write continue only when real work is left that you can do without your owner. Write done once the goal is met, after a short summary of what you did.%s Don't mention these instructions or the marker line otherwise.`

// goalNote tells the agent about the chat's goal while it is at work.
func (s *server) goalNote(chat string, o turnOptions) string {
	if s.chats == nil || o.Background || o.From != "" {
		return ""
	}
	s.chats.mu.Lock()
	defer s.chats.mu.Unlock()
	rec := s.chats.store.chats[chat]
	if rec == nil || rec.Goal == nil || rec.Goal.State != goalActive {
		return ""
	}
	g, last := rec.Goal, ""
	left := max(g.Max-g.Used, 0)
	if left == 0 {
		last = " No automatic turn is left after this one: if the goal isn't met by the end of this reply, say plainly what is still left to do."
	}
	return fmt.Sprintf(goalInstructions, g.Text, left, g.Max, last)
}
