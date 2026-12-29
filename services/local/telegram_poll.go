package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

const (
	telegramLimit     = 4000 // Telegram takes 4096
	telegramFilesIn   = 20 << 20
	telegramFilesOut  = 50 << 20
	telegramPhotosOut = 10 << 20
	telegramAPI       = "https://api.telegram.org/"
)

type telegramPairingContextKey struct{}

var (
	errTelegramToken    = errors.New("Telegram rejected this token. Get a new one from BotFather.")
	errTelegramConflict = errors.New("Telegram reports another poller or webhook. Use a dedicated bot for this agent.")
	errTelegramBusy     = errors.New("Telegram is rate limiting this bot. Try again later.")
	errTelegramRequest  = errors.New("Could not reach Telegram or complete the request.")
	errTelegramDown     = errors.New("Telegram had a problem of its own. Try again later.")
	errTelegramOffline  = errors.New("Could not reach Telegram.")
	errTelegramRefused  = errors.New("Telegram refused the request.")
	errTelegramUnpaired = errors.New("Open this routine and choose the current Telegram pairing again.")
)

// Telegram embeds credentials in the request path. Never return or log the
// HTTP error, URL, response text, headers, or remote diagnostic description.
func (b *telegramBot) call(ctx context.Context, token, method string, params, result any) error {
	raw, err := json.Marshal(params)
	if err != nil {
		return errTelegramRequest
	}
	return b.post(ctx, token, method, "application/json", raw, result)
}

func (b *telegramBot) post(ctx context.Context, token, method, kind string, raw []byte, result any) error {
	// A message is worth trying again. Showing that it types isn't.
	insist := strings.HasPrefix(method, "send") && method != "sendChatAction"
	for try := 0; ; try++ {
		wait, err := b.once(ctx, token, method, kind, raw, result)
		again := try < 3 && wait <= time.Minute
		if err == errTelegramDown || err == errTelegramOffline {
			wait, again = retryIn(try, err == errTelegramOffline)
		} else if err != errTelegramBusy {
			return err
		}
		if !insist || !again || !pause(ctx, wait) {
			return err
		}
	}
}

// once makes one request. wait is how long Telegram asks to hold back.
func (b *telegramBot) once(ctx context.Context, token, method, kind string, raw []byte, result any) (wait time.Duration, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, telegramAPI+"bot"+token+"/"+method, bytes.NewReader(raw))
	if err != nil {
		return 0, errTelegramRequest
	}
	req.Header.Set("Content-Type", kind)
	res, err := b.client.Do(req)
	if notSent(err) {
		return 0, errTelegramOffline
	}
	if err != nil {
		return 0, errTelegramRequest
	}
	defer res.Body.Close()
	var body struct {
		OK         bool            `json:"ok"`
		Result     json.RawMessage `json:"result"`
		ErrorCode  int             `json:"error_code"`
		Parameters struct {
			After int `json:"retry_after"`
		} `json:"parameters"`
	}
	const maxResponse = 2 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil || len(data) > maxResponse {
		return 0, errTelegramRequest
	}
	decoded := json.Unmarshal(data, &body) == nil
	code := res.StatusCode
	if code == 200 && decoded && !body.OK {
		code = body.ErrorCode
	}
	switch code {
	case 401, 404:
		return 0, errTelegramToken
	case 409:
		return 0, errTelegramConflict
	case 429:
		return time.Duration(max(body.Parameters.After, 1)) * time.Second, errTelegramBusy
	case 400, 403:
		return 0, errTelegramRefused
	}
	if code >= 500 {
		return 0, errTelegramDown
	}
	if code != 200 || !decoded || !body.OK || len(body.Result) == 0 {
		return 0, errTelegramRequest
	}
	if result != nil && json.Unmarshal(body.Result, result) != nil {
		return 0, errTelegramRequest
	}
	return 0, nil
}

