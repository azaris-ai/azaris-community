package main

// Running replies. A turn belongs to the server, not to the page that sent
// it: closing the browser changes nothing. Each chat runs one turn at a time
// and queues the rest; different chats and agents run side by side.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

const (
	checkpointEvery = 2 * time.Second
	readyWait       = 90 * time.Second
	// A reply cut off by a restart continues by itself once, if the restart
	// did not take longer than this. Later the owner decides.
	continueWindow = 30 * time.Minute

	continuingNotice = "Your agent restarted mid-reply — it's picking up where it left off."
)

var (
	errStopped     = errors.New("stopped")
	errChatsClosed = errors.New("This agent is stopping. Try again in a moment.")
	errNoResume    = errors.New("There is no unfinished reply to continue.")
	errBadChoice   = errors.New("Choose a model and an effort from the list.")
)

type turnResult struct {
	text  string
	files []chatFile
	err   error
}

type chats struct {
	s   *server
	ctx context.Context // ends when the agent stops
	end context.CancelCauseFunc

	mu      sync.Mutex
	store   *chatStore
	running map[string]*turn                // by chat
	callers map[string]chan turnResult      // by turn: channels and routines waiting for the reply
	askers  map[string]func(string, prompt) // by turn: how to reach the owner in the channel they wrote from
	closed  bool
	passed  []time.Time // when this agent lately set off another turn
	workers sync.WaitGroup
}

// newChats keeps chats in memory. Only a chat folder can fail.
func newChats(s *server, dir string) *chats {
	c, err := openChats(s, dir)
	if err != nil {
		panic(err)
	}
	return c
}

func openChats(s *server, dir string) (*chats, error) {
	store, err := openChatStore(dir)
	if err != nil {
		return nil, fmt.Errorf("chats: %w", err)
	}
	c := &chats{s: s, store: store, running: map[string]*turn{}, callers: map[string]chan turnResult{}, askers: map[string]func(string, prompt){}}
	c.ctx, c.end = context.WithCancelCause(context.Background())
	return c, nil
}

// close keeps running turns on disk for the next start. It does not stop
// what the agent is doing: the gateway finishes what it can.
func (c *chats) close() {
	c.letGo()
	c.workers.Wait()
}

func (c *chats) letGo() {
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	c.end(errClosing)
}

// halt stops every reply and starts no more. It reports whether the agent
// came to rest in time. Queued messages stay, in case it is let go on.
func (c *chats) halt(ctx context.Context) bool {
	for {
		c.mu.Lock()
		c.closed = true
		idle := len(c.running) == 0
		for _, t := range c.running {
			t.stop()
		}
		c.mu.Unlock()
		if idle || !pause(ctx, 50*time.Millisecond) {
			return idle
		}
	}
}

// goOn undoes halt and starts what was queued.
func (c *chats) goOn() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.ctx.Err() != nil {
		return
	}
	c.closed = false
	for _, rec := range c.store.list() {
		if c.running[rec.ID] == nil {
			c.next(rec)
		}
	}
}

// summary is the chat as every list shows it. Caller holds mu.
func (c *chats) summary(rec *chatRecord) chatSummary {
	view := rec.chatSummary
	if t := c.running[rec.ID]; t != nil {
		view.Running, view.NeedsYou = true, t.needsYou()
	}
	return view
}

// changed tells every open page. Caller holds mu.
func (c *chats) changed(rec *chatRecord) {
	if c.s.events != nil {
		c.s.events.publish(struct {
			Agent string `json:"agent"`
			Type  string `json:"type"`
			chatSummary
		}{c.s.id, "chat", c.summary(rec)})
	}
}

// outgoing is one message on its way to the agent.
type outgoing struct {
	chat string
	queuedMessage
	steer  bool // stop the running reply and send this now
	resume bool // continue the last reply; there is no new message

	onlyExisting bool // fail rather than make a chat that is gone
	choice       *chatChoice

	source, key, title string // for a chat that does not exist yet
	told               string // and what the agent posted there by itself
	caller             chan turnResult
	ask                func(step string, p prompt) // nil when nobody there can answer
}

// send starts a turn, or queues it when the chat is busy. Sending the same
// turn ID again changes nothing, so a client may safely retry. Afterwards
// o.ID names the turn, also when it continues an earlier one.
func (c *chats) send(o *outgoing) (queued bool, err error) {
	greeting := ""
	if o.resume {
		greeting = c.s.greeting() // it may be the greeting that continues
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return false, errChatsClosed
	}
	rec := c.store.chats[o.chat]
	if rec == nil {
		if o.resume || o.onlyExisting || c.store.wasDeleted(o.chat) {
			return false, errNoChat
		}
		if o.source == "" {
			o.source = chatSourceWeb
		}
		rec = &chatRecord{chatSummary: chatSummary{ID: o.chat, Source: o.source, Title: o.title}, Key: o.key, Told: o.told}
		if o.title != "" {
			rec.Named = "user"
		}
		rec.Shared = o.Access != ""
		rec.OwnWords = rec.Shared
	}
	if err := rec.admit(&o.turnOptions); err != nil {
		return false, err
	}
	if err := c.store.load(rec); err != nil {
		return false, err
	}
	t := c.running[o.chat]
	if t != nil && t.saved.ID == o.ID {
		return false, nil
	}
	if slices.ContainsFunc(rec.Queue, func(q queuedMessage) bool { return q.ID == o.ID }) {
		return true, nil
	}
	if rec.has(o.ID) {
		return false, nil
	}
	before := *rec
	if o.choice != nil {
		choice, ok := o.choice.over(rec.choice())
		if !ok {
			return false, errBadChoice
		}
		rec.choose(choice)
	}
	if o.resume {
		if err := c.resumeLast(rec, o, greeting); err != nil {
			*rec = before
			return false, err
		}
		return false, nil
	}
	rec.Archived = false
	if !o.Background {
		rec.Draft, rec.Unread = "", false
		if rec.Source == "routine" {
			rec.Source = chatSourceWeb // From here it is a chat like any other.
		}
	}
	if t == nil {
		if err := c.begin(rec, o.queuedMessage, false); err != nil {
			*rec = before
			return false, err
		}
	} else {
		if o.steer {
			rec.Queue = jumpQueue(rec.Queue, o.queuedMessage)
		} else {
			rec.Queue = append(slices.Clone(rec.Queue), o.queuedMessage)
		}
		if err := c.store.save(rec); err != nil {
			*rec = before
			return false, err
		}
		if o.steer {
			t.stop()
		}
		c.changed(rec)
	}
	if o.caller != nil {
		c.callers[o.ID] = o.caller
	}
	if o.ask != nil {
		c.askers[o.ID] = o.ask
	}
	return t != nil, nil
}

