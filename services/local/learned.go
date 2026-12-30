package main

// What agents learn from the owner's chats and remember for good, in Live.
// Honcho keeps it, in a container of its own (compose.live.yaml) that may be
// missing: then nothing is learned, and everything else works.
//
// A finished private turn waits here until Honcho has read it, which it does
// with the agent's own model (learned_bridge.go). There are two views of the
// owner. The shared one is what every agent knows. Each agent has one more,
// for what the owner told it about itself ("call me sir"); such a fact names
// the agent. tidy keeps each fact in the one place where it belongs.

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	learnedFile = "learned.json"
	memoryUser  = 10001 // Dockerfile.memory

	heardMost  = 400                 // turns that wait at once
	heardFor   = 14 * 24 * time.Hour // and how long one does
	heardTries = 3
	saidLimit  = 8000 // characters of a message; pasted text is not a fact
	replyLimit = 1500 // of the answer, which only explains the message

	factsAlways = 30 // up to this many, an agent simply knows them all
	factsFound  = 15 // of more, these fit the message best
	factLimit   = 600
	viewFresh   = 5 * time.Minute
)

// Changed by tests.
var (
	learnedLate = time.Hour        // sent to Honcho, and nothing came of it
	learnedRest = 30 * time.Minute // for an agent whose model didn't answer
	learnedSoon = 10 * time.Second // until Honcho has saved what it was told
)

//go:embed learned_instructions.txt
var learnedInstructions string

// heardTurn is one message of the owner's and what the agent said.
type heardTurn struct {
	Agent string `json:"agent"`
	Chat  string `json:"chat"`
	At    int64  `json:"at"`
	Said  string `json:"said"`
	Reply string `json:"reply,omitempty"`
	Sent  int64  `json:"sent,omitempty"` // to Honcho
	Tries int    `json:"tries,omitempty"`
}

// goneChat is a chat the owner deleted, or with no Chat a whole agent. What
// was learned in it stays, and Honcho's copy of the words goes.
type goneChat struct {
	Agent string `json:"agent"` // the name Honcho knows it by
	Chat  string `json:"chat,omitempty"`
}

type factView struct {
	items []conclusion
	total int
	at    time.Time
}

type learnedMemory struct {
	url     string // of Honcho; "" where there is none
	path    string
	key     string
	servers func() []*server
	owner   func() string // their name
	publish func(map[string]any)
	wake    chan struct{}

	mu    sync.Mutex
	saved struct {
		Off       bool        `json:"off,omitempty"`
		Workspace string      `json:"workspace"`
		Old       []string    `json:"old,omitempty"` // workspaces still to delete
		Heard     []heardTurn `json:"heard,omitempty"`
		Gone      []goneChat  `json:"gone,omitempty"`

		Cleaned map[string]int64 `json:"cleaned,omitempty"` // views, and when (learned_clean.go)
	}
	honcho *localMemory
	known  map[string]bool // peers this workspace has, "" for itself
	views  map[string]factView
	rest   map[string]time.Time // agents whose model didn't answer, and until when
	untidy map[string]time.Time

	heardAt   time.Time // when the owner last wrote, or the app started
	cleanNext time.Time // no clean-up before
}

func newLearnedMemory() *learnedMemory {
	return &learnedMemory{wake: make(chan struct{}, 1), servers: func() []*server { return nil }, owner: func() string { return "" }, publish: func(map[string]any) {},
		known: map[string]bool{}, views: map[string]factView{}, rest: map[string]time.Time{}, untidy: map[string]time.Time{}}
}