type telegramUser struct {
	ID        int64  `json:"id"`
	IsBot     bool   `json:"is_bot"`
	Username  string `json:"username"`
	FirstName string `json:"first_name"`
	LastName  string `json:"last_name"`
}

func (u telegramUser) name() string {
	return cmp.Or(strings.TrimSpace(u.FirstName+" "+u.LastName), u.Username)
}

type telegramChat struct {
	ID    int64  `json:"id"`
	Type  string `json:"type"`
	Title string `json:"title"`
}

type telegramMedia struct {
	ID       string `json:"file_id"`
	Name     string `json:"file_name"`
	Type     string `json:"mime_type"`
	Size     int64  `json:"file_size"`
	Animated bool   `json:"is_animated"`
}

type telegramMessage struct {
	ID   int64 `json:"message_id"`
	Date int64 `json:"date"`
	telegramWords
	Album    string          `json:"media_group_id"`
	Chat     telegramChat    `json:"chat"`
	From     telegramUser    `json:"from"`
	Thread   int64           `json:"message_thread_id"`
	InTopic  bool            `json:"is_topic_message"`
	ReplyTo  *telegramQuoted `json:"reply_to_message"`
	Forward  json.RawMessage `json:"forward_origin"`
	ViaBot   json.RawMessage `json:"via_bot"`
	Business string          `json:"business_connection_id"`
	MovedTo  int64           `json:"migrate_to_chat_id"`

	Photo     []telegramMedia `json:"photo"`
	Document  *telegramMedia  `json:"document"`
	Video     *telegramMedia  `json:"video"`
	Animation *telegramMedia  `json:"animation"`
	Audio     *telegramMedia  `json:"audio"`
	Voice     *telegramMedia  `json:"voice"`
	VideoNote *telegramMedia  `json:"video_note"`
	Sticker   *telegramMedia  `json:"sticker"`
}

// telegramWords are what a message says.
type telegramWords struct {
	Text            string           `json:"text"`
	Caption         string           `json:"caption"`
	Entities        []telegramEntity `json:"entities"`
	CaptionEntities []telegramEntity `json:"caption_entities"`
}

type telegramEntity struct {
	Type   string `json:"type"`
	Offset int    `json:"offset"` // in UTF-16 units
	Length int    `json:"length"`
}

type telegramQuoted struct {
	ID   int64        `json:"message_id"`
	From telegramUser `json:"from"`
	telegramWords
	Forward json.RawMessage `json:"forward_origin"`
	ViaBot  json.RawMessage `json:"via_bot"`
	Topic   any             `json:"forum_topic_created"` // the first message of a topic, not a quote
}

type telegramUpdate struct {
	ID      int64           `json:"update_id"`
	Message telegramMessage `json:"message"`
	Pressed struct {
		ID      string       `json:"id"`
		From    telegramUser `json:"from"`
		Data    string       `json:"data"`
		Message struct {
			ID   int64        `json:"message_id"`
			Chat telegramChat `json:"chat"`
		} `json:"message"`
	} `json:"callback_query"`
}

// words is the text, or a file's caption. A mention of somebody without a
// username puts the name they chose into what the writer says, so it is quoted.
func (m telegramWords) words() string {
	text, marks := utf16.Encode([]rune(m.Text)), m.Entities
	if m.Text == "" {
		text, marks = utf16.Encode([]rune(m.Caption)), m.CaptionEntities
	}
	end := len(text)
	for _, e := range slices.Backward(marks) {
		if e.Type != "text_mention" || e.Offset < 0 || e.Length <= 0 || e.Length > end || e.Offset > end-e.Length {
			continue
		}
		name := utf16.Encode([]rune(mentionName(string(utf16.Decode(text[e.Offset : e.Offset+e.Length])))))
		text, end = slices.Concat(text[:e.Offset], name, text[e.Offset+e.Length:]), e.Offset
	}
	return strings.TrimSpace(string(utf16.Decode(text)))
}