// jumpQueue puts a message to send now before those that wait their turn, and
// behind any others to send now.
func jumpQueue(queue []queuedMessage, q queuedMessage) []queuedMessage {
	q.Now = true
	at := 0
	for at < len(queue) && queue[at].Now {
		at++
	}
	return slices.Insert(slices.Clone(queue), at, q)
}

// resumeLast continues a reply that was cut off, or asks again after one
// that failed. Caller holds mu.
func (c *chats) resumeLast(rec *chatRecord, o *outgoing, greeting string) error {
	if c.running[rec.ID] != nil {
		return errNoResume
	}
	msgs, _, err := c.store.page(rec.ID, "", chatPage)
	if err != nil {
		return err
	}
	var user, reply *chatMessage
	for i := range msgs {
		switch msgs[i].Role {
		case "user":
			user, reply = &msgs[i], nil
		case "assistant":
			reply = &msgs[i]
		}
	}
	if user == nil && reply != nil && rec.Greeting != "" {
		user = &chatMessage{ID: rec.Greeting, Text: greeting}
		o.Greeting = true
	}
	if user == nil || (reply != nil && reply.Error == nil && !reply.Stopped) {
		return errNoResume
	}
	if g := rec.Goal; g != nil && g.State == goalActive && g.Used > 0 {
		q := goalTurn(g, o.turnOptions)
		q.Tries, q.Since = o.Tries, o.Since
		o.ID = q.ID
		return c.begin(rec, q, false)
	}
	o.ID = user.ID
	q := queuedMessage{ID: user.ID, Text: user.Text, Files: user.Files, At: nowMs(), turnOptions: o.turnOptions}
	q.From, q.Access = user.From, cmp.Or(user.Access, q.Access)
	return c.begin(rec, q, true)
}

// begin saves the turn, then the message, then starts work. A crash at any
// point leaves enough to finish the job. Caller holds mu.
func (c *chats) begin(rec *chatRecord, q queuedMessage, continues bool) error {
	// An earlier reply that is not saved yet goes first. Its turn is its
	// only trace on disk.
	if err := c.store.add(rec); err != nil {
		return err
	}
	rec.mixes(&q.turnOptions)
	message := chatMessage{ID: q.ID, Role: "user", At: q.At, Text: q.Text, Files: q.Files, From: q.From, Access: q.Access}
	if q.Background && rec.Source == "routine" {
		message.Routine = rec.Title
	}
	hidden := continues || q.hidden()
	if !hidden {
		rec.seen(message)
	}
	if !continues {
		rec.heed(q)
	}
	rec.endWait()
	rec.UpdatedAt = nowMs()
	rec.Turn = &savedTurn{queuedMessage: q, Reply: newUUID(), Started: rec.UpdatedAt, Continues: continues}
	if err := c.store.save(rec); err != nil {
		rec.Turn = nil
		return err
	}
	fresh := c.store.chats[rec.ID] == nil
	c.store.chats[rec.ID] = rec
	if !hidden {
		if err := c.store.add(rec, message); err != nil {
			rec.Turn = nil
			if fresh {
				c.store.drop(rec.ID)
				return err
			}
			return errors.Join(err, c.store.save(rec))
		}
	}
	if !q.Greeting {
		c.s.notNew()
	}
	c.launch(rec, newTurn(c, rec, nil), false)
	return nil
}

func (c *chats) launch(rec *chatRecord, t *turn, recovered bool) {
	c.running[rec.ID] = t
	c.workers.Add(1)
	go c.work(t, recovered)
	c.changed(rec)
}

// next starts the first queued message. Caller holds mu.
func (c *chats) next(rec *chatRecord) bool {
	if len(rec.Queue) == 0 || c.closed {
		return false
	}
	q := rec.Queue[0]
	rec.Queue = slices.Clone(rec.Queue[1:])
	if err := c.begin(rec, q, false); err != nil {
		log.Printf("chats: could not start a queued message (%T)", err)
		rec.Queue = slices.Insert(rec.Queue, 0, q)
		return false
	}
	return true
}

func (c *chats) work(t *turn, recovered bool) {
	defer c.workers.Done()
	ctx, cancel := context.WithTimeout(t.ctx, c.s.turnTimeout)
	defer cancel()
	saved := make(chan struct{})
	quit := make(chan struct{})
	go func() {
		defer close(saved)
		tick := time.NewTicker(checkpointEvery)
		defer tick.Stop()
		for {
			select {
			case <-tick.C:
				t.checkpoint()
			case <-quit:
				return
			}
		}
	}()
	end := c.guarded(func() event { return c.ask(ctx, t, recovered) })
	close(quit)
	<-saved
	if errors.Is(context.Cause(t.ctx), errClosing) && !t.wasStopped() {
		t.checkpoint()
		t.finish(nil, nil)
		return
	}
	if ctx.Err() == context.DeadlineExceeded && end.Type != "done" {
		end = appError("timeout", "This reply ran for two hours, so your agent stopped. Send a message to carry on.")
	}
	end = c.guarded(func() event { t.close(end.Type == "done"); return end })
	c.finish(t, c.s.ownGateway(end))
}

