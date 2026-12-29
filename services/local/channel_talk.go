package main

// The one way a channel passes a message to the agent and the answer back.
// An adapter says who wrote what and where; this file knows the rest: which
// chat it belongs to, the commands, and approvals the owner answers there.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// channelMessage is one message somebody wrote in a channel.
type channelMessage struct {
	channel string
	key     string // the conversation: messages with the same one share a chat
	title   string // "" lets the agent name the chat
	group   bool   // several people write or read there
	access  string // see turn_access.go; "" is the owner, in private
	from    string // the writer's name, when it isn't the owner
	text    string
	quote   string // the message it replies to, or ""
	quoteID string // names that message when the agent wrote it, see chat_posts.go
	others  bool   // it holds words of somebody else: a quote of them, or a forward
	files   []channelFile
	at      time.Time // when it was written; zero when that is no news

	// In a group a "yes" may be meant for somebody else.
	place string // the channel it was written in
	loose bool   // conversations there have no thread of their own
	named bool   // it names the agent or answers it
	aside bool   // it answers another person

	typing func(context.Context) // shows that an answer is coming, until it ends
}

// channelFile is an attachment that is still on the channel's side.
type channelFile struct {
	name  string
	size  int64 // 0 when unknown
	voice bool
	open  func(context.Context) (io.ReadCloser, error)
}

// channelReply is what goes back: text, files, or something to answer.
type channelReply struct {
	text  string
	files []chatFile
	ask   *channelAsk
	sent  func(id string) // hears the ID of each message this became; may be nil
}

func (r channelReply) went(id string) {
	if r.sent != nil && id != "" {
		r.sent(id)
	}
}

// channelAsk is an approval or a question that waits for the owner.
type channelAsk struct {
	id       string
	approval bool
	multi    bool
	choices  []string
	unread   bool // the command didn't fit here, so it can't be approved here
	hinted   bool // the owner was told how to answer in a group
}

type channelPost func(context.Context, channelReply) error

// channelAgent is the agent as a channel sees it.
type channelAgent interface {
	// take gives a message its place in the conversation, and returns at once.
	// wait returns when everything it led to has been posted, or false when the
	// app stopped before that. It is nil when nothing follows.
	take(ctx context.Context, m channelMessage, post channelPost) (wait func() (answered bool))
	// known reports whether a conversation has a chat already.
	known(channel, key string) bool
	// answer passes on the owner's choice for a request. It reports false when
	// nobody waits for it any more.
	answer(ctx context.Context, id, answer string) bool
	open(file chatFile) (io.ReadCloser, error)
	name() string
}

// channelDesk is the channelAgent of a running agent.
type channelDesk struct {
	s      *server
	mu     sync.Mutex
	asked  map[string]*channelAsk // by conversation: the last thing the owner was asked there
	lines  map[string][]*ticket   // by conversation: messages on their way to the agent
	guests map[string]int         // conversations with other people that wait for an answer
	room   chan struct{}          // one for each of those
}

// ticket is a message's place in its conversation until the agent has it.
type ticket struct {
	place string
	ahead chan struct{} // closed when the message before it is with the agent
	past  chan struct{} // closed when this one is
	ctx   context.Context
	stop  context.CancelFunc
}

// guestsAtOnce is how many conversations with other people are answered at the
// same time. The owner never waits for them.
const guestsAtOnce = 32

func newChannelDesk(s *server) *channelDesk {
	return &channelDesk{s: s, asked: map[string]*channelAsk{}, lines: map[string][]*ticket{}, guests: map[string]int{}, room: make(chan struct{}, guestsAtOnce)}
}

func (m channelMessage) conversation() string { return m.channel + "\n" + m.key }

func (d *channelDesk) queue(ctx context.Context, place string) *ticket {
	t := &ticket{place: place, past: make(chan struct{})}
	t.ctx, t.stop = context.WithCancel(ctx)
	d.mu.Lock()
	defer d.mu.Unlock()
	if line := d.lines[place]; len(line) > 0 {
		t.ahead = line[len(line)-1].past
	}
	d.lines[place] = append(d.lines[place], t)
	return t
}

// leave lets the next message go. Calling it again changes nothing.
func (d *channelDesk) leave(t *ticket) {
	d.mu.Lock()
	defer d.mu.Unlock()
	line := d.lines[t.place]
	i := slices.Index(line, t)
	if i < 0 {
		return
	}
	if line = slices.Delete(line, i, i+1); len(line) == 0 {
		delete(d.lines, t.place)
	} else {
		d.lines[t.place] = line
	}
	close(t.past)
	t.stop()
}

