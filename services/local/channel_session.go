package main

// One connected channel while it runs: who gets an answer, once per message,
// and the program that listens.

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"maps"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type channelSession struct {
	manager *channelManager
	ctx     context.Context
	cancel  context.CancelFunc
	done    chan struct{} // closed when it no longer listens or answers

	mu             sync.Mutex // guards the rest
	rec            channelRecord
	state, problem string
	unsent         string // why the last reply did not go out
	phoneReady     bool
	gone           bool // disconnected or replaced: what is saved isn't its own now

	overdue []owedReply       // cut off when the app last stopped
	inbox   chan channelEvent // WhatsApp's callbacks
	answers sync.WaitGroup
	wire    *buzzWire // Buzz sends through its program
}

// channelEvent is a message as an adapter reports it. The adapter only says
// what happened. Whether anyone gets an answer is decided here.
type channelEvent struct {
	Type string `json:"type,omitempty"`
	Code string `json:"code,omitempty"`

	ID     string   `json:"id"`
	Text   string   `json:"text"`
	Sender string   `json:"sender,omitempty"`
	Name   string   `json:"name,omitempty"`
	Roles  []string `json:"roles,omitempty"`
	// Place is where to answer: a channel, a direct chat or a number. Private
	// means nobody but the sender and the agent is there.
	Place     string `json:"place,omitempty"`
	PlaceName string `json:"placeName,omitempty"`
	Private   bool   `json:"private,omitempty"`
	// Thread is the thread it was written in, or "". Parent is the channel
	// that thread is in, when Place is the thread itself.
	Thread string `json:"thread,omitempty"`
	Parent string `json:"parent,omitempty"`
	// Mentioned: the message names the agent or replies to it.
	Mentioned bool `json:"mentioned,omitempty"`
	// Quote is the message this one replies to, where it isn't in the chat.
	// QuoteID is that message's own ID, and only there when the agent wrote it.
	Quote   string            `json:"quote,omitempty"`
	QuoteID string            `json:"quoteId,omitempty"`
	Files   []channelFileLink `json:"files,omitempty"`
	// Aside: it answers another person's message.
	Aside bool `json:"aside,omitempty"`
	// Others: it holds words that neither its writer nor the agent wrote.
	Others bool `json:"others,omitempty"`

	at      time.Time // when it was written, where a channel hands in old ones
	expired bool      // so long ago that the channel takes no answer any more
}

type channelFileLink struct {
	Name  string `json:"name"`
	Type  string `json:"type,omitempty"`
	Size  int64  `json:"size,omitempty"`
	URL   string `json:"url,omitempty"`
	ID    string `json:"id,omitempty"`
	Voice bool   `json:"voice,omitempty"`
}

func (m *channelManager) start(rec channelRecord) {
	ctx, cancel := context.WithCancel(m.ctx)
	s := &channelSession{rec: rec, manager: m, ctx: ctx, cancel: cancel, done: make(chan struct{}), state: "starting",
		overdue: rec.Owed, inbox: make(chan channelEvent, 64), wire: newBuzzWire()}
	m.active[rec.Channel] = s
	go func() {
		defer close(s.done)
		switch rec.Channel {
		case "imessage":
			s.pollInkbox()
		case "whatsapp_cloud":
			s.whatsApp()
		default:
			s.supervise()
		}
		s.answers.Wait()
	}()
}

// record is a copy of what is saved.
func (s *channelSession) record() channelRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec := s.rec
	rec.Facts = maps.Clone(rec.Facts)
	return rec
}

func (s *channelSession) running() bool {
	select {
	case <-s.done:
		return false
	default:
		return s.ctx.Err() == nil
	}
}

// follow takes on changed rules without making the connection again.
func (s *channelSession) follow(rec channelRecord) {
	s.mu.Lock()
	defer s.mu.Unlock()
	was := s.rec
	s.rec = rec
	s.rec.Seen, s.rec.Owed, s.rec.Read, s.rec.Verified = was.Seen, was.Owed, was.Read, was.Verified
	s.saveLocked()
}

// learn keeps what the provider said.
func (s *channelSession) learn(facts map[string]string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rec.Facts == nil {
		s.rec.Facts = map[string]string{}
	}
	maps.Copy(s.rec.Facts, facts)
	s.saveLocked()
}

// retire ends the session for good.
func (s *channelSession) retire() {
	s.mu.Lock()
	s.gone = true
	s.mu.Unlock()
	s.cancel()
}

