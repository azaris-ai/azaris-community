package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// One Telegram bot per agent. A new token is held only in memory until its
// owner presses Start in Telegram with the code this app shows them.
type telegramBot struct {
	ctx     context.Context
	dir     string
	agent   channelAgent
	client  *http.Client
	change  sync.Mutex
	mu      sync.Mutex
	active  *telegramSession
	warning string
	unsent  string // why the last reply did not go out
	closed  bool
	wg      sync.WaitGroup
}

type telegramSession struct {
	telegramState // the token and name never change; the bot's lock guards the rest
	ctx           context.Context
	cancel        context.CancelFunc
	code          string // proves that whoever presses Start sees this app
	expires       time.Time
	asks          map[string]*channelAsk // buttons that still wait, by message
	overdue       []owedReply            // cut off when the app last stopped
}

type telegramState struct {
	Token     string `json:"token"`
	Username  string `json:"username"`
	Owner     int64  `json:"owner"`
	Offset    int64  `json:"offset"`
	PairingID string `json:"pairingID"`
	PairedAt  int64  `json:"pairedAt"`
	OwnerName string `json:"ownerName,omitempty"`
	// Owed are the messages that wait for an answer.
	Owed []owedReply `json:"owed,omitempty"`
	telegramRules
}

// telegramRules say who else it answers, and when in groups.
type telegramRules struct {
	People    []int64 `json:"people,omitempty"`
	Addressed bool    `json:"addressed,omitempty"` // in groups, only when addressed
	Free      []int64 `json:"free,omitempty"`      // groups where it answers everything anyway
}

type telegramView struct {
	Enabled   bool   `json:"enabled"`
	Connected bool   `json:"connected"`
	Username  string `json:"username,omitempty"`
	PairingID string `json:"pairingID,omitempty"`
	Pairing   bool   `json:"pairing,omitempty"`
	Code      string `json:"code,omitempty"`
	Link      string `json:"link,omitempty"` // opens the bot with the code filled in
	Owner     int64  `json:"owner,omitempty"`
	OwnerName string `json:"ownerName,omitempty"`
	Warning   string `json:"warning,omitempty"`
	telegramRules
}

var (
	telegramToken    = regexp.MustCompile(`^[0-9]{5,20}:[a-zA-Z0-9_-]{25,100}$`)
	telegramName     = regexp.MustCompile(`^[a-zA-Z0-9_]{5,32}$`)
	telegramPairID   = regexp.MustCompile(`^[a-f0-9]{32}$`)
	errTelegramState = errors.New("Unable to save the Telegram pairing on this device.")
)

func newTelegram(ctx context.Context, dir string, agent channelAgent) *telegramBot {
	return newTelegramClient(ctx, dir, agent, &http.Client{
		Transport:     &http.Transport{Proxy: nil, IdleConnTimeout: time.Minute, ResponseHeaderTimeout: 35 * time.Second},
		Timeout:       3 * time.Minute, // a file takes a while
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	})
}

func newTelegramClient(ctx context.Context, dir string, agent channelAgent, client *http.Client) *telegramBot {
	b := &telegramBot{ctx: ctx, agent: agent, client: client}
	if dir == "" {
		return b
	}
	b.dir = filepath.Join(dir, managedStateDir)
	if err := os.MkdirAll(b.dir, 0700); err != nil {
		b.dir = ""
		b.warning = errTelegramState.Error()
		return b
	}
	if fi, err := os.Lstat(b.dir); err != nil || !fi.IsDir() {
		b.dir = ""
		b.warning = errTelegramState.Error()
		return b
	}
	fi, err := os.Lstat(b.path())
	if errors.Is(err, os.ErrNotExist) {
		return b
	}
	if err == nil && fi.Mode().IsRegular() && fi.Mode().Perm()&0077 == 0 && fi.Size() < 64<<10 {
		data, err := readSecret(b.path())
		var saved telegramState
		if err == nil && json.Unmarshal(data, &saved) == nil && telegramToken.MatchString(saved.Token) && telegramName.MatchString(saved.Username) && saved.Owner > 0 && saved.Offset > 0 && saved.PairedAt > 0 && telegramPairID.MatchString(saved.PairingID) {
			b.start(saved)
			return b
		}
	}
	b.warning = "The saved Telegram pairing could not be loaded. Pair the bot again."
	return b
}