// drop gives up on messages the agent doesn't have yet: the first, or all.
func (d *channelDesk) drop(place string, all bool) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	for i, t := range d.lines[place] {
		if i == 0 || all {
			t.stop()
		}
	}
	return len(d.lines[place]) > 0
}

// enter waits for room to answer somebody who isn't the owner. A conversation
// takes one place, however much is written in it.
func (d *channelDesk) enter(t *ticket) bool {
	d.mu.Lock()
	first := d.guests[t.place] == 0
	if !first {
		d.guests[t.place]++
	}
	d.mu.Unlock()
	if !first {
		return true
	}
	select {
	case d.room <- struct{}{}:
	case <-t.ctx.Done():
		return false
	}
	d.mu.Lock()
	d.guests[t.place]++
	d.mu.Unlock()
	return true
}

func (d *channelDesk) exit(place string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.guests[place]--; d.guests[place] == 0 {
		delete(d.guests, place)
		<-d.room
	}
}

const (
	channelTextLimit = 100_000 // characters of one message
	channelFileWait  = 2 * time.Minute
	channelFilesWait = 5 * time.Minute // all files of one message
	channelAskLimit  = 12_000          // characters of a command shown in a channel
	channelLate      = 10 * time.Minute

	saidFree        = "I'm here and free."
	saidStopped     = "I stopped working on this."
	saidInterrupted = "I was interrupted before I could answer you. Please send your message again."
	saidTrouble     = "I couldn't answer that just now. Try again in a little while."
	saidHelp        = `Just write to me like you would to anyone. I also know these:

/new starts a fresh conversation
/stop stops what I'm doing
/status says what I'm working on
/help shows this list`
)

func (d *channelDesk) name() string { return d.s.agentName() }

func (d *channelDesk) known(channel, key string) bool {
	return d.waiting(channelMessage{channel: channel, key: key}.conversation()) || d.s.chats.keyed(channel, key) != ""
}

func (d *channelDesk) open(file chatFile) (io.ReadCloser, error) {
	_, f, err := d.s.openFile(file.ID)
	if err != nil {
		return nil, err
	}
	return f, nil
}

func (d *channelDesk) answer(ctx context.Context, id, answer string) bool {
	status, _ := d.s.prompts.answer(ctx, id, answer)
	return status == 200
}

func (d *channelDesk) take(ctx context.Context, m channelMessage, post channelPost) func() bool {
	m.text = strings.TrimSpace(m.text)
	say := func(text string) func() bool {
		if text == "" {
			return nil
		}
		post := d.noted(m, post, func() bool { return true }) // Azaris' own words
		return func() bool { return over(ctx, postReply(ctx, m.channel, post, channelReply{text: text})) }
	}
	if !outsider(m.access) {
		if done, said := d.answered(ctx, m); done {
			return say(said)
		}
	}
	if m.access != accessCustomer && len(m.files) == 0 {
		if said, ok := d.command(m); ok {
			return say(said)
		}
	}
	if m.text == "" && len(m.files) == 0 {
		return nil
	}
	t := d.queue(ctx, m.conversation())
	w := &pending{d: d, m: m, t: t}
	w.post = d.noted(m, post, func() bool { return w.said != "" || d.s.chats.onlyOwner(w.chat) })
	if outsider(m.access) || len(m.files) > 0 || t.ahead != nil {
		return func() bool { return w.start(ctx) && w.finish(ctx) }
	}
	// Nothing to wait for: a /stop sent right after finds it running.
	ok := w.start(ctx)
	return func() bool { return ok && w.finish(ctx) }
}

// quotesOthers reports whether a message holds words of somebody else. What
// the agent wrote counts too, unless only the owner had written in the chat it
// comes from: it may repeat what a guest asked for.
func (d *channelDesk) quotesOthers(m channelMessage) bool {
	return m.others || m.quoteID != "" && m.quote != "" && m.quote != saidInterrupted && !d.s.chats.ownPost(m.channel, m.quoteID)
}

// noted remembers a message the agent posts in a group, when clean says that
// it can only hold the owner's words and the agent's.
func (d *channelDesk) noted(m channelMessage, post channelPost, clean func() bool) channelPost {
	if !m.group {
		return post
	}
	return func(ctx context.Context, r channelReply) error {
		r.sent = func(id string) {
			if clean() {
				d.s.chats.keepPosts(m.channel, id)
			}
		}
		return post(ctx, r)
	}
}