// guarded keeps a mistake in one reply from ending the app for every agent.
// The reply fails instead, and is not tried again by itself.
func (c *chats) guarded(fn func() event) (end event) {
	defer func() {
		if p := recover(); p != nil {
			log.Printf("chats: a reply failed: %v\n%s", p, debug.Stack())
			end = appError("failed", "Something went wrong in Azaris, so this reply ended early. Send your message again.")
		}
	}()
	return fn()
}

// ask runs the turn and returns how it ended.
func (c *chats) ask(ctx context.Context, t *turn, recovered bool) event {
	stream := t.stream()
	if recovered {
		stream.resume = t.saved.Run
		if stream.resume == "" && (t.saved.Background || time.Since(t.lastSeen()) > continueWindow) {
			return evInterrupted
		}
	}
	m, managed := c.s.backend.(*managedRuntime)
	if managed && !m.configured() {
		return appError("provider_missing", msgNotSetUp)
	}
	if managed && m.isOff() {
		return appError("agent_stopped", "Your agent is stopped. Start it to send messages.")
	}
	ctx = context.WithValue(ctx, turnAccessKey{}, t.saved.Access)
	if t.saved.Access != "" && managed && !toolTiers() {
		return appError("failed", msgNoTiers)
	}
	message := t.saved.fromNote() + t.saved.Text
	if t.saved.Continues {
		// The cut may have come before the agent saved the message.
		message = limitText(message, 4000)
		ctx = context.WithValue(ctx, turnNoteKey{}, continueNote)
	} else if t.cut {
		note := stoppedNote
		if t.saved.Voice {
			note = spokeOverNote
		}
		ctx = context.WithValue(ctx, turnNoteKey{}, note)
	} else if t.told != "" {
		ctx = context.WithValue(ctx, turnNoteKey{}, toldNote(t.told, t.saved.Access != ""))
	}
	images, note := c.s.describeFiles(ctx, t.saved.Files)
	stream.images = images
	ctx = context.WithValue(ctx, activityKey{}, stream)
	ctx = context.WithValue(ctx, fileNoteKey{}, note)
	ctx = context.WithValue(ctx, attachmentKey{}, documentIDs(t.saved.Files))
	choice, retry := t.choice, false
	if t.saved.Voice && managed {
		choice = m.spokenChoice(t.choice, c.s.agents.voice.prefsOf(c.s.id))
		retry = choice != m.allowedChoice(t.choice)
	}
	if managed {
		if !m.beginTurn(ctx, readyWait) {
			if ctx.Err() != nil {
				return evInterrupted
			}
			return evUnreachable
		}
		defer m.endTurn()
	}
	answer := func(choice turnChoice) event {
		ctx := context.WithValue(ctx, turnChoiceKey{}, choice)
		t.setModel(c.s.modelFor(choice))
		if t.saved.hidden() {
			return fileBackend{c.s.backend}.Reply(ctx, t.chat, message, t.write)
		}
		return c.s.reply(ctx, t.chat, message, t.write)
	}
	end := answer(choice)
	if retry && asOwn(end) && ctx.Err() == nil && t.blank() {
		stream.key, stream.resume = newUUID(), ""
		end = answer(t.choice)
	}
	return end
}

// blank reports whether nothing came of the reply yet.
func (t *turn) blank() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.reply.Text == "" && len(t.reply.Steps)+len(t.reply.Files) == 0
}

// stoppedNote precedes the message after a stopped reply. The agent kept the
// stopped message without an answer, and would otherwise answer both.
const stoppedNote = "[Note: the user stopped your previous response before it finished. Do not answer or continue that earlier request; respond only to the message below.]"

// spokeOverNote takes its place when the owner spoke over the agent: talking
// on doesn't take the earlier request back.
const spokeOverNote = "[Note: the user started talking before you had finished your previous reply, so they heard only part of it or nothing. If the message below goes on with their earlier one, answer both together. Otherwise respond only to the message below.]"

// continueNote asks the agent to pick up a reply that was cut off.
const continueNote = "[Note from Azaris: you were interrupted while answering the message below, so your reply was cut off. Check what you already did before repeating any action, then pick up where you left off and finish. Mention the interruption in one short line at most.]"

// turnNoteKey carries either note to the model. It stays apart from the
// message, which commands, documents and memory read as the owner's words.
type turnNoteKey struct{}