// files are the attachments of a message.
func (m telegramMessage) files() (list []channelFileLink) {
	add := func(f *telegramMedia, name string, voice bool) {
		if f != nil && f.ID != "" && !f.Animated {
			list = append(list, channelFileLink{Name: cmp.Or(f.Name, name), Type: f.Type, Size: f.Size, ID: f.ID, Voice: voice})
		}
	}
	if n := len(m.Photo); n > 0 {
		add(&m.Photo[n-1], "photo.jpg", false) // the last one is the largest
	}
	if m.Animation == nil { // which Telegram also calls a document
		add(m.Document, "file", false)
	}
	add(m.Video, "video.mp4", false)
	add(m.Animation, "animation.mp4", false)
	add(m.Audio, "audio.mp3", false)
	add(m.Voice, "voice.ogg", true)
	add(m.VideoNote, "video-message.mp4", true)
	add(m.Sticker, "sticker.webp", false)
	return list
}

func (b *telegramBot) poll(s *telegramSession) {
	var answers sync.WaitGroup
	defer answers.Wait()
	if b.paired() == s {
		b.showCommands(s)
		b.apologize(s, &answers)
	}
	delay := time.Second
	for s.ctx.Err() == nil {
		b.mu.Lock()
		if s != b.active {
			b.mu.Unlock()
			return
		}
		if s.Owner == 0 && !time.Now().Before(s.expires) {
			b.active = nil
			b.warning = "Pairing expired. Enter your bot token to try again."
			b.mu.Unlock()
			s.cancel()
			return
		}
		offset := s.Offset
		b.mu.Unlock()
		updates, err := b.fetch(s, offset, 20)
		if s.ctx.Err() != nil {
			return
		}
		// Pictures sent together arrive one by one.
		if n := len(updates); err == nil && n > 0 && updates[n-1].Message.Album != "" && pause(s.ctx, time.Second) {
			if more, err := b.fetch(s, updates[n-1].ID+1, 0); err == nil {
				updates = append(updates, more...)
			}
		}
		if err == nil {
			b.mu.Lock()
			if s == b.active && b.warning != errTelegramState.Error() {
				b.warning = ""
			}
			b.mu.Unlock()
			for i := 0; i < len(updates); {
				n := albumOf(updates[i:])
				if err = b.receive(s, updates[i:i+n], &answers); err != nil {
					break
				}
				i += n
			}
		}
		if err == nil {
			delay = time.Second
			continue
		}
		b.mu.Lock()
		if s == b.active {
			b.warning = err.Error()
		}
		b.mu.Unlock()
		if err == errTelegramBusy || err == errTelegramToken || err == errTelegramConflict {
			delay = time.Minute
		}
		if !pause(s.ctx, delay) {
			return
		}
		delay = min(delay*2, time.Minute)
	}
}

func (b *telegramBot) fetch(s *telegramSession, offset int64, wait int) (updates []telegramUpdate, err error) {
	ctx, cancel := context.WithTimeout(s.ctx, 35*time.Second)
	defer cancel()
	err = b.call(ctx, s.Token, "getUpdates", map[string]any{"offset": offset, "timeout": wait, "limit": 20,
		"allowed_updates": []string{"message", "callback_query"}}, &updates)
	return updates, err
}

// albumOf counts the updates at the front that were sent as one message.
func albumOf(updates []telegramUpdate) int {
	first, n := updates[0].Message, 1
	for first.Album != "" && n < len(updates) && updates[n].Message.Album == first.Album && updates[n].Message.Chat.ID == first.Chat.ID {
		n++
	}
	return n
}

var telegramCommands = []map[string]string{
	{"command": "new", "description": "Start a fresh conversation"},
	{"command": "stop", "description": "Stop what I'm doing"},
	{"command": "status", "description": "See what I'm working on"},
	{"command": "help", "description": "What you can send me"},
}