func (s *channelSession) saveLocked() bool {
	if s.gone {
		return false
	}
	if err := s.manager.save(s.rec); err != nil {
		log.Printf("channels: could not save %s (%T)", s.rec.Channel, err)
		return false
	}
	return true
}

func (s *channelSession) status(state, problem string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state, s.problem = state, problem
}

// claim keeps a message's ID before its turn starts, so nothing an adapter
// or a provider sends twice is ever done twice, and where its answer goes, in
// case the app stops before that. A message that carries one of the channel's
// own secrets never reaches the agent.
func (s *channelSession) claim(e channelEvent, to destination) bool {
	if s.ctx.Err() != nil || len(e.ID) == 0 || len(e.ID) > 256 || (strings.TrimSpace(e.Text) == "" && len(e.Files) == 0) {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.Contains(e.Text, s.rec.Token) || (s.rec.AppToken != "" && strings.Contains(e.Text, s.rec.AppToken)) || (s.rec.UserToken != "" && strings.Contains(e.Text, s.rec.UserToken)) {
		return false
	}
	if slices.Contains(s.rec.Seen, e.ID) {
		return false
	}
	s.rec.Seen = append(s.rec.Seen, e.ID)
	if n := len(s.rec.Seen); n > 512 {
		s.rec.Seen = slices.Clone(s.rec.Seen[n-512:])
	}
	if !e.expired {
		s.rec.Owed = owe(s.rec.Owed, to.owed())
	}
	if !s.saveLocked() {
		s.state, s.problem = "error", "Unable to record message receipt."
		return false
	}
	return true
}

// settled notes that a message has had its answer.
func (s *channelSession) settled(o owedReply) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rec.Owed = settle(s.rec.Owed, o)
	s.saveLocked()
}

// apologize tells people whose answer was cut off when the app stopped. Only
// the owner could see that in Azaris.
func (s *channelSession) apologize() {
	s.mu.Lock()
	late := s.overdue
	s.overdue = nil
	s.mu.Unlock()
	if len(late) == 0 {
		return
	}
	s.answers.Go(func() {
		for _, o := range inEachPlace(late) {
			if err := s.post(s.ctx, destination{place: o.Place, thread: o.Thread, quote: o.ID}, channelReply{text: saidInterrupted}); err != nil && s.ctx.Err() != nil {
				return // the next start does it
			}
		}
		for _, o := range late {
			s.settled(o)
		}
	})
}

// admit decides whether a message gets an answer, and what the agent may use
// for it. Only the owner's own ID makes a message the owner's.
func (c *channelConfig) admit(e channelEvent, known func(key string) bool) (m channelMessage, ok bool) {
	owner := c.Owner != "" && samePerson(c.Channel, e.Sender, c.Owner)
	friend := owner || slices.ContainsFunc(c.People, func(p string) bool { return samePerson(c.Channel, e.Sender, p) }) ||
		slices.ContainsFunc(e.Roles, func(r string) bool { return slices.Contains(c.Roles, r) })
	m = channelMessage{channel: c.Channel, text: e.Text, quote: e.Quote, quoteID: e.QuoteID, others: e.Others, at: e.at, from: cmp.Or(senderName(e.Name), e.Sender)}
	if owner {
		m.from = ""
	}
	if e.Private {
		m.key = e.Sender
		switch {
		case owner:
			m.key = c.Owner
		case friend || (c.Anyone && c.Channel == "buzz"):
			m.access, m.title = accessGuest, m.from
		case c.Anyone && c.Channel == "whatsapp_cloud":
			m.access, m.title = accessCustomer, m.from
		default:
			return m, false
		}
		return m, e.Sender != ""
	}
	place := cmp.Or(e.Parent, e.Place)
	if len(c.Places) > 0 && !slices.Contains(c.Places, place) {
		return m, false
	}
	if !friend && !slices.Contains(c.Open, place) && !(c.Anyone && c.Channel == "buzz") {
		return m, false
	}
	m.group, m.key, m.access = true, placeKey(e.Place, e.Thread), accessGuest
	m.place, m.named, m.aside, m.loose = place, e.Mentioned, e.Aside, e.Thread == "" && e.Parent == ""
	if owner {
		m.access = accessShared
	}
	if !e.Mentioned && !c.EveryMessage && !((e.Thread != "" || e.Parent != "") && known(m.key)) {
		return m, false
	}
	m.title = placeTitle(e.PlaceName, e.Text)
	return m, true
}

// placeKey names a conversation in a shared place. It can't be mistaken for
// a person's ID, which names a private one.
func placeKey(place, thread string) string {
	key := "in:" + place
	if thread != "" {
		key += ":" + thread
	}
	return key
}

