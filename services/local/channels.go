package main

// The channels an agent answers in, besides Telegram (telegram.go): what is
// saved for each, and the API their cards use.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

var channelNames = []string{"imessage", "whatsapp_cloud", "discord", "slack", "buzz"}

// channelConfig is what the owner enters. Each adapter gets just its own
// credentials.
type channelConfig struct {
	Channel  string `json:"channel"`
	Owner    string `json:"owner"`
	Token    string `json:"token"`
	AppToken string `json:"appToken,omitempty"`
	// UserToken lets the agent read Slack as its owner.
	UserToken string `json:"userToken,omitempty"`
	Address   string `json:"address,omitempty"`
	channelRules
}

// channelRules say who it answers and where. They can change without the
// connection being made again.
type channelRules struct {
	People       []string `json:"people,omitempty"`       // others who may talk to it
	Roles        []string `json:"roles,omitempty"`        // Discord: anyone with one of these
	Places       []string `json:"places,omitempty"`       // the only channels it answers in; none means all
	Open         []string `json:"open,omitempty"`         // channels where anyone may talk to it
	Anyone       bool     `json:"anyone,omitempty"`       // WhatsApp: customers. Buzz: every member
	EveryMessage bool     `json:"everyMessage,omitempty"` // answer in channels without being addressed
	InChannel    bool     `json:"inChannel,omitempty"`    // Discord: no thread of its own for each conversation
	ReplyStyle   string   `json:"replyStyle,omitempty"`   // Discord: all | off; "" quotes the message once
	Home         string   `json:"home,omitempty"`         // the channel for routines; "" is the owner's own chat
	HomeName     string   `json:"homeName,omitempty"`
	HomeThread   string   `json:"homeThread,omitempty"` // Discord: a thread in that channel
	// Relay is where the owner hears that a colleague wrote in a Slack channel:
	// imessage, telegram, updates or "".
	Relay string `json:"relay,omitempty"`
	// Mentions are the pings Discord may send for a reply: everyone, roles,
	// users and replied. A missing one follows discordPings.
	Mentions map[string]bool `json:"mentions,omitempty"`
	Business string          `json:"business,omitempty"` // WhatsApp Business account ID
}

type channelRecord struct {
	channelConfig
	Path     string            `json:"path,omitempty"`
	Verify   string            `json:"verify,omitempty"`
	Verified bool              `json:"verified,omitempty"`
	Seen     []string          `json:"seen,omitempty"`
	Owed     []owedReply       `json:"owed,omitempty"`  // messages that wait for an answer
	Read     int64             `json:"read,omitempty"`  // iMessage: everything before this was read
	Facts    map[string]string `json:"facts,omitempty"` // what the provider said about it; never secret
}

// owedReply is a message somebody still waits for an answer to. One found when
// the app starts was cut off, and they are told.
type owedReply struct {
	ID     string `json:"id"`
	Place  string `json:"place"`
	Thread string `json:"thread,omitempty"`
}

const maxOwed = 200

func owe(list []owedReply, o owedReply) []owedReply {
	list = append(slices.Clone(list), o)
	return list[max(0, len(list)-maxOwed):]
}

func settle(list []owedReply, done owedReply) []owedReply {
	return slices.DeleteFunc(slices.Clone(list), func(o owedReply) bool { return o == done })
}

// inEachPlace keeps one for every conversation: nobody needs to hear it twice.
func inEachPlace(list []owedReply) (once []owedReply) {
	for _, o := range list {
		if !slices.ContainsFunc(once, func(p owedReply) bool { return p.Place == o.Place && p.Thread == o.Thread }) {
			once = append(once, o)
		}
	}
	return once
}

type channelView struct {
	Channel     string            `json:"channel"`
	Configured  bool              `json:"configured"`
	State       string            `json:"state"`
	Error       string            `json:"error,omitempty"`
	WebhookPath string            `json:"webhookPath,omitempty"`
	VerifyToken string            `json:"verifyToken,omitempty"`
	Owner       string            `json:"owner,omitempty"`
	Address     string            `json:"address,omitempty"`
	Rules       *channelRules     `json:"rules,omitempty"`
	Facts       map[string]string `json:"facts,omitempty"`
}