func (b *telegramBot) showCommands(s *telegramSession) {
	ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
	defer cancel()
	_ = b.call(ctx, s.Token, "setMyCommands", map[string]any{"commands": telegramCommands}, nil)
}

// receive takes one message, or the pictures that came with it. The next
// offset is saved *before* a potentially billable turn starts. A crash can
// lose a response, but replaying a Telegram update must never execute the
// same tool action twice.
func (b *telegramBot) receive(s *telegramSession, updates []telegramUpdate, answers *sync.WaitGroup) error {
	last, msg := updates[len(updates)-1].ID, updates[0].Message
	var m channelMessage
	var to destination
	ok := false
	b.mu.Lock()
	if b.active != s || last < s.Offset || last <= 0 || last >= 1<<53 {
		b.mu.Unlock()
		return nil
	}
	if s.Owner != 0 {
		saved := s.telegramState
		saved.Offset = last + 1
		if m, to, ok = b.admitted(s, saved, updates); ok {
			saved.Owed = owe(saved.Owed, to.owed())
		}
		if i := slices.Index(saved.Free, msg.Chat.ID); i >= 0 && msg.MovedTo != 0 {
			saved.Free = slices.Clone(saved.Free) // a group that grew has a new ID
			saved.Free[i] = msg.MovedTo
		}
		if err := b.save(saved); err != nil {
			b.mu.Unlock()
			return err
		}
		b.warning, s.Owed, s.telegramRules = "", saved.Owed, saved.telegramRules
	}
	s.Offset = last + 1
	state := s.telegramState
	b.mu.Unlock()
	if p := updates[0].Pressed; p.ID != "" {
		b.pressed(s, state, updates[0])
		return nil
	}
	if state.Owner == 0 {
		return b.pair(s, msg)
	}
	if !ok || s.ctx.Err() != nil {
		return nil
	}
	owed := to.owed()
	if !m.group {
		to.quote = ""
	}
	wait := b.agent.take(s.ctx, m, func(ctx context.Context, r channelReply) error { return b.reply(ctx, s, to, r) })
	answers.Go(func() {
		if wait == nil || wait() {
			b.settled(s, owed)
		}
	})
	return nil
}

// admitted is the message as the agent gets it, and where its answer goes. ok
// is false when it gets none. to.quote names the message itself.
func (b *telegramBot) admitted(s *telegramSession, state telegramState, updates []telegramUpdate) (m channelMessage, to destination, ok bool) {
	msg := updates[0].Message
	if b.agent == nil || updates[0].Pressed.ID != "" || msg.From.ID <= 0 || msg.From.IsBot || len(msg.ViaBot) > 0 || msg.Business != "" || msg.Date < state.PairedAt {
		return m, to, false
	}
	e := b.event(state, updates)
	if strings.Contains(e.Text, s.Token) || (e.Text == "" && len(e.Files) == 0) {
		return m, to, false
	}
	if m, ok = state.admit(msg.Chat.ID, e); !ok {
		return m, to, false
	}
	to = destination{place: strconv.FormatInt(msg.Chat.ID, 10), quote: strconv.FormatInt(msg.ID, 10)}
	if msg.InTopic {
		to.thread = strconv.FormatInt(msg.Thread, 10)
	}
	for _, f := range e.Files {
		m.files = append(m.files, channelFile{name: f.Name, size: f.Size, voice: f.Voice,
			open: func(ctx context.Context) (io.ReadCloser, error) { return b.download(ctx, s, f) }})
	}
	at := to
	m.typing = func(ctx context.Context) { b.typing(ctx, s, at) }
	return m, to, true
}

// settled notes that a message has had its answer.
func (b *telegramBot) settled(s *telegramSession, o owedReply) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if s != b.active {
		return
	}
	s.Owed = settle(s.Owed, o)
	if err := b.save(s.telegramState); err != nil {
		b.warning = err.Error()
	}
}