// pending is a message from the moment it came to the end of its reply.
type pending struct {
	d        *channelDesk
	m        channelMessage
	post     channelPost
	t        *ticket
	chat, id string
	reply    chan turnResult
	said     string // instead of a reply
}

// start waits for its turn, gets the files and hands the message to the
// agent. It reports false when the app is stopping.
func (w *pending) start(ctx context.Context) bool {
	d, m, t := w.d, w.m, w.t
	defer d.leave(t)
	if t.ahead != nil {
		select {
		case <-t.ahead:
		case <-t.ctx.Done():
		}
	}
	entered := outsider(m.access) && t.ctx.Err() == nil && d.enter(t)
	give := func(said string) bool {
		if entered {
			d.exit(t.place)
		}
		w.said = said
		return ctx.Err() == nil
	}
	if t.ctx.Err() != nil {
		return give(saidStopped)
	}
	c := d.s.chats
	shared := m.access != ""
	chat := c.chatFor(m.channel, m.key, shared)
	fresh := chat == ""
	if fresh {
		chat = newUUID()
	}
	typing, still := context.WithCancel(t.ctx)
	if m.typing != nil && len(m.files) > 0 {
		go m.typing(typing)
	}
	files, trouble := d.fetch(t.ctx, chat, m.files)
	still()
	if t.ctx.Err() != nil {
		return give(saidStopped)
	}
	text := strings.TrimSpace(limitText(m.text, channelTextLimit) + trouble)
	if quote := quoted(m.quote); quote != "" && text != "" {
		text = `[In reply to: "` + quote + "\"]\n\n" + text
	}
	if late := time.Since(m.at); !m.at.IsZero() && late > channelLate {
		text = strings.TrimSpace("[Written " + ago(late) + ", and it only arrived now. Check that it still makes sense before you act on it.]\n\n" + text)
	}
	w.chat, w.id, w.reply = chat, newUUID(), make(chan turnResult, 1)
	o := &outgoing{chat: chat, source: m.channel, key: m.key, title: m.title, caller: w.reply,
		queuedMessage: queuedMessage{ID: w.id, Text: text, Files: files, At: nowMs(),
			turnOptions: turnOptions{Background: true, NoSuggestions: true, Access: m.access, From: m.from, Quotes: d.quotesOthers(m)}}}
	if fresh && m.group {
		o.told = c.toldAt(m.channel, m.place)
	}
	if !outsider(m.access) {
		o.ask = func(step string, p prompt) { d.ask(ctx, m, w.post, step, p) }
	}
	if _, err := c.send(o); err != nil {
		if errors.Is(err, errChatsClosed) {
			give("")
			return false
		}
		log.Printf("channels: a message could not start a reply (%T)", err)
		return give(saidTrouble)
	}
	return true
}

// finish posts the reply.
func (w *pending) finish(ctx context.Context) bool {
	m, c := w.m, w.d.s.chats
	if w.said != "" {
		return over(ctx, postReply(ctx, m.channel, w.post, channelReply{text: w.said}))
	}
	if outsider(m.access) {
		defer w.d.exit(w.t.place)
	}
	if m.typing != nil {
		typing, still := context.WithCancel(ctx)
		defer still()
		go m.typing(typing)
	}
	select {
	case r := <-w.reply:
		if ctx.Err() != nil || errors.Is(r.err, errChatsClosed) {
			return false
		}
		return over(ctx, postReply(ctx, m.channel, w.post, replyFor(m.access, r)))
	case <-ctx.Done():
		c.cancel(w.chat, w.id)
	case <-c.ctx.Done():
	}
	return false
}

// ago says how long since, the way people do.
func ago(d time.Duration) string {
	n, unit := int(d.Minutes()), "minute"
	if d >= 48*time.Hour {
		n, unit = int(d.Hours()/24), "day"
	} else if d >= 90*time.Minute {
		n, unit = int(d.Round(time.Hour).Hours()), "hour"
	}
	if n != 1 {
		unit += "s"
	}
	return strconv.Itoa(n) + " " + unit + " ago"
}