type channelManager struct {
	change  sync.Mutex // one change at a time; held while a provider is asked
	mu      sync.Mutex
	user    *agentUser // runs the channel programs
	dir     string
	ctx     context.Context
	closed  bool
	active  map[string]*channelSession
	client  *http.Client
	command func(context.Context, string) *exec.Cmd
	agent   channelAgent
	// customers is told when answering customers is turned on or off. The
	// agent then needs its settings written again.
	customers func()
	// notify tells the owner that someone wrote, on a channel or in Updates.
	notify func(where, title, text string)
	// slackNames has the names behind Slack's member IDs.
	slackNames sync.Map
}

func newChannelManager(ctx context.Context, dir string, agent channelAgent) *channelManager {
	return openChannels(ctx, dir, nil, agent, nil)
}

func openChannels(ctx context.Context, dir string, user *agentUser, agent channelAgent, client *http.Client) *channelManager {
	if client == nil {
		client = &http.Client{Timeout: 2 * time.Minute,
			Transport:     &http.Transport{MaxIdleConns: 8, IdleConnTimeout: 30 * time.Second, ResponseHeaderTimeout: 30 * time.Second},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	m := &channelManager{user: user, dir: dir, ctx: ctx, agent: agent, client: client, active: map[string]*channelSession{}}
	m.command = m.adapterCommand
	if dir == "" {
		return m
	}
	for _, name := range channelNames {
		if rec, ok := loadChannel(dir, name); ok {
			m.start(rec)
		}
	}
	return m
}

// adapterCommand runs one of the programs in integrations/ as the agent.
func (m *channelManager) adapterCommand(ctx context.Context, channel string) *exec.Cmd {
	script := "channel_chat.py"
	if channel == "buzz" {
		script = "channel_buzz.py"
	}
	c := exec.CommandContext(ctx, "/opt/hermes/.venv/bin/python", "-u", "/opt/azaris/integrations/"+script)
	setProcessGroup(c)
	runAs(m.user, c)
	c.Cancel = func() error { signalGroup(c, true); return nil }
	c.Env = []string{"PATH=/opt/hermes/.venv/bin:/usr/bin:/bin", "HOME=/tmp", "PYTHONDONTWRITEBYTECODE=1", "PYTHONPATH=/opt/hermes", "LANG=C.UTF-8"}
	c.Dir = "/tmp"
	return c
}

func channelFilePath(dir, name string) string {
	return filepath.Join(dir, managedStateDir, "channel-"+name+".json")
}

// loadChannel reads a saved channel. Records from before a channel took
// several people and places still load.
func loadChannel(dir, name string) (rec channelRecord, ok bool) {
	path := channelFilePath(dir, name)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
		return rec, false
	}
	data, err := readSecret(path)
	if err != nil || json.Unmarshal(data, &rec) != nil || rec.Channel != name {
		return rec, false
	}
	if name == "buzz" && rec.AppToken != "" { // once held the one channel
		rec.Places, rec.AppToken = append(rec.Places, strings.ToLower(rec.AppToken)), ""
	}
	if rec.problem() != "" {
		return rec, false
	}
	if name == "whatsapp_cloud" && (!agentIDPattern.MatchString(rec.Path) || len(rec.Verify) < 32) {
		return rec, false
	}
	return rec, true
}

// answersCustomers reports whether this agent takes messages from anyone who
// writes to its owner's business number.
func answersCustomers(dir string) bool {
	rec, ok := loadChannel(dir, "whatsapp_cloud")
	return ok && rec.Anyone
}

var channelIDs = map[string]struct {
	person, place, problem string
}{
	"slack":          {"[UW][A-Z0-9]{7,20}", "[CG][A-Z0-9]{7,20}", "A Slack member ID looks like U01ABC2DEF3, and a channel ID like C0123ABCDEF."},
	"discord":        {"[0-9]{15,21}", "[0-9]{15,21}", "Discord IDs are numbers only. Turn on Developer Mode in Discord, then right-click a person, role or channel and copy its ID."},
	"imessage":       {"[+][1-9][0-9]{6,14}", "", "Enter phone numbers with their country code, like +15550100199."},
	"whatsapp_cloud": {"[1-9][0-9]{6,14}", "", "Enter WhatsApp numbers with their country code and digits only, like 15550100199."},
	"buzz":           {"npub1[a-z0-9]{58}|[a-fA-F0-9]{64}", "[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}", "Buzz people are npub1… keys, and channels are IDs like ccc2bc1a-1f0e-4c7b-9a51-0d2f6c1b7e44."},
}

const maxChannelIDs = 200

// problem says what is wrong with a configuration, or "".
func (c channelConfig) problem() string {
	ids, known := channelIDs[c.Channel]
	if !known {
		return "Unknown channel."
	}
	match := func(pattern, value string) bool { ok, _ := regexp.MatchString("^("+pattern+")$", value); return ok }
	all := func(pattern string, values []string) bool {
		return len(values) <= maxChannelIDs && !slices.ContainsFunc(values, func(v string) bool { return !match(pattern, v) })
	}
	if validateSecretValue(c.Token, 12) != nil || (c.AppToken != "" && validateSecretValue(c.AppToken, 12) != nil) || (c.UserToken != "" && validateSecretValue(c.UserToken, 12) != nil) {
		return "Check the token. It should be one long line without spaces."
	}
	if c.Owner != "" && !match(ids.person, c.Owner) || !all(ids.person, c.People) {
		return ids.problem
	}
	if ids.place == "" && len(c.Places)+len(c.Open)+len(c.Home) > 0 {
		return "This channel has no places to choose."
	}
	if ids.place != "" && (!all(ids.place, c.Places) || !all(ids.place, c.Open) || !all(ids.place, slices.DeleteFunc([]string{c.Home}, func(s string) bool { return s == "" }))) {
		return ids.problem
	}
	if len(c.Roles) > 0 && (c.Channel != "discord" || !all(ids.person, c.Roles)) {
		return ids.problem
	}
	if len(c.HomeName) > 200 || !slices.Contains([]string{"", "all", "off"}, c.ReplyStyle) || (c.Business != "" && !match("[0-9]{5,24}", c.Business)) {
		return "Check these settings."
	}
	if !match("([0-9]{15,21})?", c.HomeThread) || !slices.Contains([]string{"", "imessage", "telegram", "updates"}, c.Relay) || len(c.Mentions) > len(discordPings) {
		return "Check these settings."
	}
	if c.UserToken != "" && (c.Channel != "slack" || !strings.HasPrefix(c.UserToken, "xoxp-")) {
		return "A Slack User OAuth token starts with xoxp-."
	}
	for name := range c.Mentions {
		if _, known := discordPings[name]; !known {
			return "Check these settings."
		}
	}
	switch c.Channel {
	case "slack":
		switch {
		case !strings.HasPrefix(c.Token, "xoxb-"):
			return "A Slack bot token starts with xoxb-."
		case !strings.HasPrefix(c.AppToken, "xapp-"):
			return "Slack also needs an app-level token. It starts with xapp-."
		case c.Owner == "":
			return "Add your own Slack member ID."
		}
	case "discord":
		if c.Owner == "" {
			return "Add your Discord user ID."
		}
	case "imessage":
		if !strings.HasPrefix(c.Token, "ApiKey_") {
			return "An Inkbox key starts with ApiKey_."
		}
		if !match("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", c.Address) {
			return "Check the Inkbox identity ID."
		}
		if c.Owner == "" {
			return "Add your own phone number."
		}
	case "whatsapp_cloud":
		switch {
		case !match("[0-9]{5,24}", c.Address):
			return "The phone number ID is the long number under API Setup, not the phone number itself (digits only)."
		case len(c.AppToken) < 16:
			return "Paste a permanent access token and your app's App secret."
		case c.Owner == "" && !c.Anyone:
			return "Add your own WhatsApp number."
		}
	case "buzz":
		switch {
		case !match("nsec1[a-z0-9]{58}|[a-fA-F0-9]{64}", c.Token):
			return "The agent's private key starts with nsec1."
		case !match("https://[a-zA-Z0-9-]+[.]communities[.]buzz[.]xyz/?", c.Address):
			return "The community relay URL looks like https://yourteam.communities.buzz.xyz."
		case c.Owner == "":
			return "Add your own npub."
		}
	}
	return ""
}

// tidy trims what people paste and drops repeats.
func (c *channelConfig) tidy() {
	for _, s := range []*string{&c.Owner, &c.Token, &c.AppToken, &c.UserToken, &c.Address, &c.Home, &c.HomeName, &c.HomeThread, &c.Business} {
		*s = strings.TrimSpace(*s)
	}
	for _, list := range []*[]string{&c.People, &c.Roles, &c.Places, &c.Open} {
		var kept []string
		for _, v := range *list {
			if v = strings.TrimSpace(v); v != "" && v != c.Owner && !slices.Contains(kept, v) {
				kept = append(kept, v)
			}
		}
		*list = kept
	}
	if c.Channel == "buzz" {
		c.Home = strings.ToLower(c.Home)
		for i := range c.Places {
			c.Places[i] = strings.ToLower(c.Places[i])
		}
	}
}

func (m *channelManager) save(c channelRecord) error {
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return writeSecret(channelFilePath(m.dir, c.Channel), data)
}

func (m *channelManager) session(name string) *channelSession {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.active[name]
}

func (m *channelManager) Close() {
	m.mu.Lock()
	m.closed = true
	active := slices.Collect(maps.Values(m.active))
	m.mu.Unlock()
	for _, s := range active {
		s.cancel()
	}
	for _, s := range active {
		<-s.done
	}
	m.client.CloseIdleConnections()
}

func (m *channelManager) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, 200, m.view())
		return
	}
	if m.dir == "" {
		writeError(w, 403, "Channels require Live mode.")
		return
	}
	var req struct {
		Action string `json:"action"`
		channelConfig
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil || d.Decode(&struct{}{}) != io.EOF || !slices.Contains(channelNames, req.Channel) {
		writeError(w, 400, "Invalid channel request.")
		return
	}
	m.change.Lock()
	defer m.change.Unlock()
	m.mu.Lock()
	closed := m.closed
	m.mu.Unlock()
	if closed {
		writeError(w, 503, "This agent is stopping. Try again in a moment.")
		return
	}
	var err error
	req.tidy()
	switch req.Action {
	case "connect":
		err = m.connect(r.Context(), req.channelConfig)
	case "check":
		var found any
		if found, err = m.check(r.Context(), req.channelConfig); err == nil {
			view := m.view()
			view["found"] = found
			writeJSON(w, 200, view)
			return
		}
	case "disconnect":
		err = m.disconnect(req.Channel)
	default:
		err = badChannel("Unknown channel action.")
	}
	var bad badChannel
	switch {
	case errors.As(err, &bad):
		writeError(w, 400, string(bad))
	case err != nil:
		log.Printf("channels: could not change %s (%T)", req.Channel, err)
		writeError(w, 500, "Could not update the saved channel.")
	default:
		writeJSON(w, 200, m.view())
	}
}