// apologize tells people whose answer was cut off when the app stopped.
func (b *telegramBot) apologize(s *telegramSession, answers *sync.WaitGroup) {
	if len(s.overdue) == 0 {
		return
	}
	answers.Go(func() {
		for _, o := range inEachPlace(s.overdue) {
			to := destination{place: o.Place, thread: o.Thread, quote: o.ID}
			if err := b.reply(s.ctx, s, to, channelReply{text: saidInterrupted}); err != nil && s.ctx.Err() != nil {
				return // the next start does it
			}
		}
		for _, o := range s.overdue {
			b.settled(s, o)
		}
	})
}

// pair makes whoever sends the code the bot's owner.
func (b *telegramBot) pair(s *telegramSession, msg telegramMessage) error {
	word := strings.TrimPrefix(strings.TrimSpace(msg.Text), "/start ")
	if msg.From.ID <= 0 || msg.From.IsBot || len(msg.ViaBot) > 0 || msg.Business != "" {
		return nil
	}
	if msg.Chat.Type != "private" || msg.From.ID != msg.Chat.ID || len(msg.Forward) > 0 || word != s.code {
		return nil
	}
	b.mu.Lock()
	if b.active != s || !time.Now().Before(s.expires) {
		b.mu.Unlock()
		return nil
	}
	saved := s.telegramState
	saved.Owner, saved.PairedAt = msg.From.ID, time.Now().Unix()
	saved.OwnerName = cmp.Or(msg.From.Username, senderName(msg.From.name()))
	if err := b.save(saved); err != nil {
		b.mu.Unlock()
		return err
	}
	s.Owner, s.PairedAt, s.OwnerName, s.code, b.warning = saved.Owner, saved.PairedAt, saved.OwnerName, "", ""
	b.mu.Unlock()
	b.showCommands(s)
	hello := "It's me — we're connected! This is where I'll text you. Go ahead and say hi."
	if b.agent != nil {
		hello = "It's me, " + b.agent.name() + " — we're connected! This is where I'll text you. Go ahead and say hi."
	}
	_, _ = b.tell(s.ctx, channelReply{text: hello})
	return nil
}

// event is a message the way the other channels report theirs.
func (b *telegramBot) event(state telegramState, updates []telegramUpdate) channelEvent {
	msg := updates[0].Message
	place := strconv.FormatInt(msg.Chat.ID, 10)
	if msg.InTopic {
		place += ":" + strconv.FormatInt(msg.Thread, 10)
	}
	e := channelEvent{ID: strconv.FormatInt(updates[0].ID, 10), Sender: strconv.FormatInt(msg.From.ID, 10), Name: msg.From.name(),
		Place: place, PlaceName: msg.Chat.Title, Private: msg.Chat.Type == "private" && msg.Chat.ID == msg.From.ID, at: time.Unix(msg.Date, 0)}
	for _, u := range updates {
		e.Text = strings.TrimSpace(e.Text + "\n" + u.Message.words())
		e.Files = append(e.Files, u.Message.files()...)
	}
	name := ""
	if b.agent != nil {
		name = b.agent.name()
	}
	e.Mentioned = addresses(e.Text, state.Username, name)
	if q := msg.ReplyTo; q != nil && q.Topic == nil {
		e.Quote = q.words()
		if strings.EqualFold(q.From.Username, state.Username) {
			e.Mentioned, e.QuoteID = true, telegramPost(msg.Chat.ID, q.ID)
		} else {
			e.Aside = q.From.ID != msg.From.ID // people also go on from what they wrote themselves
			e.Others = e.Quote != "" && (e.Aside || !writtenBy(msg.From, q.Forward) || len(q.ViaBot) > 0)
		}
	}
	for _, u := range updates {
		e.Others = e.Others || !writtenBy(msg.From, u.Message.Forward)
	}
	mention := regexp.MustCompile(`(?i)^@` + regexp.QuoteMeta(state.Username) + `\b[\s:,]*`)
	e.Text = mention.ReplaceAllString(e.Text, "")
	if len(msg.Forward) > 0 && e.Text != "" {
		e.Text = "[Forwarded message]\n" + e.Text
	}
	return e
}