// quoted is somebody's words, short and on one line.
func quoted(text string) string {
	text = strings.Join(strings.Fields(strings.NewReplacer(`"`, "'", "[", "(", "]", ")").Replace(text)), " ")
	if short := limitText(text, 400); short != text {
		return short + "…"
	}
	return text
}

// replyFor is how a finished turn reads in a channel. Only the owner hears
// what went wrong.
func replyFor(access string, r turnResult) channelReply {
	reply := channelReply{text: strings.TrimSpace(r.text), files: r.files}
	switch {
	case errors.Is(r.err, errStopped):
		reply.text = strings.TrimSpace(reply.text + "\n\n" + saidStopped)
	case r.err != nil && outsider(access):
		return channelReply{text: saidTrouble}
	case r.err != nil:
		reply.text = strings.TrimSpace(reply.text + "\n\n" + r.err.Error())
	}
	return reply
}

// over reports whether a message needs nothing more: its answer went out, or
// couldn't for another reason than the app stopping.
func over(ctx context.Context, err error) bool { return err == nil || ctx.Err() == nil }

func postReply(ctx context.Context, channel string, post channelPost, r channelReply) error {
	if r.text == "" && len(r.files) == 0 {
		return nil
	}
	err := post(ctx, r)
	if err != nil && ctx.Err() == nil {
		log.Printf("channels: a reply could not be sent to %s (%T)", channel, err)
	}
	return err
}

// fetch copies attachments into the chat. trouble tells the agent about one
// it can't have, so it can say so.
func (d *channelDesk) fetch(ctx context.Context, chat string, files []channelFile) (kept []chatFile, trouble string) {
	ctx, cancel := context.WithTimeout(ctx, channelFilesWait)
	defer cancel()
	for i, f := range files {
		if i == maxAttachments {
			trouble += fmt.Sprintf("\n\n[%d more files were left out: a message can bring %d.]", len(files)-i, maxAttachments)
			break
		}
		file, err := d.fetchOne(ctx, chat, f)
		if err != nil {
			trouble += "\n\n[They also sent " + senderName(f.name) + ", which could not be opened: " + fileTrouble(f, err) + "]"
			continue
		}
		if f.voice {
			trouble += "\n\n[" + senderName(file.Name) + " is a voice note, and Azaris doesn't turn those into text. Unless one of your own tools can, say so and ask them to type it.]"
		}
		kept = append(kept, file)
	}
	return kept, trouble
}

func fileTrouble(f channelFile, err error) string {
	var plain plainError
	switch {
	case f.size > chatFileMax:
		return "files can be up to 25 MB."
	case errors.As(err, &plain):
		return string(plain)
	}
	return "the download failed."
}

func (d *channelDesk) fetchOne(ctx context.Context, chat string, f channelFile) (chatFile, error) {
	if f.size > chatFileMax || f.open == nil {
		return chatFile{}, errNoFile
	}
	ctx, cancel := context.WithTimeout(ctx, channelFileWait)
	defer cancel()
	body, err := f.open(ctx)
	if err != nil {
		return chatFile{}, err
	}
	defer body.Close()
	return d.s.keepFile(chat, f.name, "you", body, chatFileMax)
}

// --- commands ---

var channelCommands = []string{"/start", "/new", "/reset", "/stop", "/status", "/help"}

// command runs a word the agent never sees. Others may use them in their own
// conversation with the agent, never in a shared one.
func (d *channelDesk) command(m channelMessage) (said string, ok bool) {
	word, _, _ := strings.Cut(strings.ToLower(m.text), " ")
	word, _, _ = strings.Cut(word, "@") // Telegram adds the bot's name in groups
	if rest, bang := strings.CutPrefix(word, "!"); bang {
		word = "/" + rest // Slack keeps slashes to itself
	}
	if !slices.Contains(channelCommands, word) {
		return "", false
	}
	if m.access == accessGuest && m.group {
		return "Only my owner can do that here.", true
	}
	switch word {
	case "/start":
		return "Hi, it's " + d.name() + ". Write to me any time.", true
	case "/new", "/reset":
		d.drop(m.conversation(), true)
		d.s.chats.letGoOf(m.channel, m.key)
		return "Done. We're starting fresh. The conversation so far is still in Azaris.", true
	case "/stop":
		if d.s.chats.stopKeyed(m.channel, m.key) || d.drop(m.conversation(), false) {
			return "", true // what stops says so
		}
		return "I'm not working on anything here.", true
	case "/status":
		said := d.s.chats.statusOf(m.channel, m.key)
		if said == saidFree && d.waiting(m.conversation()) {
			said = "I'm still getting what you sent."
		}
		return said, true
	}
	return saidHelp, true
}