// finish saves the reply and starts what comes next.
func (c *chats) finish(t *turn, end event) {
	c.mu.Lock()
	defer c.mu.Unlock()
	rec := c.store.chats[t.chat]
	if rec == nil || rec.Turn == nil || rec.Turn.Reply != t.saved.Reply { // deleted meanwhile
		if c.running[t.chat] == t {
			delete(c.running, t.chat)
		}
		c.store.saveReply(t.chat, nil, false)
		t.finish(nil, nil)
		c.tell(t.saved.ID, turnResult{err: errStopped})
		return
	}
	stopped := t.wasStopped()
	m := t.result(end, stopped)
	caller := c.callers[t.saved.ID]
	again := end.Type == "interrupted" && !stopped && rec.Turn.Run != "" && !t.saved.Continues &&
		(!t.saved.Background || caller != nil) && time.Since(t.lastSeen()) < continueWindow && !c.closed
	whole := m
	var save []chatMessage
	waits := false
	if again {
		m.Error = nil
		if m.Text != "" || len(m.Steps)+len(m.Files) > 0 {
			save = append(save, m)
		}
		save = append(save, chatMessage{ID: newUUID(), Role: "note", At: nowMs(), Text: continuingNotice})
	} else if waits = !stopped && c.waitForLimit(rec, t, m.Error); waits && t.saved.Tries > 0 && m.Text == "" && len(m.Steps)+len(m.Files) == 0 {
		// The refusal is in the chat already.
	} else {
		if t.saved.Tries > 0 && !waits {
			save = append(save, chatMessage{ID: newUUID(), Role: "note", At: t.saved.Started, Text: limitResetNotice})
		}
		save = append(save, m)
	}
	delete(c.running, t.chat)
	if end.Type == "done" && rec.Told == t.told {
		rec.Told = ""
	}
	if err := c.store.add(rec, save...); err != nil {
		log.Printf("chats: could not save a reply (%T)", err)
		// Keep it, and the turn that points at its copy on disk, until
		// there is room again.
		c.store.saveReply(rec.ID, &whole, true)
		rec.unsaved = []chatMessage{whole}
		again, m = false, whole
		m.Error = explainError("storage is full")
		rec.endWait()
	} else {
		c.store.saveReply(rec.ID, nil, false)
		rec.Turn = nil
	}
	rec.Cut = stopped
	if len(save) > 0 {
		rec.seen(m)
	}
	var toward queuedMessage
	more := false
	if end.Type == "done" && !stopped && m.Error == nil {
		toward, more = rec.weigh(t.mark, t.need, t.saved.turnOptions)
		if learnable(rec, t.saved) {
			c.s.agents.learned.hear(heardTurn{Agent: c.s.id, Chat: t.chat, At: t.saved.At, Said: t.saved.Text, Reply: m.Text})
		}
	}
	// Of a goal's replies only the last one is news.
	rec.Unread = rec.Unread || !stopped && !more && len(save) > 0
	started := false
	if again {
		if err := c.begin(rec, t.saved.queuedMessage, true); err != nil {
			log.Printf("chats: could not continue a reply (%T)", err)
		} else {
			started = true
		}
	}
	if t.saved.Greeting && (stopped || end.Type == "done") {
		c.s.notNew()
	}
	if !again {
		c.tell(t.saved.ID, resultOf(m))
		if more && !c.closed {
			if err := c.begin(rec, toward, false); err != nil {
				log.Printf("chats: could not go on with a goal (%T)", err)
				rec.Goal, rec.Unread = rec.Goal.in(goalEnded, ""), true
			} else {
				started = true
			}
		}
		started = started || c.next(rec)
	}
	if !started {
		if err := c.store.save(rec); err != nil {
			log.Printf("chats: could not save a chat (%T)", err)
		}
		c.changed(rec)
	}
	if end.Type == "done" && !stopped && rec.Named == "" && !t.saved.hidden() {
		c.name(rec.ID, t.saved.Text)
	}
	t.finish(&m, map[string]any{"next": started})
	if t.saved.From == reviewName {
		go c.s.settleReviews()
	}
}

// tell gives a waiting channel or routine its reply. Caller holds mu.
func (c *chats) tell(turn string, r turnResult) {
	delete(c.askers, turn)
	if caller := c.callers[turn]; caller != nil {
		delete(c.callers, turn)
		caller <- r
	}
}

func resultOf(m chatMessage) turnResult {
	switch {
	case m.Error != nil:
		return turnResult{m.Text, m.Files, errors.New(strings.TrimSpace(m.Error.Message + " " + m.Error.Fix))}
	case m.Stopped:
		return turnResult{m.Text, m.Files, errStopped}
	}
	return turnResult{m.Text, m.Files, nil}
}

// name replaces the first message with the agent's own short title, once,
// and never over a name the owner typed.
func (c *chats) name(chat, sent string) {
	b, ok := c.s.backend.(titler)
	if !ok || c.closed {
		return
	}
	c.workers.Add(1)
	go func() {
		defer c.workers.Done()
		title, ok := cleanTitle(b.Title(c.ctx, chat, sent))
		if !ok {
			return
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		rec := c.store.chats[chat]
		if rec == nil || rec.Named != "" {
			return
		}
		rec.Title, rec.Named = title, "agent"
		if err := c.store.save(rec); err != nil {
			rec.Named = ""
			return
		}
		c.changed(rec)
	}()
}

// cleanTitle takes off what models add around a name.
func cleanTitle(raw string) (string, bool) {
	title, _, _ := strings.Cut(strings.TrimSpace(raw), "\n")
	for _, lead := range []string{"Title:", "title:", "Name:", "name:"} {
		title = strings.TrimSpace(strings.TrimPrefix(title, lead))
	}
	title = strings.Trim(title, "\"'“”‘’`*")
	title = strings.TrimRight(title, ".。!！:;,")
	words := strings.Fields(title)
	if len(words) == 0 || len(words) > 12 {
		return "", false
	}
	return strings.TrimSpace(limitText(strings.Join(words, " "), 80)), true
}

// recover picks up what the last run of the app left behind.
func (c *chats) recover() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, rec := range c.store.list() {
		if rec.Turn == nil && rec.Wait != nil {
			c.watchLimit(rec)
		}
		if rec.Turn == nil && len(rec.Queue) == 0 {
			continue
		}
		if err := c.store.load(rec); err != nil {
			log.Printf("chats: could not read a chat (%T)", err)
			continue
		}
		c.dropCallers(rec)
		if saved := rec.Turn; saved != nil && !rec.has(saved.Reply) {
			if !saved.Continues && !saved.hidden() && !rec.has(saved.ID) {
				m := chatMessage{ID: saved.ID, Role: "user", At: saved.At, Text: saved.Text, Files: saved.Files, From: saved.From, Access: saved.Access}
				if err := c.store.add(rec, m); err != nil {
					log.Printf("chats: could not save a message (%T)", err)
					continue
				}
			}
			var partial *chatMessage
			m, whole, ok := c.store.savedReply(rec.ID)
			if ok && m.ID == saved.Reply {
				partial = &m
			}
			if partial == nil || !whole {
				c.launch(rec, newTurn(c, rec, partial), true)
				continue
			}
			if err := c.store.add(rec, m); err != nil {
				log.Printf("chats: could not save a reply (%T)", err)
				rec.unsaved = []chatMessage{m}
				continue
			}
		}
		rec.Turn = nil
		if !c.next(rec) {
			c.store.save(rec)
		}
	}
}