// telegramPost names a message. Telegram counts them in each chat.
func telegramPost(chat, id int64) string {
	return strconv.FormatInt(chat, 10) + ":" + strconv.FormatInt(id, 10)
}

// writtenBy reports whether a message is somebody's own: not forwarded, or
// forwarded from themselves. origin is what Telegram says about a forward.
func writtenBy(who telegramUser, origin json.RawMessage) bool {
	if len(origin) == 0 {
		return true
	}
	var from struct {
		User telegramUser `json:"sender_user"`
	}
	return json.Unmarshal(origin, &from) == nil && from.User.ID != 0 && from.User.ID == who.ID
}

// addresses reports whether a group message is meant for the agent: it names
// the bot, or starts with the agent's name or a word for all agents.
func addresses(text, bot, agent string) bool {
	low := strings.ToLower(text)
	if ok, _ := regexp.MatchString(`(^|[^a-z0-9_])(/[a-z0-9_]+)?@`+regexp.QuoteMeta(strings.ToLower(bot))+`($|[^a-z0-9_])`, low); ok {
		return true
	}
	names := `agents|everyone`
	if agent = strings.ToLower(strings.TrimSpace(agent)); agent != "" {
		names += "|" + regexp.QuoteMeta(agent)
	}
	ok, _ := regexp.MatchString(`^(hey |hi |hello |ok |okay )?(`+names+`)($|[^\pL\pN_])`, low)
	return ok
}

// admit uses the same rules as every other channel.
func (s telegramState) admit(chat int64, e channelEvent) (channelMessage, bool) {
	c := channelConfig{Channel: "telegram", Owner: strconv.FormatInt(s.Owner, 10)}
	for _, id := range s.People {
		c.People = append(c.People, strconv.FormatInt(id, 10))
	}
	c.EveryMessage = !s.Addressed || slices.Contains(s.Free, chat)
	return c.admit(e, func(string) bool { return false })
}

// pressed is a button under a request. Only the owner's press counts.
func (b *telegramBot) pressed(s *telegramSession, state telegramState, u telegramUpdate) {
	p := u.Pressed
	said := "This is no longer waiting for an answer."
	at := strings.LastIndexByte(p.Data, ':')
	i, err := strconv.Atoi(p.Data[at+1:])
	b.mu.Lock()
	ask := s.asks[p.Data[:max(at, 0)]]
	b.mu.Unlock()
	switch {
	case state.Owner == 0 || p.From.ID != state.Owner:
		said = "Only my owner can answer this."
	case ask != nil && err == nil && i >= 0 && i < len(ask.choices) && b.agent != nil:
		if b.agent.answer(s.ctx, ask.id, ask.choices[i]) {
			said = "OK: " + limitText(buttonLabel(ask, i), 100)
		}
		b.mu.Lock()
		delete(s.asks, ask.id)
		b.mu.Unlock()
		fallthrough
	default:
		_ = b.quick(s, "editMessageReplyMarkup", map[string]any{"chat_id": p.Message.Chat.ID, "message_id": p.Message.ID})
	}
	_ = b.quick(s, "answerCallbackQuery", map[string]any{"callback_query_id": p.ID, "text": said})
}

func (b *telegramBot) quick(s *telegramSession, method string, params any) error {
	ctx, cancel := context.WithTimeout(s.ctx, 12*time.Second)
	defer cancel()
	return b.call(ctx, s.Token, method, params, nil)
}

func buttonLabel(ask *channelAsk, i int) string {
	if ask.approval {
		switch ask.choices[i] {
		case "once":
			return "Approve"
		case "always":
			return "Always allow"
		case "deny":
			return "Deny"
		case "session":
			return "Allow in this chat"
		}
	}
	return ask.choices[i]
}