// waiting reports whether a message there isn't with the agent yet.
func (d *channelDesk) waiting(place string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.lines[place]) > 0
}

// letGoOf ends a conversation. Its chat stays, and the next message starts a
// new one.
func (c *chats) letGoOf(source, key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if rec := c.store.chats[c.keyedLocked(source, key)]; rec != nil {
		c.detach(rec)
	}
}

// chatFor is the chat a conversation goes on in, or "". A private chat with
// the owner and one with somebody else are never the same: when a person's
// part changed, their old chat stays behind.
func (c *chats) chatFor(source, key string, shared bool) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.chatForLocked(source, key, shared)
}

func (c *chats) chatForLocked(source, key string, shared bool) string {
	rec := c.store.chats[c.keyedLocked(source, key)]
	if rec == nil {
		return ""
	}
	if rec.Shared != shared {
		c.detach(rec)
		return ""
	}
	return rec.ID
}

// detach takes a chat out of its conversation. Caller holds mu.
func (c *chats) detach(rec *chatRecord) {
	if t := c.running[rec.ID]; t != nil {
		t.stop()
	}
	rec.Key = ""
	if err := c.store.save(rec); err != nil {
		log.Printf("chats: could not save a chat (%T)", err)
	}
	c.changed(rec)
}

func (c *chats) stopKeyed(source, key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := c.running[c.keyedLocked(source, key)]
	if t != nil {
		t.stop()
	}
	return t != nil
}

func (c *chats) statusOf(source, key string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	rec := c.store.chats[c.keyedLocked(source, key)]
	if rec == nil || c.running[rec.ID] == nil {
		return saidFree
	}
	t := c.running[rec.ID]
	said := "I've been working on your last message for " + roughly(time.Since(time.UnixMilli(t.saved.Started))) + "."
	if t.needsYou() {
		said = "I'm waiting for your answer."
	}
	switch n := len(rec.Queue); {
	case n == 1:
		said += " One more message is waiting."
	case n > 1:
		said += " " + strconv.Itoa(n) + " more messages are waiting."
	}
	return said
}

func roughly(d time.Duration) string {
	switch {
	case d < time.Minute:
		return "less than a minute"
	case d < 2*time.Minute:
		return "a minute"
	case d < time.Hour:
		return strconv.Itoa(int(d.Minutes())) + " minutes"
	}
	return "over an hour"
}

// keyed is the chat a conversation has, or "".
func (c *chats) keyed(source, key string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.keyedLocked(source, key)
}

func (c *chats) keyedLocked(source, key string) string {
	if key == "" {
		return ""
	}
	for _, rec := range c.store.chats {
		if rec.Source == source && rec.Key == key {
			return rec.ID
		}
	}
	return ""
}

// keyOf is the conversation a chat belongs to, or "".
func (c *chats) keyOf(chat string) string {
	if c == nil {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if rec := c.store.chats[chat]; rec != nil {
		return rec.Key
	}
	return ""
}

func (c *chats) asker(turn string) func(string, prompt) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.askers[turn]
}

// --- approvals and questions ---

// ask shows the owner a request in the channel they wrote from. They can
// answer it there or in the web app, whichever comes first.
func (d *channelDesk) ask(ctx context.Context, m channelMessage, post channelPost, step string, p prompt) {
	ask := &channelAsk{id: step, approval: p.approval, multi: p.multi, choices: p.choices}
	if ask.unread = p.approval && len([]rune(p.label+p.detail)) > channelAskLimit; ask.unread {
		ask.choices = slices.DeleteFunc(slices.Clone(p.choices), func(c string) bool { return c != "deny" })
	}
	place := m.conversation()
	d.mu.Lock()
	d.asked[place] = ask
	d.mu.Unlock()
	if postReply(ctx, m.channel, post, channelReply{text: askText(p, ask.unread, m.loose), ask: ask}) != nil {
		d.forget(place, ask) // nobody can say yes to what they didn't get to see
	}
}