// badChannel is a problem with what the owner entered, in words for them.
type badChannel string

func (e badChannel) Error() string { return string(e) }

// connect saves a channel. A blank token keeps the stored one, so rules can
// change without it.
func (m *channelManager) connect(ctx context.Context, c channelConfig) error {
	old := m.session(c.Channel)
	pasted := c.UserToken != ""
	var before channelRecord
	if old != nil {
		before = old.record()
		if c.Token == "" {
			c.Token = before.Token
		}
		if c.AppToken == "" && c.Channel != "buzz" {
			c.AppToken = before.AppToken
		}
		if c.UserToken == "" {
			c.UserToken = before.UserToken
		}
		if c.Address == "" {
			c.Address = before.Address
		}
	}
	if c.Channel == "slack" && strings.HasPrefix(c.Token, "xoxb-") {
		if err := m.findSlackPeople(ctx, &c); err != nil {
			return err
		}
		c.tidy()
	}
	rec := channelRecord{channelConfig: c, Facts: map[string]string{}}
	sameLine := old != nil && before.Token == c.Token && before.AppToken == c.AppToken && before.Address == c.Address && before.Owner == c.Owner
	if old != nil && before.Address == c.Address {
		rec.Path, rec.Verify, rec.Verified = before.Path, before.Verify, before.Verified
		rec.Seen, rec.Owed, rec.Read = before.Seen, before.Owed, before.Read
		rec.Facts = maps.Clone(before.Facts)
		if rec.Facts == nil {
			rec.Facts = map[string]string{}
		}
	}
	if c.Channel == "whatsapp_cloud" && rec.Path == "" {
		rec.Path, rec.Verify = randomID(), "azaris_"+randomID()
	}
	if c.Channel == "discord" && c.Owner == "" && c.Token != "" {
		if err := m.inspectDiscord(ctx, &rec); err != nil {
			return err
		}
	}
	if problem := rec.problem(); problem != "" {
		return badChannel(problem)
	}
	if err := m.inspect(ctx, &rec, sameLine); err != nil {
		return err
	}
	if err := m.inspectReader(ctx, &rec, pasted); err != nil {
		return err
	}
	if sameLine && c.Channel == "buzz" && !slices.Equal(before.Places, rec.Places) {
		// Its program has to look in other channels now.
		var err error
		if sameLine, err = old.lookIn(ctx, rec.Places); err != nil {
			return err
		}
	}
	if err := m.save(rec); err != nil {
		return err
	}
	if sameLine && old.running() {
		old.follow(rec)
	} else {
		if old != nil {
			old.retire()
			<-old.done
			if before.Address == c.Address { // it went on until now
				last := old.record()
				rec.Seen, rec.Owed, rec.Read = last.Seen, last.Owed, last.Read
			}
		}
		m.mu.Lock()
		m.start(rec)
		m.mu.Unlock()
	}
	if before.Anyone != rec.Anyone && c.Channel == "whatsapp_cloud" && m.customers != nil {
		m.customers()
	}
	return nil
}