// buttons are what the owner can press instead of typing, or nil.
func (s *telegramSession) buttons(ask *channelAsk) any {
	if ask == nil || ask.multi || len(ask.choices) == 0 || len(ask.id) > 60 {
		return nil
	}
	rows := [][]map[string]string{}
	for i := range ask.choices {
		button := map[string]string{"text": limitText(buttonLabel(ask, i), 60), "callback_data": ask.id + ":" + strconv.Itoa(i)}
		if ask.approval && len(rows) > 0 {
			rows[0] = append(rows[0], button) // side by side
			continue
		}
		rows = append(rows, []map[string]string{button})
	}
	return map[string]any{"inline_keyboard": rows}
}

func (b *telegramBot) typing(ctx context.Context, s *telegramSession, to destination) {
	for {
		_ = b.call(ctx, s.Token, "sendChatAction", to.telegram(map[string]any{"action": "typing"}), nil)
		if !pause(ctx, 5*time.Second) {
			return
		}
	}
}

// telegram adds where a message goes to what is sent.
func (to destination) telegram(params map[string]any) map[string]any {
	params["chat_id"], _ = strconv.ParseInt(to.place, 10, 64)
	if to.thread != "" {
		params["message_thread_id"], _ = strconv.ParseInt(to.thread, 10, 64)
	}
	return params
}

// --- the owner, from anywhere else ---

// pairing is the current pairing's ID, or "" when no bot is paired.
func (b *telegramBot) pairing() string {
	if s := b.paired(); s != nil {
		return s.PairingID
	}
	return ""
}

func (b *telegramBot) paired() *telegramSession {
	if b == nil {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if s := b.active; s != nil && s.Owner != 0 && s.ctx.Err() == nil {
		return s
	}
	return nil
}

func (b *telegramBot) target() (ChannelTarget, bool) {
	return ChannelTarget{ID: "telegram", Name: channelTitles["telegram"]}, b.paired() != nil
}

func (b *telegramBot) tell(ctx context.Context, r channelReply) (landing, error) {
	s := b.paired()
	if s == nil {
		return landing{}, errNoTarget
	}
	b.mu.Lock()
	owner := strconv.FormatInt(s.Owner, 10)
	b.mu.Unlock()
	return landing{key: owner}, b.send(ctx, s, destination{place: owner}, r)
}

// --- sending ---

// reply sends an answer, and keeps on the card that one didn't get there.
func (b *telegramBot) reply(ctx context.Context, s *telegramSession, to destination, r channelReply) error {
	err := b.send(ctx, s, to, r)
	b.mu.Lock()
	defer b.mu.Unlock()
	if s != b.active || s.ctx.Err() != nil {
		return err
	}
	if b.unsent = ""; err != nil {
		b.unsent = "The last reply could not be sent. " + err.Error() + " The reply is in the chat in Azaris."
	}
	return err
}

func (b *telegramBot) send(ctx context.Context, s *telegramSession, to destination, r channelReply) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)()
	if s.ctx.Err() != nil {
		return errTelegramRequest
	}
	parts := splitReply(noSecrets(r.text, s.Token), telegramLimit)
	for i, part := range parts {
		params := to.telegram(map[string]any{"link_preview_options": map[string]bool{"is_disabled": true}})
		if i == 0 && to.quote != "" {
			quote, _ := strconv.ParseInt(to.quote, 10, 64)
			params["reply_parameters"] = map[string]any{"message_id": quote, "allow_sending_without_reply": true}
		}
		if buttons := s.buttons(r.ask); i == len(parts)-1 && buttons != nil {
			b.mu.Lock()
			s.asks[r.ask.id] = r.ask
			b.mu.Unlock()
			params["reply_markup"] = buttons
		}
		params["text"], params["parse_mode"] = telegramMarkup.render(part), "HTML"
		var sent json.RawMessage
		err := b.call(ctx, s.Token, "sendMessage", params, &sent)
		if err == errTelegramRefused { // something in it wasn't valid markup
			params["text"] = part
			delete(params, "parse_mode")
			err = b.call(ctx, s.Token, "sendMessage", params, &sent)
		}
		if err != nil {
			return err
		}
		r.went(telegramSent(sent))
	}
	for _, file := range r.files {
		if file.Size > telegramFilesOut {
			var sent json.RawMessage
			if err := b.call(ctx, s.Token, "sendMessage", to.telegram(map[string]any{"text": leftOver(file)}), &sent); err != nil {
				return err
			}
			r.went(telegramSent(sent))
			continue
		}
		if err := b.sendFile(ctx, s, to, file); err != nil {
			return err
		}
	}
	return nil
}