// dropCallers answers queued channel messages and routine runs whose caller
// is gone. Running them now would reply to nobody.
func (c *chats) dropCallers(rec *chatRecord) {
	keep := rec.Queue[:0:0]
	for _, q := range rec.Queue {
		if !q.Background {
			keep = append(keep, q)
			continue
		}
		c.store.add(rec, chatMessage{ID: q.ID, Role: "user", At: q.At, Text: q.Text, From: q.From, Access: q.Access},
			chatMessage{ID: newUUID(), Role: "assistant", At: nowMs(), Error: interruptedError()})
	}
	rec.Queue = keep
}

func interruptedError() *chatError { return &chatError{Code: "interrupted", Message: msgInterrupted} }

// converse sends a message from a channel or a routine and waits for the
// reply. Each key keeps one chat, so a conversation remembers what came before.
func (c *chats) converse(ctx context.Context, source, key, title, text string) (string, error) {
	return c.converseAs(ctx, source, key, title, text, turnOptions{Background: true, NoSuggestions: true})
}

func (c *chats) converseAs(ctx context.Context, source, key, title, text string, options turnOptions) (string, error) {
	chat := cmp.Or(c.keyed(source, key), newUUID())
	reply, id := make(chan turnResult, 1), newUUID()
	if note, ok := ctx.Value(chatNoteKey{}).(func(string)); ok {
		note(chat)
	}
	if _, err := c.send(&outgoing{
		chat: chat, source: source, key: key, title: title, caller: reply,
		queuedMessage: queuedMessage{ID: id, Text: text, At: nowMs(), turnOptions: options},
	}); err != nil {
		return "", err
	}
	select {
	case r := <-reply:
		if r.err == nil && r.text == "" && len(r.files) > 0 {
			return "I made " + r.files[0].Name + ". Open this chat in Azaris to get it.", nil
		}
		return r.text, r.err
	case <-ctx.Done():
		c.cancel(chat, id)
		return "", ctx.Err()
	case <-c.ctx.Done():
		return "", errChatsClosed
	}
}

// chatNoteKey lets a caller learn which chat holds its conversation.
type chatNoteKey struct{}

// cancel stops one turn or takes it off the queue.
func (c *chats) cancel(chat, id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.callers, id)
	delete(c.askers, id)
	if c.ctx.Err() != nil {
		return
	}
	if t := c.running[chat]; t != nil && t.saved.ID == id {
		t.stop()
		return
	}
	if rec := c.store.chats[chat]; rec != nil {
		rec.Queue = slices.DeleteFunc(slices.Clone(rec.Queue), func(q queuedMessage) bool { return q.ID == id })
		c.store.save(rec)
		c.changed(rec)
	}
}

// --- one running reply ---

type turn struct {
	c      *chats
	chat   string
	choice turnChoice
	ctx    context.Context
	cancel context.CancelCauseFunc

	mu      sync.Mutex
	saved   savedTurn
	source  string
	stopped bool
	cut     bool      // the reply before this one was stopped
	told    string    // what the owner was sent here since the last reply
	heard   time.Time // last sign of life
	reply   chatMessage
	block   suggestionFilter
	media   mediaFilter
	marks   []stepMark        // beside reply.Steps
	calls   map[string]int    // tool call → step
	musing  int               // the thought that is still coming in: its step + 1
	summing int               // and the summary of a long chat
	plan    int               // the agent's task list: its step + 1
	asks    map[string]string // the agent's prompt ID → step ID
	sent    map[string]string // step ID → the answer on its way to the agent
	units   int               // length of the text in UTF-16 units
	segment stepMark          // where the text since the last tool call begins
	since   time.Time         // when that stretch began
	spoke   time.Time         // and when its first word came
	epoch   int               // counts replays from the start
	dirty   bool              // not saved yet
	changed chan struct{}
	over    bool
	last    []any          // closing events
	aimed   bool           // the agent was told of the chat's goal
	mark    string         // what the reply said about the chat's goal
	need    string         // and what it needs from the owner for it
	helpers map[string]int // a helper's own ID → step
	done    chan struct{}  // closed when nothing more is written
}

// stepMark says where a step sits in the text and when it last changed.
type stepMark struct {
	units, bytes, version int
}

func newTurn(c *chats, rec *chatRecord, partial *chatMessage) *turn {
	t := &turn{c: c, chat: rec.ID, source: rec.Source, saved: *rec.Turn, cut: rec.Cut, told: rec.Told, heard: time.UnixMilli(rec.Turn.Started), since: time.Now(),
		choice: rec.choice(), done: make(chan struct{}),
		reply: chatMessage{ID: rec.Turn.Reply, Role: "assistant", At: nowMs()},
		calls: map[string]int{}, helpers: map[string]int{}, asks: map[string]string{}, sent: map[string]string{}, changed: make(chan struct{})}
	t.ctx, t.cancel = context.WithCancelCause(c.ctx)
	if partial != nil {
		t.reply = *partial
		t.heard = time.UnixMilli(max(rec.Turn.Started, partial.At))
		t.reply.At = rec.Turn.Started
		for i := range t.reply.Steps {
			st := &t.reply.Steps[i]
			t.marks = append(t.marks, stepMark{units: st.Pos, bytes: byteOffset(t.reply.Text, st.Pos), version: 1})
			if st.Status == "running" || st.Status == "pending" {
				st.Status = "failed"
			}
			if st.Kind == "plan" {
				t.plan = i + 1
			}
		}
		t.units = utf16Len(t.reply.Text)
		t.segment = stepMark{units: t.units, bytes: len(t.reply.Text)}
	}
	return t
}