func placeTitle(place, text string) string {
	words := strings.Join(strings.Fields(text), " ")
	if len([]rune(words)) > 48 {
		words = strings.TrimSpace(limitText(words, 46)) + "…"
	}
	return strings.Trim(strings.TrimSpace(place)+" · "+words, " ·")
}

func samePerson(channel, a, b string) bool {
	if channel == "buzz" {
		a, b = buzzPerson(a), buzzPerson(b)
	}
	return a != "" && a == b
}

// destination is where answers to a message go.
type destination struct {
	place  string
	thread string
	quote  string // the message being answered
}

func (to destination) owed() owedReply {
	return owedReply{ID: to.quote, Place: to.place, Thread: to.thread}
}

// hear passes one message on and answers it in its own time. It never waits:
// the next one may be the owner's /stop.
func (s *channelSession) hear(e channelEvent) {
	rec := s.record()
	known := func(key string) bool { return s.manager.agent.known(rec.Channel, key) }
	m, ok := rec.admit(e, known)
	if !ok {
		return
	}
	to := destination{place: e.Place, thread: e.Thread, quote: e.ID}
	if (rec.Channel == "slack" || rec.Channel == "buzz") && m.group && to.thread == "" {
		to.thread = e.ID // an answer in a channel starts a thread
		m.key, m.loose = placeKey(e.Place, e.ID), false
	}
	if !s.claim(e, to) {
		return
	}
	if e.expired {
		if s.manager.notify != nil {
			go s.manager.notify("updates", "A "+channelTitles[rec.Channel]+" message came too late to answer",
				cmp.Or(m.from, "You")+" wrote this "+ago(time.Since(e.at))+", while Azaris couldn't be reached. "+channelTitles[rec.Channel]+
					" doesn't let your agent reply any more until they write again.\n\n"+limitText(cmp.Or(m.text, "(a file)"), 2000))
		}
		return
	}
	for _, f := range e.Files {
		m.files = append(m.files, channelFile{name: cmp.Or(f.Name, "file"), size: f.Size, voice: f.Voice,
			open: func(ctx context.Context) (io.ReadCloser, error) { return s.download(ctx, f) }})
	}
	if rec.Relay != "" && m.group && m.access == accessGuest && s.manager.notify != nil {
		title := m.from + " wrote in " + cmp.Or(e.PlaceName, "a channel") + " on " + channelTitles[rec.Channel]
		go s.manager.notify(rec.Relay, title, limitText(m.text, 2000))
	}
	owed := to.owed()
	if rec.Channel == "discord" && m.loose && !rec.InChannel {
		s.answers.Go(func() {
			if thread, err := s.discordThread(e); err == nil {
				to = destination{place: thread}
				m.key, m.loose = placeKey(thread, ""), false
			}
			s.pass(owed, m, to)()
		})
		return
	}
	s.answers.Go(s.pass(owed, m, to))
}

// pass gives a message its place in the conversation. What it returns waits
// for the answer.
func (s *channelSession) pass(owed owedReply, m channelMessage, to destination) func() {
	m.typing = func(ctx context.Context) { s.typing(ctx, to) }
	wait := s.manager.agent.take(s.ctx, m, func(ctx context.Context, r channelReply) error { return s.post(ctx, to, r) })
	return func() {
		if wait == nil || wait() {
			s.settled(owed)
		}
	}
}

