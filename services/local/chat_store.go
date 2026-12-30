package main

// One agent's chats on disk, in <agent>/azaris/chats:
//
//	<id>.json   the chat's summary, draft, queue and running turn (replaced atomically)
//	<id>.jsonl  its messages, one per line, appended and synced
//	<id>.turn   the running reply so far, so a crash keeps what was written
//	deleted     the IDs of deleted chats, so an old browser can't bring one back
//
// A line that repeats a message ID replaces the earlier one. A torn last
// line is dropped when the chat is read again. With no folder (Replay) the
// same lines are kept in memory.

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

type chatFile struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Type string `json:"type"`
	Size int64  `json:"size"`
	By   string `json:"by"` // you | agent
}

// chatError explains a failed reply: what happened, what to do about it and,
// when a screen can fix it, where to go.
type chatError struct {
	Code    string      `json:"code"`
	Message string      `json:"message"`
	Fix     string      `json:"fix,omitempty"`
	Action  *chatAction `json:"action,omitempty"`
	raw     string      // the provider's own words
}

type chatAction struct {
	Label string `json:"label"`
	Href  string `json:"href"`
}

type planItem struct {
	Text   string `json:"text"`
	Status string `json:"status"` // pending | in_progress | completed | cancelled
}

type chatStep struct {
	ID      string   `json:"id"`
	Kind    string   `json:"kind"` // thinking | tool | approval | question | secret | helper | plan
	Label   string   `json:"label"`
	Detail  string   `json:"detail,omitempty"`
	Tool    string   `json:"tool,omitempty"`
	Status  string   `json:"status"` // running | done | failed | pending | answered
	At      int64    `json:"at"`
	Ms      int64    `json:"ms,omitempty"`
	Choices []string `json:"choices,omitempty"`
	Multi   bool     `json:"multi,omitempty"`
	Answer  string   `json:"answer,omitempty"`
	Plain   string   `json:"plain,omitempty"` // what an approval's command does, in plain words
	// Unclear means the command can do more than Plain says.
	Unclear bool `json:"unclear,omitempty"`
	// Plan is the agent's own task list as it stands. Empty is a list it cleared.
	Plan []planItem `json:"plan,omitzero"`
	// Pos is how much of the message's text came before this step, in
	// UTF-16 units like a JavaScript string index.
	Pos int `json:"pos"`
}

type chatMessage struct {
	ID          string     `json:"id"`
	Role        string     `json:"role"` // user | assistant | note
	At          int64      `json:"at"`
	Text        string     `json:"text"`
	Files       []chatFile `json:"files,omitempty"`
	Steps       []chatStep `json:"steps,omitempty"`
	Error       *chatError `json:"error,omitempty"`
	Stopped     bool       `json:"stopped,omitempty"`
	Model       string     `json:"model,omitempty"`
	From        string     `json:"from,omitempty"`    // of a user message the owner didn't write: an agent's name
	Access      string     `json:"access,omitempty"`  // of a user message: see turn_access.go
	Routine     string     `json:"routine,omitempty"` // the routine whose work order this is
	Suggestions []string   `json:"suggestions,omitempty"`
}

type queuedMessage struct {
	ID    string     `json:"id"` // the turn ID it was sent with
	Text  string     `json:"text"`
	Files []chatFile `json:"files,omitempty"`
	At    int64      `json:"at"`
	Now   bool       `json:"now,omitempty"` // sent to go before the rest
	turnOptions
}