func utf16Len(s string) (n int) {
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

func byteOffset(s string, units int) int {
	for i, r := range s {
		if units <= 0 {
			return i
		}
		units -= max(1, utf16.RuneLen(r))
	}
	return len(s)
}

func (t *turn) stop() {
	t.mu.Lock()
	t.stopped = true
	t.mu.Unlock()
	t.cancel(errStopped)
}

func (t *turn) wasStopped() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.stopped
}

func (t *turn) lastSeen() time.Time {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.heard
}

func (t *turn) needsYou() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return slices.ContainsFunc(t.reply.Steps, func(s chatStep) bool { return s.Status == "pending" })
}

func (t *turn) setModel(model string) {
	t.mu.Lock()
	t.reply.Model = model
	t.mu.Unlock()
}

// touch wakes everyone who is watching. Caller holds mu.
func (t *turn) touch() {
	t.dirty, t.heard = true, time.Now()
	close(t.changed)
	t.changed = make(chan struct{})
}

// append adds visible text. Caller holds mu.
func (t *turn) append(text string) {
	if t.reply.Text == "" {
		text = strings.TrimLeft(text, " \t\r\n")
	}
	if text == "" {
		return
	}
	if t.spoke.IsZero() {
		t.spoke = time.Now()
	}
	t.reply.Text += text
	t.units += utf16Len(text)
	t.touch()
}

func (t *turn) write(delta string) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if err := t.ctx.Err(); err != nil {
		return err
	}
	t.summed()
	t.put(t.media.write(t.block.write(delta)))
	return nil
}

// put adds text, and files where the agent named one. Caller holds mu, which
// is free while a file is copied. Only the reply's own goroutine calls this.
func (t *turn) put(parts []mediaPart) {
	for _, part := range parts {
		if part.path == "" {
			t.append(part.text)
			continue
		}
		file, err := t.fetch(part.path)
		if err != nil {
			t.append(part.text)
			continue
		}
		t.reply.Files = append(t.reply.Files, file)
		t.touch()
	}
}

// fetch copies a file the agent named, with mu let go meanwhile.
func (t *turn) fetch(path string) (chatFile, error) {
	t.mu.Unlock()
	defer t.mu.Lock()
	if !atComputer(t.saved.Access) {
		return chatFile{}, errNoFile
	}
	return t.c.s.deliver(t.ctx, t.chat, path)
}

// close lets go of the last line, which may name a file. A cut-off reply may
// end halfway through the name, so there a missing file is no news.
func (t *turn) close(whole bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	parts := t.media.flush()
	for i := range parts {
		if parts[i].path != "" && !whole {
			parts[i].text = ""
		}
	}
	t.put(parts)
}

// step adds a step at a place in the text. Caller holds mu.
func (t *turn) step(st chatStep, at stepMark) int {
	st.ID, st.At, st.Pos = cmp.Or(st.ID, newUUID()), nowMs(), at.units
	at.version = 1
	t.reply.Steps, t.marks = append(t.reply.Steps, st), append(t.marks, at)
	t.touch()
	return len(t.marks) - 1
}

// here is where the text leaves off. A tool call ends the line before it.
func (t *turn) here() stepMark {
	t.put(t.media.write(t.block.flush()))
	t.put(t.media.flush())
	return stepMark{units: t.units, bytes: len(t.reply.Text)}
}

// update changes a step. Caller holds mu.
func (t *turn) update(i int, change func(*chatStep)) {
	change(&t.reply.Steps[i])
	t.marks[i].version++
	t.touch()
}

func (t *turn) find(step string) int {
	return slices.IndexFunc(t.reply.Steps, func(s chatStep) bool { return s.ID == step })
}

// stream is how the backend reports everything but text.
func (t *turn) stream() *activityStream {
	s := &activityStream{background: t.saved.Background, instructions: t.c.s.instructions(t.chat, t.source, t.saved.turnOptions), key: t.saved.Reply}
	aimed := t.c.s.goalNote(t.chat, t.saved.turnOptions) != ""
	t.mu.Lock()
	t.aimed = aimed
	t.mu.Unlock()
	s.partial = t.reply.Text
	s.reset = func() {
		t.mu.Lock()
		defer t.mu.Unlock()
		t.reply.Text, t.reply.Steps, t.reply.Files = "", nil, nil
		t.marks, t.units, t.segment, t.musing, t.summing, t.plan = nil, 0, stepMark{}, 0, 0, 0
		t.epoch++
		t.touch()
	}
	s.started = func(run string) error {
		t.mu.Lock()
		t.saved.Run = run
		t.mu.Unlock()
		t.c.mu.Lock()
		defer t.c.mu.Unlock()
		rec := t.c.store.chats[t.chat]
		if rec == nil || rec.Turn == nil || rec.Turn.Reply != t.saved.Reply {
			return errStopped
		}
		rec.Turn.Run = run
		return t.c.store.save(rec)
	}
	s.thought = func(text string) {
		t.mu.Lock()
		defer t.mu.Unlock()
		until := t.spoke
		if until.IsZero() {
			until = time.Now()
		}
		whole := chatStep{Kind: "thinking", Label: thoughtLabel(text), Detail: limitText(text, 20000), Status: "done", Ms: until.Sub(t.since).Milliseconds()}
		if t.musing == 0 {
			t.step(whole, t.segment)
			return
		}
		t.update(t.musing-1, func(st *chatStep) {
			st.Label, st.Detail, st.Status, st.Ms = whole.Label, whole.Detail, whole.Status, whole.Ms
		})
		t.musing = 0
	}
	s.musing = func(delta string) {
		t.mu.Lock()
		defer t.mu.Unlock()
		t.summed()
		if t.musing == 0 {
			if delta = strings.TrimLeft(delta, " \n"); delta != "" {
				t.musing = t.step(chatStep{Kind: "thinking", Label: thoughtLabel(delta), Detail: delta, Status: "running"}, t.segment) + 1
			}
			return
		}
		t.update(t.musing-1, func(st *chatStep) {
			st.Detail = limitText(st.Detail+delta, 20000)
			st.Label = thoughtLabel(st.Detail)
		})
	}
	s.summing = func(over bool) {
		t.mu.Lock()
		defer t.mu.Unlock()
		if t.summed(); !over {
			t.summing = t.step(chatStep{Kind: "tool", Tool: "long_chat", Label: summingUp, Detail: "It can take a minute or two. No need to resend your message.", Status: "running"}, t.here()) + 1
		}
	}
	s.tool = func(id, name, preview string) {
		t.mu.Lock()
		defer t.mu.Unlock()
		if i, open := t.calls[id]; open {
			t.update(i, func(st *chatStep) { st.Detail = cmp.Or(toolDetail(name, preview), st.Detail) })
			return
		}
		if isPlumbing(name) {
			return
		}
		if t.summed(); t.musing > 0 { // the agent kept no transcript of this thought
			t.update(t.musing-1, func(st *chatStep) { st.settle("done") })
			t.musing = 0
		}
		at := t.here()
		t.calls[id] = t.step(chatStep{Kind: "tool", Tool: name, Label: toolLabel(name, preview), Detail: toolDetail(name, preview), Status: "running"}, at)
		t.segment, t.since, t.spoke = at, time.Now(), time.Time{}
	}
	s.result = func(id string, failed bool) {
		t.mu.Lock()
		defer t.mu.Unlock()
		i, open := t.calls[id]
		if !open {
			return
		}
		t.update(i, func(st *chatStep) { st.settle(map[bool]string{true: "failed", false: "done"}[failed]) })
		t.segment, t.since, t.spoke = t.here(), time.Now(), time.Time{}
	}
	s.plan = t.planned
	s.helper = t.help
	s.ask = t.request
	s.settle = t.withdraw
	return s
}