// post sends a reply: its text in as many messages as it takes, then files.
func (s *channelSession) post(ctx context.Context, to destination, r channelReply) error {
	ctx = context.WithValue(ctx, insistKey{}, true)
	rec := s.record()
	r.text = noSecrets(r.text, rec.Token, rec.AppToken, rec.UserToken, rec.Verify)
	var err error
	switch rec.Channel {
	case "slack":
		err = s.postSlack(ctx, to, r)
	case "discord":
		err = s.postDiscord(ctx, to, r)
	case "whatsapp_cloud":
		err = s.postWhatsApp(ctx, to, r)
	case "imessage":
		err = s.postInkbox(ctx, to, r)
	case "buzz":
		_, err = s.postBuzz(ctx, to, r)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.unsent = ""; err != nil && s.ctx.Err() == nil {
		s.unsent = "The last reply could not be sent. " + troubleText(err)
	}
	return err
}

func noSecrets(text string, secrets ...string) string {
	for _, secret := range secrets {
		if secret != "" {
			text = strings.ReplaceAll(text, secret, "[redacted]")
		}
	}
	return text
}

func troubleText(err error) string {
	var plain plainError
	if errors.As(err, &plain) {
		return string(plain)
	}
	return "Azaris will try again with the next one. The reply is in the chat in Azaris."
}

// typing shows that an answer is on its way, where a channel can.
func (s *channelSession) typing(ctx context.Context, to destination) {
	every := time.Duration(0)
	var show func()
	switch s.record().Channel {
	case "discord":
		every, show = 8*time.Second, func() { s.discordTyping(ctx, to) }
	case "whatsapp_cloud":
		every, show = 20*time.Second, func() { s.whatsAppTyping(ctx, to) }
	case "imessage":
		every, show = 30*time.Second, func() { s.inkboxTyping(ctx, to) }
	default:
		return
	}
	for {
		show()
		if !pause(ctx, every) {
			return
		}
	}
}

// leftOver tells people where a file is that a channel can't take.
func leftOver(file chatFile) string {
	return file.Name + " is too large to send here. It is in this chat in Azaris."
}

// --- the program that listens on Slack, Discord and Buzz ---

func (s *channelSession) supervise() {
	for s.ctx.Err() == nil {
		began := time.Now()
		code := s.runAdapter()
		if s.ctx.Err() != nil {
			return
		}
		switch code {
		case "auth":
			s.status("error", "Sign-in failed. Check the credentials and connect again.")
			return
		case "permissions":
			s.status("error", "A permission is missing. Follow the setup steps again, then connect.")
			return
		}
		s.status("error", "Connection lost. Trying again shortly.")
		wait := 30 * time.Second
		if time.Since(began) > 10*time.Minute {
			wait = 2 * time.Second
		}
		if !pause(s.ctx, wait) {
			return
		}
	}
}

func (s *channelSession) runAdapter() string {
	ctx, stop := context.WithCancel(s.ctx)
	defer stop()
	rec := s.record()
	cmd := s.manager.command(ctx, rec.Channel)
	in, err := cmd.StdinPipe()
	if err != nil {
		return "connection"
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return "connection"
	}
	if cmd.Start() != nil {
		return "connection"
	}
	defer func() { stop(); in.Close(); cmd.Wait() }()
	timer := time.AfterFunc(60*time.Second, stop)
	defer timer.Stop()
	// Only what it needs to sign in. Who gets an answer is not its business.
	first, _ := json.Marshal(map[string]any{"channel": rec.Channel, "token": rec.Token, "appToken": rec.AppToken,
		"address": rec.Address, "places": rec.Places, "roles": len(rec.Roles) > 0})
	if _, err := in.Write(append(first, '\n')); err != nil {
		return "connection"
	}
	if rec.Channel == "buzz" {
		s.wire.open(in)
		defer s.wire.close()
	}
	scan := bufio.NewScanner(out)
	scan.Buffer(nil, 32<<20) // one line may hold a whole file from Buzz
	ready := false
	for scan.Scan() {
		var event channelEvent
		if json.Unmarshal(scan.Bytes(), &event) != nil {
			return "connection"
		}
		switch event.Type {
		case "ready":
			timer.Stop()
			ready = true
			s.status("connected", "")
			s.apologize()
		case "message":
			if ready {
				s.hear(event)
			}
		case "answer":
			s.wire.arrived(scan.Bytes())
		case "error":
			return event.Code
		default:
			return "connection"
		}
	}
	return "connection"
}

// --- requests ---

const channelAnswerLimit = 4 << 20

// httpProblem is a provider saying no. Its words may hold private details, so
// they never reach a log or the agent.
type httpProblem struct {
	status int
	body   []byte
}

func (e *httpProblem) Error() string { return "the provider answered " + strconv.Itoa(e.status) }

// insistKey marks a message that should arrive although the provider or the
// network has a bad moment.
type insistKey struct{}

// notSent reports whether a request failed before it reached anyone.
func notSent(err error) bool {
	var op *net.OpError
	return errors.As(err, &op) && op.Op == "dial"
}

// retryIn is how long to wait before sending something again that went wrong
// try times before: a few seconds when the provider failed, and up to two
// minutes in all when it couldn't be reached.
func retryIn(try int, offline bool) (wait time.Duration, again bool) {
	if offline {
		return min(time.Second<<try, 15*time.Second), try < 10
	}
	return time.Second << try, try < 3
}

// request sends one request and reads its answer. It waits and tries again
// when the provider asks for that, and for messages also when it fails.
func (m *channelManager) request(ctx context.Context, method, url string, header http.Header, body []byte) ([]byte, error) {
	insist := ctx.Value(insistKey{}) != nil
	for try := 0; ; try++ {
		req, err := http.NewRequestWithContext(ctx, method, url, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header = header.Clone()
		res, err := m.client.Do(req)
		if err != nil {
			if wait, again := retryIn(try, true); insist && notSent(err) && again && pause(ctx, wait) {
				continue
			}
			return nil, errUnreachable
		}
		raw, err := io.ReadAll(io.LimitReader(res.Body, channelAnswerLimit))
		res.Body.Close()
		if res.StatusCode == http.StatusTooManyRequests && try < 3 {
			after, _ := strconv.ParseFloat(res.Header.Get("Retry-After"), 64)
			if wait := time.Duration(after * float64(time.Second)); wait <= time.Minute && pause(ctx, max(wait, time.Second)) {
				continue
			}
		}
		if wait, again := retryIn(try, false); insist && res.StatusCode >= 500 && again && pause(ctx, wait) {
			continue
		}
		if err != nil {
			return nil, errUnreachable
		}
		if res.StatusCode < 200 || res.StatusCode > 299 {
			return nil, &httpProblem{res.StatusCode, raw}
		}
		return raw, nil
	}
}

var errUnreachable = errors.New("no answer")

// stream opens a file to read. The caller closes it.
func (m *channelManager) stream(ctx context.Context, url string, header http.Header) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header = header
	res, err := m.client.Do(req)
	if err != nil {
		return nil, errUnreachable
	}
	if res.StatusCode != 200 {
		res.Body.Close()
		return nil, &httpProblem{status: res.StatusCode}
	}
	return res.Body, nil
}

func jsonHeader(auth string) http.Header {
	h := http.Header{"Content-Type": {"application/json"}}
	if auth != "" {
		h.Set("Authorization", auth)
	}
	return h
}

// readFile is a file the agent made, for a channel that takes it whole.
func (s *channelSession) readFile(file chatFile, limit int64) ([]byte, error) {
	if file.Size > limit {
		return nil, plainError(leftOver(file))
	}
	f, err := s.manager.agent.open(file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, limit))
}

