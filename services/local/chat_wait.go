package main

// A reply refused because the owner's AI plan is out of usage goes on by
// itself: just after the reset time the provider named, or at growing
// distances when it named none. Anything the owner sends, a Stop or a Cancel
// ends the wait.

import (
	"log"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	firstLimitWait = 2 * time.Minute
	longLimitWait  = time.Hour
	limitTries     = 16
	// A plan's short window resets within hours. A weekly one does not, and
	// its owner is better told than kept waiting.
	limitGiveUp = 12 * time.Hour

	limitResetNotice = "Your AI plan’s limit reset, so your agent picked up where it left off."
)

// limitGrace is for clocks that are a little off.
var limitGrace = time.Minute

// limitWait is saved with the chat, so a restart does not end the wait.
type limitWait struct {
	turnOptions
	Reply string `json:"reply"` // the refused one
}

var (
	resetsAtUnix = regexp.MustCompile(`(?i)(?:"?resets?_at"?\s*[:=]\s*"?|limit reached\|)(\d{10})\b`)
	resetsIn     = regexp.MustCompile(`(?i)(?:"?resets?_in_seconds"?\s*[:=]|retry[-_ ]after"?\s*[:=]?)\s*"?(\d{1,7})\b`)
	resetsAt     = regexp.MustCompile(`(?i)(?:resets?|try again)\D{0,20}(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))`)
	againIn      = regexp.MustCompile(`(?i)(?:try again|resets?|available again) in ((?:\d+\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])\b[\s,]*(?:and\s+)?)+)`)
	againPart    = regexp.MustCompile(`(?i)(\d+)\s*([dhms])`)
)

// limitResets reads when a limit ends from the provider's words. A time of
// day without its zone is not guessed at.
func limitResets(text string, now time.Time) (time.Time, bool) {
	if m := resetsAtUnix.FindStringSubmatch(text); m != nil {
		n, _ := strconv.ParseInt(m[1], 10, 64)
		return time.Unix(n, 0), true
	}
	if m := resetsAt.FindStringSubmatch(text); m != nil {
		if at, err := time.Parse(time.RFC3339Nano, m[1]); err == nil {
			return at, true
		}
	}
	if m := againIn.FindStringSubmatch(text); m != nil {
		units := map[string]time.Duration{"d": 24 * time.Hour, "h": time.Hour, "m": time.Minute, "s": time.Second}
		at := now
		for _, part := range againPart.FindAllStringSubmatch(m[1], -1) {
			n, _ := strconv.Atoi(part[1])
			at = at.Add(time.Duration(min(n, 1e6)) * units[strings.ToLower(part[2])])
		}
		return at, true
	}
	if m := resetsIn.FindStringSubmatch(text); m != nil {
		n, _ := strconv.Atoi(m[1])
		return now.Add(time.Duration(n) * time.Second), true
	}
	return time.Time{}, false
}

// nextTry is when a reply refused now is tried again. tries is how often it
// was already. A reset time that has passed did not help, so it is ignored.
func nextTry(text string, now time.Time, tries int) time.Time {
	if at, ok := limitResets(text, now); ok && at.After(now) {
		return at.Add(limitGrace)
	}
	return now.Add(min(firstLimitWait<<min(tries, 10), longLimitWait))
}

// limited reports whether a reply was refused for a limit that ends by itself.
func (e *chatError) limited() bool {
	return e != nil && (e.Code == "subscription_limit" || e.Code == "rate_limited")
}

// waitForLimit plans the next try of a refused reply. Caller holds mu, and
// saves the chat.
func (c *chats) waitForLimit(rec *chatRecord, t *turn, e *chatError) bool {
	o, now := t.saved.turnOptions, time.Now()
	// A refused greeting is asked again on the next visit instead.
	if !e.limited() || o.Greeting || o.Background || o.From != "" || len(rec.Queue) > 0 || c.closed {
		return false
	}
	if o.Since == 0 {
		o.Since = t.saved.Started
	}
	at := nextTry(e.raw, now, o.Tries)
	if o.Tries++; o.Tries > limitTries || at.Sub(time.UnixMilli(o.Since)) > limitGiveUp {
		return false
	}
	rec.Wait, rec.ContinuesAt = &limitWait{turnOptions: o, Reply: t.saved.Reply}, at.UnixMilli()
	c.watchLimit(rec)
	return true
}

func (rec *chatRecord) endWait() { rec.Wait, rec.ContinuesAt = nil, 0 }

// watchLimit goes on with the chat when its wait is over. Caller holds mu.
func (c *chats) watchLimit(rec *chatRecord) {
	id, wait := rec.ID, rec.Wait
	c.workers.Add(1)
	go func() {
		defer c.workers.Done()
		for {
			c.mu.Lock()
			rec := c.store.chats[id]
			if rec == nil || rec.Wait == nil || rec.Wait.Reply != wait.Reply {
				c.mu.Unlock()
				return
			}
			left := time.Until(time.UnixMilli(rec.ContinuesAt))
			if left <= 0 && !c.closed {
				c.goOnAfterLimit(rec)
				c.mu.Unlock()
				return
			}
			c.mu.Unlock()
			// A computer that sleeps stops this clock, so look often.
			if !pause(c.ctx, max(min(left, 30*time.Second), 10*time.Millisecond)) {
				return
			}
		}
	}()
}

func (c *chats) goOnAfterLimit(rec *chatRecord) {
	options := rec.Wait.turnOptions
	m, managed := c.s.backend.(*managedRuntime)
	if !rec.Archived && c.running[rec.ID] == nil && !(managed && (m.isOff() || !m.configured())) {
		before := *rec
		err := c.resumeLast(rec, &outgoing{chat: rec.ID, queuedMessage: queuedMessage{turnOptions: options}}, "")
		if err == nil {
			return
		}
		*rec = before
		log.Printf("chats: could not go on after a limit (%T)", err)
	}
	c.callOffWait(rec)
}

// callOffWait ends the wait of a chat, and reports whether there was one.
// Caller holds mu.
func (c *chats) callOffWait(rec *chatRecord) bool {
	if rec == nil || rec.Wait == nil {
		return false
	}
	rec.endWait()
	if err := c.store.save(rec); err != nil {
		log.Printf("chats: could not save a chat (%T)", err)
	}
	c.changed(rec)
	return true
}