// turnOptions travel with a message from the moment it is sent.
type turnOptions struct {
	NoSuggestions bool `json:"noSuggestions,omitempty"`
	// Background turns come from a channel or a routine. Nobody is there to
	// answer a question or press a button.
	Background bool `json:"background,omitempty"`
	// From names who wrote the message when it wasn't the owner.
	From string `json:"from,omitempty"`
	// Hops is how many times agents passed the work on since the owner's own
	// message.
	Hops int `json:"hops,omitempty"`
	// Greeting turns are the agent's own idea: it speaks first. Their text is
	// what Azaris asked of the agent, and never shows in the chat.
	Greeting bool `json:"greeting,omitempty"`
	// Goal makes the message the chat's goal, with this many automatic turns.
	Goal int `json:"goal,omitempty"`
	// GoalTurn is one of those turns. Its text is Azaris', and never shows.
	GoalTurn bool `json:"goalTurn,omitempty"`
	// Tries counts how often the turn was tried again after a usage limit,
	// and Since is when it was first sent.
	Tries int   `json:"tries,omitempty"`
	Since int64 `json:"since,omitempty"`
	// Access is what the turn may use, see turn_access.go.
	Access string `json:"access,omitempty"`
	// Voice: the owner said this in a conversation, and hears the reply.
	Voice bool `json:"voice,omitempty"`
	// Quotes: the owner's message holds words of somebody else.
	Quotes bool `json:"quotes,omitempty"`
}

// hidden turns are not the owner's words: what Azaris asked never shows, runs
// no command, searches no documents and names no chat.
func (o turnOptions) hidden() bool { return o.Greeting || o.GoalTurn }

// savedTurn is written before a turn starts and removed after its reply is
// saved. One found at startup was cut off.
type savedTurn struct {
	queuedMessage
	Reply     string `json:"reply"`         // the reply's message ID
	Run       string `json:"run,omitempty"` // the agent's own ID for this turn
	Started   int64  `json:"started"`
	Continues bool   `json:"continues,omitempty"` // picks up a reply that was cut off
}

type chatSummary struct {
	ID            string    `json:"id"`
	Title         string    `json:"title"`
	Preview       string    `json:"preview"`
	LastRole      string    `json:"lastRole,omitempty"` // who wrote the preview: user | assistant
	UpdatedAt     int64     `json:"updatedAt"`
	Pinned        bool      `json:"pinned"`
	Archived      bool      `json:"archived"`
	Unread        bool      `json:"unread"`
	Running       bool      `json:"running"`
	NeedsYou      bool      `json:"needsYou"`
	Source        string    `json:"source"`
	Model         string    `json:"model,omitempty"`
	ModelProvider string    `json:"modelProvider,omitempty"`
	Effort        string    `json:"effort,omitempty"`
	Goal          *chatGoal `json:"goal,omitempty"`
	// ContinuesAt is when a reply that hit a usage limit is tried again.
	ContinuesAt int64 `json:"continuesAt,omitempty"`
}

type chatRecord struct {
	chatSummary
	Named string          `json:"named,omitempty"` // who wrote the title: agent | user
	Key   string          `json:"key,omitempty"`   // the channel conversation or routine it belongs to
	Draft string          `json:"draft,omitempty"`
	Queue []queuedMessage `json:"queue,omitempty"`
	Turn  *savedTurn      `json:"turn,omitempty"`
	Wait  *limitWait      `json:"wait,omitempty"`
	Cut   bool            `json:"cut,omitempty"` // the last reply was stopped
	// Shared chats have other people than the owner in them, or reading along.
	Shared bool `json:"shared,omitempty"`
	// OwnWords: in this shared chat only the owner has written so far.
	OwnWords bool `json:"ownWords,omitempty"`
	// Told is what the owner was sent here since the agent's last turn.
	Told string `json:"told,omitempty"`
	// Greeting is the turn in which the agent said hi first.
	Greeting string `json:"greeting,omitempty"`
	Deleted  bool   `json:"deleted,omitempty"`

	index   []messageRef  // nil until the messages are first read
	unsaved []chatMessage // a reply that did not fit on the disk
}

type messageRef struct {
	id        string
	off, size int64
}

const (
	chatPage      = 50
	chatSourceWeb = "web"
)

var errNoChat = errors.New("chat not found")

type chatStore struct {
	dir    string // "" keeps everything in memory
	memory map[string][]byte
	chats  map[string]*chatRecord
	gone   map[string]bool     // deleted
	posts  map[string][]string // see chat_posts.go
}