// download fetches an attachment, only ever from the channel's own servers.
func (s *channelSession) download(ctx context.Context, f channelFileLink) (io.ReadCloser, error) {
	switch s.record().Channel {
	case "slack":
		return s.slackFile(ctx, f)
	case "discord":
		return s.discordFile(ctx, f)
	case "whatsapp_cloud":
		return s.whatsAppFile(ctx, f)
	case "imessage":
		return s.inkboxFile(ctx, f)
	case "buzz":
		return s.buzzFile(ctx, f)
	}
	return nil, errNoFile
}

// --- reaching the owner ---

func (s *channelSession) target() (ChannelTarget, bool) {
	rec := s.record()
	s.mu.Lock()
	up := s.state == "connected"
	s.mu.Unlock()
	t := ChannelTarget{ID: rec.Channel, Name: channelTitles[rec.Channel]}
	if rec.Home != "" {
		t.Place = cmp.Or(rec.HomeName, rec.Home)
	}
	switch rec.Channel {
	case "whatsapp_cloud":
		return t, up && rec.Owner != ""
	case "imessage":
		return t, up && rec.Facts["conversation"] != ""
	}
	return t, up && (rec.Owner != "" || rec.Home != "")
}

func (s *channelSession) tell(ctx context.Context, r channelReply) (landing, error) {
	rec := s.record()
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, insistKey{}, true), time.Minute)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)()
	r.text = noSecrets(r.text, rec.Token, rec.AppToken, rec.UserToken, rec.Verify)
	private := landing{key: rec.Owner}
	switch rec.Channel {
	case "slack":
		return s.tellSlack(ctx, rec, r)
	case "discord":
		return s.tellDiscord(ctx, rec, r)
	case "whatsapp_cloud":
		return private, s.postWhatsApp(ctx, destination{place: rec.Owner}, r)
	case "imessage":
		return private, s.postInkbox(ctx, destination{place: rec.Facts["conversation"]}, r)
	case "buzz":
		if rec.Home != "" {
			first, err := s.postBuzz(ctx, destination{place: rec.Home}, r)
			return landing{key: placeKey(rec.Home, first), shared: true, title: placeTitle("#"+cmp.Or(rec.HomeName, "Buzz"), r.text)}, err
		}
		_, err := s.postBuzz(ctx, destination{place: "dm:" + buzzPerson(rec.Owner)}, r)
		return private, err
	}
	return landing{}, errNoTarget
}