// planned keeps the agent's task list as one step, which changes in place.
func (t *turn) planned(items []planItem) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(items) == 0 && t.plan == 0 {
		return
	}
	plan, status := make([]planItem, 0, len(items)), "done"
	for _, item := range items {
		if item.Status != "completed" && item.Status != "cancelled" {
			status = "running"
		}
		plan = append(plan, planItem{limitText(strings.Join(strings.Fields(item.Text), " "), 300), item.Status})
	}
	if t.plan == 0 {
		t.plan = t.step(chatStep{Kind: "plan", Label: "Tasks", Status: status, Plan: plan}, t.here()) + 1
		return
	}
	t.update(t.plan-1, func(st *chatStep) { st.Plan, st.Status = plan, status })
}

// summed ends the summary of a long chat, whether or not the agent said so.
// Caller holds mu.
func (t *turn) summed() {
	if t.summing > 0 {
		t.update(t.summing-1, func(st *chatStep) { st.settle("done") })
		t.summing = 0
	}
}

// withdraw closes a request nobody waits on any more.
func (t *turn) withdraw(key string) {
	t.mu.Lock()
	step := t.asks[key]
	t.mu.Unlock()
	if step == "" || !t.c.s.prompts.remove(step) {
		return
	}
	t.answered(step, "")
}

func (st *chatStep) settle(status string) {
	if st.Status != "running" && st.Status != "pending" {
		return
	}
	st.Status = status
	st.Ms = nowMs() - st.At
	if st.Kind == "tool" && status == "done" {
		st.Label = doneLabel(st.Label)
	}
}

// thoughtLabel is a thought's own heading, or its first sentence.
func thoughtLabel(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	line = strings.TrimSpace(strings.Trim(strings.TrimSpace(line), "*#"))
	for i, r := range line {
		if (r == '.' || r == '!' || r == '?') && i+1 < len(line) && line[i+1] == ' ' {
			line = line[:i]
			break
		}
	}
	if len([]rune(line)) > 90 {
		line = strings.TrimSpace(limitText(line, 88)) + "…"
	}
	return line
}

const nobodyHere = "Nobody is here to answer right now. Use your best judgment, or ask in your reply."

// request shows the owner an approval or a question. In a channel or a
// routine nobody can press a button, so the agent is told at once: no to a
// risky command, and to use its judgment for a question.
func (t *turn) request(p prompt) {
	st := chatStep{Kind: "question", Label: p.label, Detail: p.detail, Choices: p.choices, Multi: p.multi, Status: "pending"}
	if p.approval {
		st.Kind = "approval"
		if st.Plain, st.Unclear = p.plain, p.open; p.plain == "" && p.detail != "" {
			clear := false
			st.Plain, clear = plainCommand(p.detail)
			st.Unclear = !clear
		}
	}
	if p.secret {
		st.Kind = "secret"
	}
	id, respond := newUUID(), p.respond
	p.respond = func(ctx context.Context, answer string) bool {
		shown := answer
		if p.secret && answer != "" {
			shown = "Saved"
		}
		t.sending(id, shown)
		if !respond(ctx, answer) {
			t.sending(id, "")
			return false
		}
		t.answered(id, shown)
		return true
	}
	ask := t.c.asker(t.saved.ID)
	inChannel := t.saved.Background && ask != nil && !p.secret
	nobody := t.saved.Background && !inChannel && !p.later
	t.mu.Lock()
	if t.asks[p.key] != "" {
		t.mu.Unlock()
		return
	}
	at := t.here()
	t.asks[p.key], st.ID = id, id
	if !nobody {
		t.c.s.prompts.add(id, p) // before anyone sees the question, so an answer finds it
	}
	t.step(st, at)
	t.mu.Unlock()
	if nobody {
		answer := nobodyHere
		if p.approval {
			answer = "deny"
		}
		t.c.workers.Add(1)
		go func() {
			defer t.c.workers.Done()
			ctx, cancel := context.WithTimeout(t.ctx, 12*time.Second)
			defer cancel()
			p.respond(ctx, answer)
		}()
		return
	}
	t.announce()
	if inChannel {
		go ask(id, p)
	}
}