// inspect asks the provider about what is being saved. A refusal stops the
// save. Without an answer Slack and Discord are saved anyway, WhatsApp isn't.
func (m *channelManager) inspect(ctx context.Context, rec *channelRecord, sameLine bool) error {
	switch rec.Channel {
	case "slack":
		if !sameLine {
			return m.inspectSlack(ctx, rec)
		}
	case "discord":
		return m.inspectDiscord(ctx, rec)
	case "whatsapp_cloud":
		return m.inspectWhatsApp(ctx, rec)
	}
	return nil
}

// check looks at a channel without changing how it runs.
func (m *channelManager) check(ctx context.Context, c channelConfig) (any, error) {
	s := m.session(c.Channel)
	rec := channelRecord{channelConfig: c}
	if s != nil && c.Token == "" {
		rec = s.record()
	}
	if rec.Token == "" {
		return nil, badChannel("Paste the bot token first.")
	}
	if rec.Facts == nil {
		rec.Facts = map[string]string{}
	}
	var found any
	var err error
	switch c.Channel {
	case "slack":
		found, err = m.lookAtSlack(ctx, rec.Token, cmp.Or(c.Owner, rec.Owner))
	case "discord":
		if err = m.inspectDiscord(ctx, &rec); err == nil {
			found, err = m.discordPlaces(ctx, rec.Token)
		}
	case "whatsapp_cloud":
		err = m.inspectWhatsApp(ctx, &rec)
	default:
		return nil, badChannel("This channel has nothing to check.")
	}
	if s != nil && c.Token == "" && c.Channel != "slack" {
		s.learn(rec.Facts)
	}
	return found, err
}