// openChatStore loads every chat's summary. Messages stay on disk until a
// chat is opened.
func openChatStore(dir string) (*chatStore, error) {
	s := &chatStore{dir: dir, memory: map[string][]byte{}, chats: map[string]*chatRecord{}, gone: map[string]bool{}, posts: map[string][]string{}}
	if dir == "" {
		return s, nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() {
		return nil, errors.New("invalid chats folder")
	}
	s.loadPosts()
	gone, err := os.ReadFile(s.gonePath())
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	for _, id := range strings.Fields(string(gone)) {
		s.gone[id] = true
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var logs []string
	for _, e := range entries {
		id, ext, _ := strings.Cut(e.Name(), ".")
		if !e.Type().IsRegular() || !sessionIDRE.MatchString(id) {
			continue
		}
		if ext == "jsonl" {
			logs = append(logs, id)
			continue
		}
		if ext != "json" {
			continue
		}
		raw, err := os.ReadFile(s.path(id, "json"))
		if err != nil {
			return nil, err
		}
		c := &chatRecord{}
		if json.Unmarshal(raw, c) != nil || c.ID != id {
			// Keep the damaged file and rebuild the summary from the messages.
			log.Print("chats: one chat's summary is damaged; rebuilding it")
			if err := os.Rename(s.path(id, "json"), s.path(id, "damaged")); err != nil {
				return nil, err
			}
			continue
		}
		if c.Deleted {
			s.erase(id)
			continue
		}
		s.chats[id] = c
	}
	for _, id := range logs {
		if s.chats[id] != nil {
			continue
		}
		if _, err := os.Stat(s.path(id, "jsonl")); err != nil {
			continue // erased above
		}
		if err := s.rebuild(id); err != nil {
			return nil, err
		}
	}
	return s, nil
}

func (s *chatStore) path(id, ext string) string { return filepath.Join(s.dir, id+"."+ext) }

func (s *chatStore) gonePath() string { return filepath.Join(s.dir, "deleted") }

func (s *chatStore) wasDeleted(id string) bool { return s.gone[id] }

func (s *chatStore) rebuild(id string) error {
	c := &chatRecord{chatSummary: chatSummary{ID: id, Source: chatSourceWeb}}
	s.chats[id] = c
	msgs, _, err := s.page(id, "", 1<<30)
	if err != nil {
		return err
	}
	for _, m := range msgs {
		c.seen(m)
	}
	return s.save(c)
}

// author is whose words the chat list shows. A message another agent or Review
// wrote is not the owner's.
func (m chatMessage) author() string {
	if m.From != "" {
		return ""
	}
	return m.Role
}

// seen updates the summary for a message.
func (c *chatRecord) seen(m chatMessage) {
	if text := previewText(m.Text); text != "" && m.Role != "note" {
		c.Preview, c.LastRole = text, m.author()
		if c.Title == "" && m.Role == "user" {
			c.Title = firstTitle(m.Text)
		}
	} else if len(m.Files) > 0 {
		c.Preview, c.LastRole = m.Files[0].Name, m.author()
		if c.Title == "" {
			c.Title = firstTitle(m.Files[0].Name)
		}
	}
	c.UpdatedAt = max(c.UpdatedAt, m.At)
}

func (s *chatStore) save(c *chatRecord) error {
	if s.dir == "" {
		return nil
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return writePrivateFile(s.path(c.ID, "json"), raw)
}

// list is every chat, the most recent first and pinned ones on top.
func (s *chatStore) list() []*chatRecord {
	out := make([]*chatRecord, 0, len(s.chats))
	for _, c := range s.chats {
		out = append(out, c)
	}
	slices.SortFunc(out, func(a, b *chatRecord) int {
		if a.Pinned != b.Pinned {
			if a.Pinned {
				return -1
			}
			return 1
		}
		if a.UpdatedAt != b.UpdatedAt {
			return int(min(max(b.UpdatedAt-a.UpdatedAt, -1), 1))
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

// open gives a reader over a chat's lines and their total size.
func (s *chatStore) open(id string) (io.ReaderAt, int64, func(), error) {
	if s.dir == "" {
		data := s.memory[id]
		return bytes.NewReader(data), int64(len(data)), func() {}, nil
	}
	f, err := os.Open(s.path(id, "jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return bytes.NewReader(nil), 0, func() {}, nil
	}
	if err != nil {
		return nil, 0, nil, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, 0, nil, err
	}
	return f, info.Size(), func() { f.Close() }, nil
}

// load reads where each message is. It repairs the end of a file whose last
// write was cut off.
func (s *chatStore) load(c *chatRecord) error {
	if c.index != nil {
		return nil
	}
	r, size, done, err := s.open(c.ID)
	if err != nil {
		return err
	}
	defer done()
	c.index = []messageRef{}
	at := map[string]int{}
	good := int64(0)
	err = eachLine(io.NewSectionReader(r, 0, size), func(off int64, line []byte) {
		var m struct{ ID string }
		good = off + int64(len(line)) + 1
		if json.Unmarshal(line, &m) != nil || m.ID == "" {
			return
		}
		ref := messageRef{m.ID, off, int64(len(line))}
		if i, repeated := at[m.ID]; repeated {
			c.index[i] = ref
			return
		}
		at[m.ID] = len(c.index)
		c.index = append(c.index, ref)
	})
	if err != nil {
		c.index = nil
		return err
	}
	if good < size {
		log.Print("chats: dropped the unfinished last line of a chat")
		if s.dir == "" {
			s.memory[c.ID] = s.memory[c.ID][:good]
			return nil
		}
		return os.Truncate(s.path(c.ID, "jsonl"), good)
	}
	return nil
}

// eachLine calls fn for every complete line.
func eachLine(r io.Reader, fn func(off int64, line []byte)) error {
	b := bufio.NewReaderSize(r, 64<<10)
	off := int64(0)
	for {
		line, err := b.ReadBytes('\n')
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		fn(off, line[:len(line)-1])
		off += int64(len(line))
	}
}

func (c *chatRecord) place(ref messageRef) {
	for i := len(c.index) - 1; i >= 0; i-- {
		if c.index[i].id == ref.id {
			c.index[i] = ref
			return
		}
	}
	c.index = append(c.index, ref)
}

func (c *chatRecord) has(message string) bool {
	return slices.ContainsFunc(c.index, func(r messageRef) bool { return r.id == message })
}

// add saves messages, in order, before returning. Any that could not be
// saved before go first.
func (s *chatStore) add(c *chatRecord, msgs ...chatMessage) error {
	if err := s.load(c); err != nil {
		return err
	}
	msgs = slices.Concat(c.unsaved, msgs)
	if len(msgs) == 0 {
		return nil
	}
	var buf bytes.Buffer
	var refs []messageRef
	for _, m := range msgs {
		raw, err := json.Marshal(m)
		if err != nil {
			return err
		}
		refs = append(refs, messageRef{m.ID, int64(buf.Len()), int64(len(raw))})
		buf.Write(raw)
		buf.WriteByte('\n')
	}
	base := int64(len(s.memory[c.ID]))
	if s.dir == "" {
		s.memory[c.ID] = append(s.memory[c.ID], buf.Bytes()...)
	} else {
		f, err := os.OpenFile(s.path(c.ID, "jsonl"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err != nil {
			return err
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			return err
		}
		base = info.Size()
		if _, err = f.Write(buf.Bytes()); err == nil {
			err = f.Sync()
		}
		if err != nil {
			f.Truncate(base) // a full disk must not leave half a line behind
			return err
		}
	}
	for _, ref := range refs {
		ref.off += base
		c.place(ref)
	}
	c.unsaved = nil
	return nil
}

// page reads up to limit messages that come before one, oldest first.
func (s *chatStore) page(id, before string, limit int) (msgs []chatMessage, more bool, err error) {
	c := s.chats[id]
	if c == nil {
		return nil, false, errNoChat
	}
	if err := s.load(c); err != nil {
		return nil, false, err
	}
	end := len(c.index)
	if before != "" {
		if end = slices.IndexFunc(c.index, func(r messageRef) bool { return r.id == before }); end < 0 {
			return nil, false, errNoChat
		}
	}
	start := max(0, end-limit)
	r, _, done, err := s.open(id)
	if err != nil {
		return nil, false, err
	}
	defer done()
	msgs = make([]chatMessage, 0, end-start)
	for _, ref := range c.index[start:end] {
		raw := make([]byte, ref.size)
		var m chatMessage
		if _, err := r.ReadAt(raw, ref.off); err != nil && err != io.EOF {
			return nil, false, err
		}
		if json.Unmarshal(raw, &m) != nil {
			return nil, false, errors.New("damaged message")
		}
		msgs = append(msgs, m)
	}
	if before == "" {
		msgs = append(msgs, c.unsaved...)
	}
	return msgs, start > 0, nil
}

// replace rewrites a chat's messages in one step.
func (s *chatStore) replace(c *chatRecord, msgs []chatMessage) error {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	for _, m := range msgs {
		if err := enc.Encode(m); err != nil {
			return err
		}
	}
	if s.dir == "" {
		s.memory[c.ID] = buf.Bytes()
	} else if err := writePrivateFile(s.path(c.ID, "jsonl"), buf.Bytes()); err != nil {
		return err
	}
	c.index = nil
	return s.load(c)
}

// remove marks the chat deleted first, so a crash halfway finishes the job
// at the next start instead of bringing half a chat back.
func (s *chatStore) remove(c *chatRecord) error {
	if s.dir != "" {
		c.Deleted = true
		if err := s.save(c); err != nil {
			c.Deleted = false
			return err
		}
		if f, err := os.OpenFile(s.gonePath(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600); err == nil {
			f.WriteString(c.ID + "\n")
			f.Close()
		}
	}
	s.gone[c.ID] = true
	s.drop(c.ID)
	return nil
}

// drop forgets a chat without marking it deleted.
func (s *chatStore) drop(id string) {
	if s.dir != "" {
		s.erase(id)
	}
	delete(s.memory, id)
	delete(s.chats, id)
}

func (s *chatStore) erase(id string) {
	for _, ext := range []string{"jsonl", "turn", "damaged", "json"} {
		if err := os.Remove(s.path(id, ext)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return // the marker stays, and the next start tries again
		}
	}
}

// savedReply is what a .turn file holds.
type savedReply struct {
	chatMessage
	Whole bool `json:"whole,omitempty"` // it ended, and only waits to be saved
}

// saveReply keeps the running reply so far; nil removes it.
func (s *chatStore) saveReply(id string, m *chatMessage, whole bool) error {
	if s.dir == "" {
		return nil
	}
	if m == nil {
		return os.Remove(s.path(id, "turn"))
	}
	raw, err := json.Marshal(savedReply{*m, whole})
	if err != nil {
		return err
	}
	return writePrivateFile(s.path(id, "turn"), raw)
}

func (s *chatStore) savedReply(id string) (m chatMessage, whole, ok bool) {
	if s.dir == "" {
		return m, false, false
	}
	var saved savedReply
	raw, err := os.ReadFile(s.path(id, "turn"))
	ok = err == nil && json.Unmarshal(raw, &saved) == nil
	return saved.chatMessage, saved.Whole, ok
}

// What a reply shows as buttons or a page is not part of its words. A page
// still has a name.
var replyExtras = regexp.MustCompile("(?ms)^`{3,}azaris-page[ \\t]*([^\n]*).*?(?:^`{3,}[ \\t]*$|\\z)|^[ \\t]*DECISION:[ \\t]*\\{[^\n]*$")

// previewText is the chat list's one line about a message.
func previewText(text string) string {
	text = replyExtras.ReplaceAllString(limitText(text, 64_000), "$1")
	text = strings.NewReplacer("**", "", "`", "", "#", "").Replace(limitText(text, 400))
	return limitText(strings.Join(strings.Fields(text), " "), 140)
}

// firstTitle names a chat until the agent does: the first line, cut at a word.
func firstTitle(text string) string {
	line := ""
	for l := range strings.SplitSeq(text, "\n") {
		if line = strings.Join(strings.Fields(l), " "); line != "" {
			break
		}
	}
	if utf8.RuneCountInString(line) <= 60 {
		return line
	}
	line = limitText(line, 60)
	if i := strings.LastIndexByte(line, ' '); i > 30 {
		line = line[:i]
	}
	return strings.TrimRight(line, " ,.;:-") + "…"
}

func nowMs() int64 { return time.Now().UnixMilli() }