// open turns learning on. linkDir is the small volume in which the memory's
// container finds the key that both sides know.
func (l *learnedMemory) open(url, dir, linkDir string) error {
	if url == "" {
		return nil
	}
	key, err := memoryKey(linkDir)
	if err != nil {
		return err
	}
	l.path, l.key = filepath.Join(dir, learnedFile), key
	raw, err := os.ReadFile(l.path)
	if err == nil && json.Unmarshal(raw, &l.saved) != nil {
		log.Print("learned: the file with waiting chats was damaged, so it starts anew")
		err = os.Rename(l.path, l.path+".damaged")
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if l.saved.Workspace == "" {
		l.saved.Workspace = newOwner()
		if err := l.save(); err != nil {
			return err
		}
	}
	l.url, l.heardAt = url, time.Now()
	l.honcho = l.space(l.saved.Workspace)
	return nil
}

// start begins handing over what waits, once every agent is there.
func (l *learnedMemory) start(ctx context.Context) {
	if l.url != "" {
		go l.run(ctx)
	}
}

func newOwner() string { return "owner-" + randomID()[:12] }

func memoryKey(dir string) (string, error) {
	path := filepath.Join(dir, "key")
	raw, err := os.ReadFile(path)
	if err == nil && gatewayKeyPattern.Match(raw) {
		return string(raw), nil
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	key, err := newGatewayKey()
	if err != nil {
		return "", err
	}
	if err := writePrivateFile(path, []byte(key)); err != nil {
		return "", err
	}
	if os.Geteuid() == 0 {
		err = os.Lchown(path, memoryUser, memoryUser)
	}
	return key, err
}

// memorySecret as in services/memory/run.py.
func memorySecret(key, use string) string {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(use))
	return hex.EncodeToString(mac.Sum(nil))
}

func (l *learnedMemory) space(workspace string) *localMemory {
	h := newLocalMemory(l.url, workspace, memorySecret(l.key, "honcho"))
	h.client.Timeout = 30 * time.Second
	return h
}

// Caller holds mu, or is alone.
func (l *learnedMemory) save() error {
	raw, err := json.Marshal(l.saved)
	if err != nil {
		return err
	}
	return writePrivateFile(l.path, raw)
}

func (l *learnedMemory) saveOrLog() {
	if err := l.save(); err != nil {
		log.Printf("learned: could not save what waits (%T)", err)
	}
}

func (l *learnedMemory) soon() {
	select {
	case l.wake <- struct{}{}:
	default:
	}
}

// --- names ---

// peerOf is what Honcho calls an agent. The facts say it too.
func peerOf(agent string) string {
	sum := sha256.Sum256([]byte("agent " + agent))
	return "agent-" + hex.EncodeToString(sum[:6])
}

var (
	agentNamed = regexp.MustCompile(`\bagent-[0-9a-f]{12}\b`)
	ownerNamed = regexp.MustCompile(`\bowner-[0-9a-f]{12}\b`)
)

// The workspace and its owner have the same name, which no message holds by
// chance: "owner-1a2b3c4d5e6f has a dog".
func (h *localMemory) view(observer string) map[string]string {
	return map[string]string{"observer": observer, "observed": h.id}
}

// inWords writes a fact for people, or for the agent it speaks of (me).
func (l *learnedMemory) inWords(fact, owner, me string, names map[string]string) string {
	fact = strings.TrimSpace(strings.TrimSuffix(fact, " ("+me+")"))
	if owner = strings.TrimSpace(owner); owner == "" {
		owner = "your owner"
		if me == "" {
			owner = "the owner"
		}
	}
	fact = ownerNamed.ReplaceAllLiteralString(fact, owner)
	fact = agentNamed.ReplaceAllStringFunc(fact, func(peer string) string {
		if peer == me {
			return "you"
		}
		return cmp.Or(names[peer], "another agent")
	})
	first, size := utf8.DecodeRuneInString(fact)
	return strings.ToUpper(string(first)) + fact[size:]
}

// --- listening ---

// learnable turns are the owner's own words in private.
func learnable(rec *chatRecord, t savedTurn) bool {
	return t.Access == "" && !rec.Shared && t.From == "" && !t.hidden() && rec.Source != "routine" && rec.Source != chatSourceAgent &&
		!strings.HasPrefix(t.Text, "/") && utf8.RuneCountInString(strings.TrimSpace(t.Text)) > 5
}

func (l *learnedMemory) hear(turn heardTurn) {
	if l.url == "" {
		return
	}
	turn.Said, turn.Reply = limitText(turn.Said, saidLimit), limitText(turn.Reply, replyLimit)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.heardAt = time.Now()
	if l.saved.Off {
		return
	}
	l.saved.Heard = append(l.saved.Heard, turn)
	if n := len(l.saved.Heard) - heardMost; n > 0 {
		l.saved.Heard = slices.Delete(l.saved.Heard, 0, n)
	}
	l.saveOrLog()
	l.soon()
}

// chatGone and agentGone keep the facts and drop the words.
func (l *learnedMemory) chatGone(agent, chat string) { l.gone(agent, chat) }
func (l *learnedMemory) agentGone(agent string)      { l.gone(agent, "") }

func (l *learnedMemory) gone(agent, chat string) {
	if l.url == "" {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.saved.Heard = slices.DeleteFunc(l.saved.Heard, func(h heardTurn) bool { return h.Agent == agent && (chat == "" || h.Chat == chat) })
	l.saved.Gone = append(l.saved.Gone, goneChat{peerOf(agent), chat})
	l.saveOrLog()
	l.soon()
}

// run hands over what waits. Honcho may be away for days.
func (l *learnedMemory) run(ctx context.Context) {
	for {
		wait := l.step(ctx)
		l.clean(ctx)
		select {
		case <-ctx.Done():
			return
		case <-l.wake:
		case <-time.After(wait):
		}
	}
}

func (l *learnedMemory) step(ctx context.Context) time.Duration {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	l.mu.Lock()
	h, old, gone := l.honcho, slices.Clone(l.saved.Old), slices.Clone(l.saved.Gone)
	l.mu.Unlock()
	for _, workspace := range old {
		if err := l.space(workspace).erase(ctx); err != nil {
			log.Printf("learned: what was cleared is not deleted yet: %v", err)
			return time.Minute
		}
		l.mu.Lock()
		l.saved.Old = slices.DeleteFunc(l.saved.Old, func(w string) bool { return w == workspace })
		l.saveOrLog()
		l.mu.Unlock()
	}
	for _, g := range gone {
		if err := l.letGo(ctx, h, g); err != nil {
			return time.Minute
		}
		l.mu.Lock()
		l.saved.Gone = slices.DeleteFunc(l.saved.Gone, func(o goneChat) bool { return o == g })
		l.saveOrLog()
		l.mu.Unlock()
	}
	next := 10 * time.Minute
	for _, agent := range l.untidyNow(&next) {
		if err := l.tidy(ctx, h, agent); err != nil {
			next = min(next, time.Minute)
			continue
		}
		l.mu.Lock()
		delete(l.untidy, agent)
		l.mu.Unlock()
		l.publish(map[string]any{"type": "memory"})
	}
	for {
		turn, ok := l.nextTurn()
		if !ok {
			return next
		}
		if err := l.send(ctx, h, turn); err != nil {
			return time.Minute
		}
	}
}

func (l *learnedMemory) untidyNow(next *time.Duration) (agents []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for agent, at := range l.untidy {
		if left := time.Until(at); left > 0 {
			*next = min(*next, left)
		} else {
			agents = append(agents, agent)
		}
	}
	return agents
}

// nextTurn picks the oldest turn that can go to Honcho now. It waits while
// its agent has no model to read it with.
func (l *learnedMemory) nextTurn() (heardTurn, bool) {
	ready := map[string]bool{}
	for _, s := range l.servers() {
		m, ok := s.backend.(*managedRuntime)
		ready[s.id] = !ok || m.configured() && !m.isOff()
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.saved.Off {
		return heardTurn{}, false
	}
	now := time.Now()
	before := len(l.saved.Heard)
	l.saved.Heard = slices.DeleteFunc(l.saved.Heard, func(h heardTurn) bool {
		return h.Tries >= heardTries || now.Sub(time.UnixMilli(h.At)) > heardFor
	})
	if len(l.saved.Heard) != before {
		l.saveOrLog()
	}
	for _, h := range l.saved.Heard {
		late := h.Sent > 0 && now.Sub(time.UnixMilli(h.Sent)) > learnedLate
		if (h.Sent == 0 || late) && ready[h.Agent] && now.After(l.rest[h.Agent]) {
			return h, true
		}
	}
	return heardTurn{}, false
}

func (l *learnedMemory) send(ctx context.Context, h *localMemory, turn heardTurn) error {
	peer := peerOf(turn.Agent)
	if err := l.meet(ctx, h, peer); err != nil {
		return err
	}
	session := peer[len("agent-"):] + "_" + turn.Chat
	path := "/" + h.id + "/sessions"
	if err := h.request(ctx, "POST", path, map[string]any{"id": session,
		"configuration": map[string]any{"reasoning": map[string]any{"enabled": true, "custom_instructions": learnedMark(peer, turn.Chat) + "\n" + learnedInstructions}},
		"peers": map[string]any{
			h.id: map[string]bool{"observe_me": true, "observe_others": false},
			peer: map[string]bool{"observe_me": false, "observe_others": true},
		}}, nil); err != nil {
		return err
	}
	said := time.UnixMilli(turn.At).UTC()
	messages := []map[string]string{{"peer_id": h.id, "content": turn.Said, "created_at": said.Format(time.RFC3339Nano)}}
	if strings.TrimSpace(turn.Reply) != "" {
		messages = append(messages, map[string]string{"peer_id": peer, "content": turn.Reply, "created_at": said.Add(time.Millisecond).Format(time.RFC3339Nano)})
	}
	if err := h.request(ctx, "POST", path+"/"+session+"/messages", map[string]any{"messages": messages}, nil); err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for i, w := range l.saved.Heard {
		if w.Agent == turn.Agent && w.Chat == turn.Chat && w.At == turn.At {
			if w.Sent > 0 {
				l.saved.Heard[i].Tries++
			}
			l.saved.Heard[i].Sent = nowMs()
		}
	}
	l.saveOrLog()
	return nil
}

// meet makes the workspace and the agent known to Honcho.
func (l *learnedMemory) meet(ctx context.Context, h *localMemory, peer string) error {
	for _, name := range []string{"", h.id, peer} {
		id := h.id + "/" + name
		l.mu.Lock()
		known := l.known[id]
		l.mu.Unlock()
		if known {
			continue
		}
		path, body := "/"+h.id+"/peers", map[string]any{"id": name}
		if name == "" {
			off := map[string]bool{"enabled": false}
			path, body = "", map[string]any{"id": h.id, "configuration": map[string]any{"reasoning": map[string]bool{"enabled": true}, "summary": off, "dream": off}}
		}
		if err := h.request(ctx, "POST", path, body, nil); err != nil {
			return err
		}
		l.mu.Lock()
		l.known[id] = true
		l.mu.Unlock()
	}
	return nil
}

// tidy leaves each new fact in one view: what names an agent in that agent's,
// the rest in the shared one.
func (l *learnedMemory) tidy(ctx context.Context, h *localMemory, agent string) error {
	peer := peerOf(agent)
	for observer, stays := range map[string]func(string) bool{
		h.id: func(fact string) bool { return !agentNamed.MatchString(fact) },
		peer: func(fact string) bool { return strings.Contains(fact, peer) },
	} {
		items, total, err := h.factsOf(ctx, h.view(observer))
		if err != nil {
			return err
		}
		kept := []conclusion{}
		for _, c := range items {
			if stays(c.Content) {
				kept = append(kept, c)
			} else if err := h.forget(ctx, c.ID); err != nil {
				return err
			}
		}
		l.mu.Lock()
		if l.honcho == h {
			l.views[observer] = factView{kept, total - len(items) + len(kept), time.Now()}
		}
		l.mu.Unlock()
	}
	return nil
}

func (h *localMemory) forget(ctx context.Context, id string) error {
	return h.request(ctx, "DELETE", "/"+h.id+"/conclusions/"+id, nil, nil)
}

type newFact struct {
	Content  string `json:"content"`
	Observer string `json:"observer_id"`
	Observed string `json:"observed_id"`
}

func (h *localMemory) note(ctx context.Context, facts []newFact) error {
	for some := range slices.Chunk(facts, 100) {
		if err := h.request(ctx, "POST", "/"+h.id+"/conclusions", map[string]any{"conclusions": some}, nil); err != nil {
			return err
		}
	}
	return nil
}

// letGo deletes Honcho's copy of a chat. The facts from it would go along, so
// they are written down on their own first.
func (l *learnedMemory) letGo(ctx context.Context, h *localMemory, g goneChat) error {
	if err := l.meet(ctx, h, g.Agent); err != nil {
		return err
	}
	prefix := g.Agent[len("agent-"):] + "_"
	theirs := func(session string) bool {
		return session == prefix+g.Chat || g.Chat == "" && strings.HasPrefix(session, prefix)
	}
	var sessions []string
	for page, pages := 1, 1; page <= pages; page++ {
		var got struct {
			Items []struct{ ID string }
			Pages int
		}
		if err := h.request(ctx, "POST", "/"+h.id+"/sessions/list?size=100&page="+strconv.Itoa(page), map[string]any{}, &got); err != nil {
			return err
		}
		pages = got.Pages
		for _, s := range got.Items {
			if theirs(s.ID) && factSessionRE.MatchString(s.ID) {
				sessions = append(sessions, s.ID)
			}
		}
	}
	var keep []newFact
	for _, observer := range []string{h.id, g.Agent} {
		items, _, err := h.factsOf(ctx, h.view(observer))
		if err != nil {
			return err
		}
		for _, c := range items {
			switch {
			case g.Chat == "" && observer == g.Agent:
				if err := h.forget(ctx, c.ID); err != nil {
					return err
				}
			case theirs(c.Session):
				keep = append(keep, newFact{c.Content, observer, h.id})
			}
		}
	}
	if len(sessions) > 0 {
		if err := h.note(ctx, keep); err != nil {
			return err
		}
	}
	for _, id := range sessions {
		if err := h.request(ctx, "DELETE", "/"+h.id+"/sessions/"+id, nil, nil); err != nil {
			return err
		}
	}
	l.stale()
	return nil
}

var factSessionRE = regexp.MustCompile(`^[0-9a-f]{12}_[A-Za-z0-9_-]{1,100}$`)

func (l *learnedMemory) stale() {
	l.mu.Lock()
	defer l.mu.Unlock()
	clear(l.views)
}

// --- what the bridge reports ---

// read says that the model of an agent answered for the turns in a prompt.
func (l *learnedMemory) read(agent, chat, prompt string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.rest, agent)
	l.untidy[agent] = time.Now().Add(learnedSoon)
	l.saved.Heard = slices.DeleteFunc(l.saved.Heard, func(h heardTurn) bool {
		return h.Agent == agent && h.Chat == chat && strings.Contains(prompt, h.Said)
	})
	l.saveOrLog()
	l.soon()
}

// unread lets them wait for another time. blame says the model did answer, but
// with nothing that can be used, so there is no point in asking for ever.
func (l *learnedMemory) unread(agent, chat, prompt string, blame bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !blame {
		l.rest[agent] = time.Now().Add(learnedRest)
	}
	for i, h := range l.saved.Heard {
		if h.Agent != agent || h.Chat != chat || h.Sent == 0 || !strings.Contains(prompt, h.Said) {
			continue
		}
		if l.saved.Heard[i].Sent = 0; blame {
			l.saved.Heard[i].Tries++
			l.rest[agent] = time.Now().Add(learnedRest)
		}
	}
	l.saveOrLog()
}

// --- remembering ---

// view is what one agent knows of the owner, or with "" all of them, at most a
// few minutes old.
func (l *learnedMemory) view(ctx context.Context, observer string) (factView, error) {
	l.mu.Lock()
	h := l.honcho
	observer = cmp.Or(observer, h.id)
	v := l.views[observer]
	l.mu.Unlock()
	if time.Since(v.at) < viewFresh {
		return v, nil
	}
	if err := l.meet(ctx, h, observer); err != nil {
		return v, err
	}
	items, total, err := h.factsOf(ctx, h.view(observer))
	if err != nil {
		return v, err
	}
	v = factView{items, total, time.Now()}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.honcho == h {
		l.views[observer] = v
	}
	return v, nil
}

func about(items []conclusion, fits func(string) bool) (out []conclusion) {
	for _, c := range items {
		if fits(c.Content) {
			out = append(out, c)
		}
	}
	return out
}

func (l *learnedMemory) on() bool {
	if l.url == "" {
		return false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return !l.saved.Off
}

// ofAgent is what the owner told this agent about itself.
func (l *learnedMemory) ofAgent(ctx context.Context, agent string) ([]conclusion, error) {
	peer := peerOf(agent)
	v, err := l.view(ctx, peer)
	return about(v.items, func(fact string) bool { return strings.Contains(fact, peer) }), err
}

func (l *learnedMemory) shared(ctx context.Context) ([]conclusion, int, error) {
	v, err := l.view(ctx, "")
	items := about(v.items, func(fact string) bool { return !agentNamed.MatchString(fact) })
	return items, v.total - len(v.items) + len(items), err
}

// find searches what all agents know by meaning, best first.
func (l *learnedMemory) find(ctx context.Context, query string, most int) ([]conclusion, error) {
	l.mu.Lock()
	h := l.honcho
	l.mu.Unlock()
	if err := l.meet(ctx, h, h.id); err != nil {
		return nil, err
	}
	var hits []conclusion
	err := h.request(ctx, "POST", "/"+h.id+"/conclusions/query", map[string]any{
		"query": limitText(query, 1500), "top_k": most, "filters": h.view(h.id)}, &hits)
	return about(hits, func(fact string) bool { return !agentNamed.MatchString(fact) }), err
}

type recalled struct {
	You   []string `json:"you"`   // how the owner wants this agent to be
	Owner []string `json:"owner"` // what all agents know
}

// recall is what an agent should have in mind for a message.
func (l *learnedMemory) recall(ctx context.Context, agent, query string) (out recalled) {
	out = recalled{[]string{}, []string{}}
	if !l.on() {
		return out
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	mine, _ := l.ofAgent(ctx, agent)
	shared, _, _ := l.shared(ctx)
	if len(shared) > factsAlways {
		found, err := l.find(ctx, query, factsFound)
		if err != nil || strings.TrimSpace(query) == "" {
			found = shared[:factsFound]
		}
		shared = found
	}
	out.You = append(out.You, l.lines(agent, mine[:min(len(mine), factsAlways)])...)
	out.Owner = append(out.Owner, l.lines(agent, shared)...)
	return out
}

// lines writes facts for an agent, each with the day it was learned: of two
// that disagree, the newer one counts.
func (l *learnedMemory) lines(agent string, facts []conclusion) (out []string) {
	owner, names := l.owner(), l.names()
	for _, c := range facts {
		line := limitText(strings.Join(strings.Fields(l.inWords(c.Content, owner, peerOf(agent), names)), " "), factLimit)
		if day, _, ok := strings.Cut(c.CreatedAt, "T"); ok {
			line += " (" + day + ")"
		}
		out = append(out, line)
	}
	return out
}

func (l *learnedMemory) names() map[string]string {
	names := map[string]string{}
	for _, s := range l.servers() {
		names[peerOf(s.id)] = s.agentName()
	}
	return names
}

// keep writes down what an agent was told, for all agents or only for itself.
func (l *learnedMemory) keep(ctx context.Context, agent, fact string, all bool) error {
	l.mu.Lock()
	h := l.honcho
	l.mu.Unlock()
	observer := h.id
	if !all {
		observer = peerOf(agent)
		fact += " (" + observer + ")"
	}
	if err := l.meet(ctx, h, observer); err != nil {
		return err
	}
	defer l.stale()
	return h.note(ctx, []newFact{{fact, observer, h.id}})
}

// --- the Memories page ---

type learnedFact struct {
	ID        string `json:"id"`
	Content   string `json:"content"`
	CreatedAt string `json:"created_at"`
	Scope     string `json:"scope"` // shared | agent
}

type learnedView struct {
	Items    []learnedFact `json:"items"`
	Total    int           `json:"total"`
	Everyone bool          `json:"everyone"` // the facts are for all agents, unless their scope says otherwise
	On       bool          `json:"on"`
	Away     bool          `json:"away,omitempty"` // the memory doesn't answer now
}

func (l *learnedMemory) serve(s *server, w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct {
			On     *bool  `json:"on"`
			Clear  bool   `json:"clear"`
			Forget string `json:"forget"`
		}
		if !readBody(w, r, 512, &req) {
			return
		}
		switch {
		case req.On != nil:
			if err := l.turn(*req.On); err != nil {
				writeError(w, 500, "Couldn't save that. Check that your disk has free space.")
				return
			}
		case req.Clear:
			if err := l.clear(); err != nil {
				writeError(w, 500, "Couldn't clear this. Check that your disk has free space.")
				return
			}
		case factIDRE.MatchString(req.Forget):
			if err := l.forget(r.Context(), req.Forget); err != nil {
				writeError(w, 503, "Couldn't remove that. The memory didn't answer. Try again in a moment.")
				return
			}
		default:
			writeError(w, 400, "Choose a fact to forget, or confirm clearing all of them.")
			return
		}
		l.publish(map[string]any{"type": "memory"})
		writeJSON(w, 200, map[string]bool{"done": true})
		return
	}
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	out := learnedView{Items: []learnedFact{}, Everyone: true, On: l.on()}
	mine, err := l.ofAgent(ctx, s.id)
	shared, total, also := l.shared(ctx)
	out.Away, out.Total = err != nil || also != nil, total+len(mine)
	owner, names := l.owner(), l.names()
	for scope, facts := range map[string][]conclusion{"agent": mine, "shared": shared} {
		for _, c := range facts {
			text := strings.TrimSuffix(c.Content, " ("+peerOf(s.id)+")")
			out.Items = append(out.Items, learnedFact{c.ID, l.inWords(text, owner, "", names), c.CreatedAt, scope})
		}
	}
	slices.SortFunc(out.Items, func(a, b learnedFact) int {
		return cmp.Or(strings.Compare(b.CreatedAt, a.CreatedAt), strings.Compare(a.ID, b.ID))
	})
	writeJSON(w, 200, out)
}

func (l *learnedMemory) turn(on bool) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	before := l.saved
	if l.saved.Off = !on; !on {
		l.saved.Heard = nil
	}
	err := l.save()
	if err != nil {
		l.saved = before
	}
	l.soon()
	return err
}

func (l *learnedMemory) forget(ctx context.Context, id string) error {
	l.mu.Lock()
	h := l.honcho
	l.mu.Unlock()
	if err := h.forget(ctx, id); err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for observer, v := range l.views {
		items := slices.DeleteFunc(slices.Clone(v.items), func(c conclusion) bool { return c.ID == id })
		v.total -= len(v.items) - len(items)
		v.items = items
		l.views[observer] = v
	}
	return nil
}

// clear starts a new workspace at once. The old one goes as soon as Honcho
// answers, also when that is only after a restart.
func (l *learnedMemory) clear() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	before := l.saved
	l.saved.Old = append(slices.Clone(l.saved.Old), l.saved.Workspace)
	l.saved.Workspace, l.saved.Heard, l.saved.Gone, l.saved.Cleaned = newOwner(), nil, nil, nil
	if err := l.save(); err != nil {
		l.saved = before
		return err
	}
	l.honcho = l.space(l.saved.Workspace)
	clear(l.views)
	clear(l.untidy)
	l.soon()
	return nil
}