// askText is a request in words. A command is shown whole, as it is, or not
// at all: yes runs every line of it.
func askText(p prompt, unread, loose bool) string {
	var b strings.Builder
	reply := "Reply "
	if loose {
		reply = "Reply to this message "
	}
	if !p.approval {
		b.WriteString(p.label)
		if p.detail != "" {
			b.WriteString("\n\n" + p.detail)
		}
		for i, choice := range p.choices {
			if i == 0 {
				b.WriteString("\n")
			}
			fmt.Fprintf(&b, "\n%d. %s", i+1, choice)
		}
		switch {
		case p.multi && len(p.choices) > 0:
			b.WriteString("\n\n" + reply + "with the numbers, like 1, 3, or in your own words.")
		case len(p.choices) > 0:
			b.WriteString("\n\n" + reply + "with a number, or in your own words.")
		case loose:
			b.WriteString("\n\n" + strings.TrimSpace(reply) + ".")
		}
		return b.String()
	}
	if unread {
		return "I need your OK first, for something that is too long to show here. Open this chat in Azaris to read it and answer. " + reply + "with no to stop it."
	}
	b.WriteString("I need your OK first.\n\n" + p.label)
	if p.detail != "" {
		b.WriteString("\n\n```\n" + strings.ReplaceAll(p.detail, "``", "`\u200b`") + "\n```")
	}
	b.WriteString("\n\n" + reply)
	if loose {
		b.WriteString("with ")
	}
	if slices.Contains(p.choices, "always") {
		b.WriteString("yes, no, or always to stop asking about this.")
	} else {
		b.WriteString("yes or no.")
	}
	return b.String()
}

// answered uses the owner's message as the answer to what the agent asked
// there last, if it still waits.
func (d *channelDesk) answered(ctx context.Context, m channelMessage) (done bool, said string) {
	place := m.conversation()
	d.mu.Lock()
	ask := d.asked[place]
	d.mu.Unlock()
	if ask == nil {
		return false, ""
	}
	if !d.s.prompts.waiting(ask.id) {
		d.forget(place, ask)
		return false, ""
	}
	word := strings.ToLower(strings.TrimSpace(m.text))
	if word == "/stop" || word == "!stop" || word == "/new" || word == "/status" || word == "/help" {
		return false, ""
	}
	if m.group && !m.named {
		if m.aside {
			return false, "" // said to somebody else
		}
		if m.loose {
			d.mu.Lock()
			hinted := ask.hinted
			ask.hinted = true
			d.mu.Unlock()
			if hinted {
				return false, ""
			}
			return true, "I'm still waiting for an answer from you. If that was it, send it as a reply to my question."
		}
	}
	answer := ask.read(m.text)
	if ask.unread && answer == "" {
		return true, "That is too long to approve here. Open this chat in Azaris to read it first, or send no."
	}
	if answer == "" {
		return true, "I'm waiting for your yes or no first. Or send /stop."
	}
	if !d.answer(ctx, ask.id, answer) {
		return true, "That is no longer waiting for an answer."
	}
	d.forget(place, ask)
	return true, ""
}

func (d *channelDesk) forget(place string, ask *channelAsk) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.asked[place] == ask {
		delete(d.asked, place)
	}
}

var (
	yesWords = []string{"yes", "y", "ok", "okay", "yep", "yeah", "sure", "go", "go ahead", "do it", "approve", "approved", "allow", "/approve", "once", "yes please", "👍"}
	noWords  = []string{"no", "n", "nope", "deny", "denied", "don't", "dont", "do not", "stop", "refuse", "/deny", "no thanks", "👎"}
)

// read is the choice a message makes, or "" when it makes none.
func (a *channelAsk) read(text string) string {
	text = strings.TrimSpace(text)
	word := strings.ToLower(strings.Trim(strings.ReplaceAll(text, "’", "'"), " .!"))
	if a.approval {
		pick := ""
		switch {
		case slices.Contains(yesWords, word):
			pick = "once"
		case word == "always" || word == "/approve always":
			pick = "always"
		case slices.Contains(noWords, word):
			pick = "deny"
		}
		if !slices.Contains(a.choices, pick) {
			return ""
		}
		return pick
	}
	var picked []string
	for _, part := range strings.FieldsFunc(word, func(r rune) bool { return r == ',' || r == ' ' || r == '&' }) {
		n, err := strconv.Atoi(strings.TrimSuffix(part, "."))
		if err != nil || n < 1 || n > len(a.choices) {
			return text
		}
		picked = append(picked, a.choices[n-1])
	}
	if len(picked) == 0 || (len(picked) > 1 && !a.multi) {
		return text
	}
	return strings.Join(picked, ", ")
}