func (t *turn) answered(step, answer string) {
	t.mu.Lock()
	if i := t.find(step); i >= 0 && t.reply.Steps[i].Status == "pending" {
		t.update(i, func(st *chatStep) {
			st.settle("answered")
			if st.Answer = answer; answer == "" {
				st.Status = "failed" // it stopped waiting
			}
		})
	}
	t.mu.Unlock()
	t.announce()
}

// sending notes an answer that is on its way. The agent can act on it and
// finish the reply before the answer is known to have arrived.
func (t *turn) sending(step, answer string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.sent[step] = answer
}

// announce refreshes the chat list, whose row says when a chat needs you.
func (t *turn) announce() {
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	if rec := t.c.store.chats[t.chat]; rec != nil {
		t.c.changed(rec)
	}
}

func (t *turn) checkpoint() {
	t.mu.Lock()
	if !t.dirty {
		t.mu.Unlock()
		return
	}
	t.dirty = false
	m := t.reply
	m.Steps = slices.Clone(m.Steps)
	m.At = t.heard.UnixMilli()
	t.mu.Unlock()
	if err := t.c.store.saveReply(t.chat, &m, false); err != nil {
		log.Printf("chats: could not save a running reply (%T)", err)
	}
}

// result is the reply as it is saved.
func (t *turn) result(end event, stopped bool) chatMessage {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, step := range t.asks {
		t.c.s.prompts.remove(step)
	}
	t.reply.Suggestions = nil
	if t.aimed && end.Type == "done" && !stopped && t.reply.Error == nil {
		t.reply.Text, t.mark, t.need = takeGoalMarker(t.reply.Text)
	}
	switch {
	case stopped:
		t.reply.Stopped = true
	case end.Type == "error":
		if t.reply.Error = end.Err; end.Err == nil {
			t.reply.Error = explainError(end.Message)
		}
	case end.Type != "done":
		t.reply.Error = interruptedError()
	case t.reply.Text == "" && len(t.reply.Files) == 0 && t.mark == "":
		t.reply.Error = &chatError{Code: "empty", Message: "Your agent finished without writing a reply.", Fix: "Send your message again."}
	default:
		if !t.saved.NoSuggestions {
			t.reply.Suggestions = t.block.items()
		}
	}
	status := "failed"
	if t.reply.Error == nil {
		status = "done"
	}
	for i := range t.reply.Steps {
		if s := t.reply.Steps[i].Status; s == "pending" {
			t.update(i, func(st *chatStep) {
				if st.Answer = t.sent[st.ID]; st.Answer != "" {
					st.settle("answered")
				} else {
					st.settle("failed")
				}
			})
		} else if s == "running" {
			t.update(i, func(st *chatStep) {
				if st.Kind == "helper" { // it never said how it ended
					st.settle("failed")
				} else {
					st.settle(status)
				}
			})
		}
	}
	t.reply.Text = strings.TrimRight(t.reply.Text, " \t\r\n")
	t.reply.At = nowMs()
	length := utf16Len(t.reply.Text)
	for i := range t.reply.Steps {
		t.reply.Steps[i].Pos = min(t.reply.Steps[i].Pos, length)
	}
	m := t.reply
	m.Steps = slices.Clone(m.Steps)
	return m
}

// finish closes every open stream. m is nil when the app is stopping or the
// chat is gone; a client then reconnects.
func (t *turn) finish(m *chatMessage, extra map[string]any) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if m != nil {
		t.last = append(t.last, map[string]any{"type": "message", "message": m})
		end := map[string]any{"type": "done"}
		if m.Error != nil {
			end = map[string]any{"type": "error", "error": m.Error}
		}
		for k, v := range extra {
			end[k] = v
		}
		t.last = append(t.last, end)
	}
	t.over = true
	t.touch()
	t.cancel(errStopped)
	close(t.done)
}

// watch sends the reply from its start and then as it is written.
func (t *turn) watch(ctx context.Context, out eventStream) {
	t.mu.Lock()
	epoch := t.epoch
	first := map[string]any{"type": "start", "turnId": t.saved.ID, "id": t.reply.ID, "at": t.saved.Started, "continues": t.saved.Continues}
	t.mu.Unlock()
	if !out.send(first) {
		return
	}
	sent, files := 0, 0
	versions := []int{}
	beat := time.NewTicker(eventKeepalive)
	defer beat.Stop()
	for {
		t.mu.Lock()
		var events []any
		if epoch != t.epoch {
			epoch, sent, files, versions = t.epoch, 0, 0, nil
			events = append(events, map[string]any{"type": "reset"})
		}
		text := func(to int) {
			if to = min(to, len(t.reply.Text)); to > sent {
				events = append(events, map[string]any{"type": "delta", "text": t.reply.Text[sent:to]})
				sent = to
			}
		}
		for i, st := range t.reply.Steps {
			if i >= len(versions) {
				versions = append(versions, 0)
			}
			if versions[i] != t.marks[i].version {
				text(t.marks[i].bytes)
				versions[i] = t.marks[i].version
				events = append(events, map[string]any{"type": "step", "step": st})
			}
		}
		text(len(t.reply.Text))
		for ; files < len(t.reply.Files); files++ {
			events = append(events, map[string]any{"type": "file", "file": t.reply.Files[files]})
		}
		if t.over {
			events = append(events, t.last...)
		}
		over, changed := t.over, t.changed
		t.mu.Unlock()
		for _, e := range events {
			if !out.send(e) {
				return
			}
		}
		if over {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-changed:
		case <-beat.C:
			if !out.write(": keepalive\n\n") {
				return
			}
		}
	}
}