func (m *channelManager) disconnect(name string) error {
	old := m.session(name)
	if old != nil {
		// First: a reply that ends now would save the credentials again.
		old.retire()
		<-old.done
	}
	if err := os.Remove(channelFilePath(m.dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if old == nil {
		return nil
	}
	m.mu.Lock()
	delete(m.active, name)
	m.mu.Unlock()
	if old.record().Anyone && name == "whatsapp_cloud" && m.customers != nil {
		m.customers()
	}
	return nil
}

func (m *channelManager) view() map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	views := make([]channelView, 0, len(channelNames))
	for _, name := range channelNames {
		v := channelView{Channel: name, State: "disconnected"}
		if s := m.active[name]; s != nil {
			rec := s.record()
			s.mu.Lock()
			v.State, v.Error = s.state, cmp.Or(s.problem, s.unsent)
			s.mu.Unlock()
			v.Configured, v.Owner, v.Address, v.Rules, v.Facts = true, rec.Owner, rec.Address, &rec.channelRules, rec.Facts
			if rec.Path != "" {
				v.WebhookPath, v.VerifyToken = "/hooks/whatsapp/"+rec.Path, rec.Verify
			}
		}
		views = append(views, v)
	}
	return map[string]any{"enabled": m.dir != "" && !m.closed, "channels": views}
}