func (b *telegramBot) path() string { return filepath.Join(b.dir, "telegram.json") }

func (b *telegramBot) save(saved telegramState) error {
	data, err := json.Marshal(saved)
	if err != nil || writeSecret(b.path(), data) != nil {
		return errTelegramState
	}
	return nil
}

const telegramPairingTime = 15 * time.Minute

func (b *telegramBot) start(state telegramState) {
	ctx, cancel := context.WithCancel(b.ctx)
	s := &telegramSession{telegramState: state, ctx: ctx, cancel: cancel, overdue: state.Owed, asks: map[string]*channelAsk{}}
	if s.Owner == 0 {
		s.code = randomID()
		s.expires = time.Now().Add(telegramPairingTime)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.active = s
	b.warning, b.unsent = "", ""
	b.wg.Add(1)
	go func() { defer b.wg.Done(); b.poll(s) }()
}

func (b *telegramBot) Close() {
	if b == nil {
		return
	}
	b.change.Lock()
	defer b.change.Unlock()
	b.mu.Lock()
	b.closed = true
	if b.active != nil {
		b.active.cancel()
	}
	b.mu.Unlock()
	b.wg.Wait() // a reply that just went out is still noted
	b.mu.Lock()
	b.active = nil
	b.mu.Unlock()
	b.client.CloseIdleConnections()
}

func (b *telegramBot) snapshot() telegramView {
	b.mu.Lock()
	defer b.mu.Unlock()
	view := telegramView{Enabled: b.dir != "" && !b.closed, Warning: cmp.Or(b.warning, b.unsent)}
	if s := b.active; s != nil {
		view.Username = s.Username
		view.Connected = s.Owner != 0 && s.ctx.Err() == nil
		view.Pairing = !view.Connected && s.Owner == 0
		view.PairingID, view.Owner, view.OwnerName, view.telegramRules = s.PairingID, s.Owner, s.OwnerName, s.telegramRules
		if view.Pairing {
			s.expires = time.Now().Add(telegramPairingTime) // the setup window is still open
			view.Code = s.code
			view.Link = "https://t.me/" + s.Username + "?start=" + s.code
		}
	}
	return view
}

func (b *telegramBot) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodGet {
		if r.URL.Query().Has("health") {
			writeJSON(w, 200, b.health(r.Context()))
			return
		}
		writeJSON(w, 200, b.snapshot())
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, POST")
		writeError(w, 405, "Use GET or POST.")
		return
	}
	if b.dir == "" {
		writeError(w, 403, "Telegram requires Live mode.")
		return
	}
	if origin := r.Header.Get("Origin"); origin == "" || !isAllowedIntegrationOrigin(origin, r.Host) {
		writeError(w, 403, "Use the local workspace.")
		return
	}
	if media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); media != "application/json" {
		writeError(w, 415, "Expected JSON.")
		return
	}
	var req struct {
		Action    string `json:"action"`
		Token     string `json:"token"`
		PairingID string `json:"pairingID"`
		// What to change; a missing one stays as it is.
		People    *[]int64 `json:"people"`
		Addressed *bool    `json:"addressed"`
		Free      *[]int64 `json:"free"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF {
		writeError(w, 400, "Invalid Telegram settings.")
		return
	}
	b.change.Lock()
	defer b.change.Unlock()
	b.mu.Lock()
	current := b.active
	closed := b.closed || b.ctx.Err() != nil
	paired := current != nil && current.Owner != 0
	b.mu.Unlock()
	if closed {
		writeError(w, 503, "This agent has stopped.")
		return
	}
	switch req.Action {
	case "configure":
		if paired {
			writeError(w, 409, "Disconnect the existing bot before pairing another.")
			return
		}
		token := strings.TrimSpace(req.Token)
		if !telegramToken.MatchString(token) {
			writeError(w, 400, "Enter the bot token from BotFather.")
			return
		}
		var me telegramMe
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		if err := b.call(ctx, token, "getMe", struct{}{}, &me); err != nil {
			writeError(w, 502, err.Error())
			return
		}
		if !me.Bot || !telegramName.MatchString(me.Username) {
			writeError(w, 400, "Telegram could not verify the bot.")
			return
		}
		// A bot that worked elsewhere may still send its messages there.
		_ = b.call(ctx, token, "deleteWebhook", struct{}{}, nil)
		if current != nil {
			b.drop(current)
		}
		b.start(telegramState{Token: token, Username: me.Username, PairingID: randomID()})
	case "disconnect", "rules":
		if req.Token != "" || current == nil || req.PairingID != current.PairingID {
			writeError(w, 409, "Telegram setup changed. Reopen this card.")
			return
		}
		if req.Action == "disconnect" {
			if err := os.Remove(b.path()); err != nil && !errors.Is(err, os.ErrNotExist) {
				writeError(w, 500, "Could not remove saved Telegram settings.")
				return
			}
			b.drop(current)
			break
		}
		if problem := b.changeRules(current, req.People, req.Addressed, req.Free); problem != "" {
			writeError(w, 400, problem)
			return
		}
	default:
		writeError(w, 400, "Unknown Telegram action.")
		return
	}
	writeJSON(w, 200, b.snapshot())
}

// drop stops a session and waits until nothing of it runs.
func (b *telegramBot) drop(s *telegramSession) {
	b.mu.Lock()
	s.cancel()
	if b.active == s {
		b.active, b.warning, b.unsent = nil, "", ""
	}
	b.mu.Unlock()
	b.wg.Wait()
}

func (b *telegramBot) changeRules(s *telegramSession, people *[]int64, addressed *bool, free *[]int64) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if s != b.active || s.Owner == 0 {
		return "Pair the bot first."
	}
	next := s.telegramState
	if people != nil {
		next.People = uniqueIDs(*people, s.Owner)
		if slices.ContainsFunc(next.People, func(id int64) bool { return id < 100 }) {
			return "Telegram user IDs are numbers only. Each person can get theirs by messaging @userinfobot."
		}
	}
	if addressed != nil {
		next.Addressed = *addressed
	}
	if free != nil {
		next.Free = uniqueIDs(*free, 0)
		if slices.ContainsFunc(next.Free, func(id int64) bool { return id > -10000 }) {
			return "Group IDs start with a minus sign, like -1001234567890."
		}
	}
	if len(next.People) > maxChannelIDs || len(next.Free) > maxChannelIDs {
		return "That is too many. Add up to 200."
	}
	if err := b.save(next); err != nil {
		return err.Error()
	}
	s.telegramRules = next.telegramRules
	return ""
}

func uniqueIDs(ids []int64, without int64) (kept []int64) {
	for _, id := range ids {
		if id != without && !slices.Contains(kept, id) {
			kept = append(kept, id)
		}
	}
	return kept
}

type telegramMe struct {
	Bot      bool   `json:"is_bot"`
	Username string `json:"username"`
	ReadsAll bool   `json:"can_read_all_group_messages"`
}

// telegramHealth is whether the bot can work, by asking Telegram.
type telegramHealth struct {
	Checked      bool   `json:"checked"`
	TokenRevoked bool   `json:"tokenRevoked,omitempty"`
	PrivacyMode  bool   `json:"privacyMode,omitempty"` // in groups it only sees messages that address it
	Elsewhere    bool   `json:"elsewhere,omitempty"`   // another program gets its messages
	Username     string `json:"username,omitempty"`
}

func (b *telegramBot) health(ctx context.Context) telegramHealth {
	b.mu.Lock()
	s, warning := b.active, b.warning
	paired := s != nil && s.Owner != 0
	b.mu.Unlock()
	if !paired {
		return telegramHealth{}
	}
	h := telegramHealth{Username: s.Username, Elsewhere: warning == errTelegramConflict.Error()}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var me telegramMe
	switch err := b.call(ctx, s.Token, "getMe", struct{}{}, &me); err {
	case nil:
		h.Checked, h.PrivacyMode = true, !me.ReadsAll
	case errTelegramToken:
		h.Checked, h.TokenRevoked = true, true
		return h
	default:
		return h
	}
	var hook struct {
		URL string `json:"url"`
	}
	if b.call(ctx, s.Token, "getWebhookInfo", struct{}{}, &hook) == nil && hook.URL != "" {
		h.Elsewhere = true
	}
	return h
}