// telegramSent names the message Telegram says it made, or is "".
func telegramSent(answer json.RawMessage) string {
	var it struct {
		ID   int64        `json:"message_id"`
		Chat telegramChat `json:"chat"`
	}
	if json.Unmarshal(answer, &it) != nil || it.ID == 0 || it.Chat.ID == 0 {
		return ""
	}
	return telegramPost(it.Chat.ID, it.ID)
}

func (b *telegramBot) sendFile(ctx context.Context, s *telegramSession, to destination, file chatFile) error {
	f, err := b.agent.open(file)
	if err != nil {
		log.Printf("channels: a file could not be sent (%T)", err)
		return plainError(file.Name + " could not be read.")
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, telegramFilesOut))
	if err != nil {
		return err
	}
	photo := file.Size <= telegramPhotosOut && slices.Contains([]string{"image/jpeg", "image/png", "image/webp"}, file.Type)
	if photo {
		err = b.upload(ctx, s, to, "sendPhoto", "photo", file, raw)
	}
	if !photo || err == errTelegramRefused { // too wide or too long for a photo
		err = b.upload(ctx, s, to, "sendDocument", "document", file, raw)
	}
	return err
}

func (b *telegramBot) upload(ctx context.Context, s *telegramSession, to destination, method, field string, file chatFile, raw []byte) error {
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	form.WriteField("chat_id", to.place)
	if to.thread != "" {
		form.WriteField("message_thread_id", to.thread)
	}
	name := strings.NewReplacer(`"`, "", "\\", "", "\r", "", "\n", "").Replace(file.Name)
	part, err := form.CreatePart(textproto.MIMEHeader{"Content-Type": {cmp.Or(file.Type, "application/octet-stream")},
		"Content-Disposition": {`form-data; name="` + field + `"; filename="` + name + `"`}})
	if err != nil {
		return err
	}
	part.Write(raw)
	form.Close()
	return b.post(ctx, s.Token, method, form.FormDataContentType(), buf.Bytes(), nil)
}

func (b *telegramBot) download(ctx context.Context, s *telegramSession, f channelFileLink) (io.ReadCloser, error) {
	if f.Size > telegramFilesIn {
		return nil, plainError("Telegram only passes on files up to 20 MB.")
	}
	var file struct {
		Path string `json:"file_path"`
	}
	if err := b.call(ctx, s.Token, "getFile", map[string]string{"file_id": f.ID}, &file); err != nil {
		return nil, err
	}
	where, err := url.Parse(file.Path)
	if err != nil || file.Path == "" || where.IsAbs() || strings.Contains(file.Path, "..") {
		return nil, errTelegramRequest
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, telegramAPI+"file/bot"+s.Token+"/"+where.EscapedPath(), nil)
	if err != nil {
		return nil, errTelegramRequest
	}
	res, err := b.client.Do(req)
	if err != nil {
		return nil, errTelegramRequest // the real one names the token
	}
	if res.StatusCode != 200 {
		res.Body.Close()
		return nil, errTelegramRequest
	}
	return res.Body, nil
}
