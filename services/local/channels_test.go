package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// testAgent answers every message with say, and keeps what it heard.
type testAgent struct {
	mu    sync.Mutex
	heard []channelMessage
	knows map[string]bool
	files map[string]string
	picks []string
	say   func(m channelMessage) channelReply
}

func (a *testAgent) take(ctx context.Context, m channelMessage, post channelPost) func() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.heard = append(a.heard, m)
	return func() bool {
		if a.say != nil {
			post(ctx, a.say(m))
		}
		return true
	}
}
func (a *testAgent) known(_, key string) bool { return a.knows[key] }
func (a *testAgent) answer(_ context.Context, id, answer string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.picks = append(a.picks, id+"="+answer)
	return true
}
func (a *testAgent) open(f chatFile) (io.ReadCloser, error) {
	return io.NopCloser(strings.NewReader(a.files[f.ID])), nil
}
func (a *testAgent) name() string { return "Robin" }
func (a *testAgent) all() []channelMessage {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.heard)
}

func answering(text string) *testAgent {
	return &testAgent{say: func(channelMessage) channelReply { return channelReply{text: text} }}
}

func channelTestManager(t *testing.T, agent channelAgent, serve telegramTransport) *channelManager {
	t.Helper()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, managedStateDir), 0700); err != nil {
		t.Fatal(err)
	}
	if serve == nil {
		serve = func(*http.Request) (*http.Response, error) { return nil, io.EOF }
	}
	m := openChannels(context.Background(), dir, nil, agent, &http.Client{Transport: serve})
	m.command = func(ctx context.Context, _ string) *exec.Cmd { return exec.CommandContext(ctx, "cat") }
	t.Cleanup(m.Close)
	return m
}

func channelRequest(t *testing.T, m *channelManager, body string, code int) string {
	t.Helper()
	method := "POST"
	if body == "" {
		method = "GET"
	}
	r := httptest.NewRequest(method, "/api/channels", strings.NewReader(body))
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	if w.Code != code {
		t.Fatalf("expected %d, got %d (%s)", code, w.Code, w.Body)
	}
	return w.Body.String()
}

func jsonAnswer(data string) *http.Response {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(data))}
}

const (
	buzzOwner = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	buzzRoom  = "10000000-0000-0000-0000-000000000000"
)

func TestChannelValidation(t *testing.T) {
	off := newChannelManager(context.Background(), "", nil)
	channelRequest(t, off, `{"action":"connect"}`, 403)
	if !strings.Contains(channelRequest(t, off, "", 200), `"enabled":false`) {
		t.Fatal("enabled outside Live")
	}
	m := channelTestManager(t, nil, nil)
	for _, body := range []string{
		`{"action":"disconnect","channel":"../token"}`, `{"action":"connect","channel":"slack","owner":"*"}`,
		`{"action":"connect","channel":"telegram"}`, `{"action":"disconnect","channel":"slack","extra":true}`,
		`{"action":"disconnect","channel":"slack"}{}`, `{"action":"nothing","channel":"slack"}`,
	} {
		channelRequest(t, m, body, 400)
	}
	for _, c := range []channelConfig{
		{Channel: "slack", Owner: "U12345678", Token: "xoxb-" + strings.Repeat("A", 20), AppToken: "xapp-" + strings.Repeat("B", 20)},
		{Channel: "discord", Owner: "12345678901234567", Token: "example-test-token"},
		{Channel: "whatsapp_cloud", Owner: "15551234567", Token: "example-access-token", AppToken: "example-signing-secret", Address: "12345678"},
		{Channel: "buzz", Owner: buzzOwner, Token: strings.Repeat("b", 64), Address: "https://team.communities.buzz.xyz", channelRules: channelRules{Places: []string{buzzRoom}}},
	} {
		if p := c.problem(); p != "" {
			t.Errorf("rejected %s: %s", c.Channel, p)
		}
		for name, spoil := range map[string]func(*channelConfig){
			"someone":  func(c *channelConfig) { c.People = []string{"*"} },
			"no owner": func(c *channelConfig) { c.Owner = "" },
			"role":     func(c *channelConfig) { c.Roles = []string{"everyone"} },
			"place":    func(c *channelConfig) { c.Home = "https://localhost/" },
			"token":    func(c *channelConfig) { c.Token = "a b" },
		} {
			bad := c
			if spoil(&bad); bad.problem() == "" {
				t.Errorf("%s took a bad %s", c.Channel, name)
			}
		}
	}
	buzz := channelConfig{Channel: "buzz", Owner: buzzOwner, Token: strings.Repeat("b", 64), Address: "https://localhost/"}
	if buzz.problem() == "" {
		t.Error("accepted a relay of somebody else")
	}
}

// Only the owner's own ID ever makes a message the owner's.
func TestWhoGetsAnAnswer(t *testing.T) {
	slack := channelConfig{Channel: "slack", Owner: "UOWNER", channelRules: channelRules{People: []string{"UFRIEND"}}}
	with := func(c channelConfig, change func(*channelConfig)) channelConfig { change(&c); return c }
	business := channelConfig{Channel: "whatsapp_cloud", Owner: "15550001", channelRules: channelRules{Anyone: true}}
	for _, test := range []struct {
		name   string
		c      channelConfig
		e      channelEvent
		access string // "-" is no answer
		key    string
	}{
		{"the owner in private", slack, channelEvent{Sender: "UOWNER", Private: true}, "", "UOWNER"},
		{"a friend in private", slack, channelEvent{Sender: "UFRIEND", Private: true}, accessGuest, "UFRIEND"},
		{"a friend called like the owner", slack, channelEvent{Sender: "UFRIEND", Name: "UOWNER", Private: true}, accessGuest, "UFRIEND"},
		{"a stranger in private", slack, channelEvent{Sender: "UOTHER", Private: true}, "-", ""},
		{"nobody", with(slack, func(c *channelConfig) { c.Owner = "" }), channelEvent{Private: true}, "-", ""},
		{"the owner in a channel", slack, channelEvent{Sender: "UOWNER", Place: "C1", Mentioned: true}, accessShared, "in:C1"},
		{"the owner, not to it", slack, channelEvent{Sender: "UOWNER", Place: "C1"}, "-", ""},
		{"the owner in its thread", slack, channelEvent{Sender: "UOWNER", Place: "C1", Thread: "known"}, accessShared, "in:C1:known"},
		{"the owner in another thread", slack, channelEvent{Sender: "UOWNER", Place: "C1", Thread: "new"}, "-", ""},
		{"a friend in a channel", slack, channelEvent{Sender: "UFRIEND", Place: "C1", Mentioned: true}, accessGuest, "in:C1"},
		{"a stranger in a channel", slack, channelEvent{Sender: "UOTHER", Place: "C1", Mentioned: true}, "-", ""},
		{"a stranger in an open channel", with(slack, func(c *channelConfig) { c.Open = []string{"C1"} }), channelEvent{Sender: "UOTHER", Place: "C1", Mentioned: true}, accessGuest, "in:C1"},
		{"a channel that isn't chosen", with(slack, func(c *channelConfig) { c.Places = []string{"C2"} }), channelEvent{Sender: "UOWNER", Place: "C1", Mentioned: true}, "-", ""},
		{"a role", with(slack, func(c *channelConfig) { c.Channel, c.Roles = "discord", []string{"77"} }), channelEvent{Sender: "UOTHER", Roles: []string{"77"}, Place: "C1", Mentioned: true}, accessGuest, "in:C1"},
		{"the owner of the business", business, channelEvent{Sender: "15550001", Private: true}, "", "15550001"},
		{"a customer", business, channelEvent{Sender: "15559999", Private: true}, accessCustomer, "15559999"},
	} {
		m, ok := test.c.admit(test.e, func(key string) bool { return key == "in:C1:known" })
		if ok != (test.access != "-") || (ok && (m.access != test.access || m.key != test.key)) {
			t.Errorf("%s: %v %+v", test.name, ok, m)
		}
	}
}

func TestBuzzPerson(t *testing.T) {
	const npub, plain = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg", "7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e"
	if buzzPerson(npub) != plain || buzzPerson(strings.ToUpper(plain)) != plain || buzzPerson(npub[:62]+"q") != "" || buzzPerson("you") != "" {
		t.Fatal(buzzPerson(npub))
	}
}

func TestInkboxInbound(t *testing.T) {
	start := time.Now().Add(-time.Minute)
	const owner, friend = "+15551234567", "+15557654321"
	c := channelConfig{Channel: "imessage", Token: "ApiKey_" + randomID(), Owner: owner, Address: "10000000-0000-0000-0000-000000000000", channelRules: channelRules{People: []string{friend}}}
	if c.problem() != "" {
		t.Fatal("bad fixture")
	}
	msg := inkboxMessage{ID: "first", Remote: owner, Direction: "inbound", Text: "Hello", Conversation: "abc", Created: time.Now()}
	other := msg
	other.ID, other.Remote, other.Conversation, other.Text = "second", friend, "def", "Hi"
	messages := []inkboxMessage{msg, msg, other}
	for _, edit := range []func(*inkboxMessage){
		func(x *inkboxMessage) { x.Blocked = true }, func(x *inkboxMessage) { x.Group = true }, func(x *inkboxMessage) { x.Direction = "outbound" }, func(x *inkboxMessage) { x.Remote = "+15559876543" }, func(x *inkboxMessage) { x.Sender = "+15559876543" }, func(x *inkboxMessage) { x.Created = start.Add(-time.Minute) },
	} {
		copy := msg
		copy.ID = randomID()
		edit(&copy)
		messages = append(messages, copy)
	}
	body, _ := json.Marshal(messages)
	var mu sync.Mutex
	sent := map[string]string{}
	agent := answering("**reply**")
	m := channelTestManager(t, agent, func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("X-API-Key") != c.Token || r.URL.Host != "inkbox.ai" || r.URL.Query().Get("agent_identity_id") != c.Address {
			t.Error("unexpected destination")
		}
		if r.Method == "GET" {
			return jsonAnswer(string(body)), nil
		}
		var out map[string]string
		json.NewDecoder(r.Body).Decode(&out)
		if strings.HasSuffix(r.URL.Path, "/messages") {
			mu.Lock()
			sent[out["conversation_id"]] += out["text"]
			mu.Unlock()
		}
		return jsonAnswer("{}"), nil
	})
	s := &channelSession{manager: m, ctx: context.Background(), rec: channelRecord{channelConfig: c}, wire: newBuzzWire()}
	defer s.answers.Wait() // it writes in the test's folder
	if s.readInbox(start) != nil || s.readInbox(start) != nil {
		t.Fatal("inbox")
	}
	s.answers.Wait()
	heard := agent.all()
	if len(heard) != 2 || heard[0].access != "" || heard[1].access != accessGuest || heard[1].from != friend {
		t.Fatalf("heard %+v", heard)
	}
	if len(sent) != 2 || sent["abc"] != "reply" || sent["def"] != "reply" {
		t.Fatalf("sent %v", sent)
	}
	if at, ok := s.target(); !ok || at.ID != "imessage" {
		t.Fatal("the owner's conversation isn't known")
	}
}

type metaHook struct {
	t      *testing.T
	reg    *agentRegistry
	secret string
}

func (h metaHook) call(method, path, body, key string, code int) string {
	h.t.Helper()
	w := httptest.NewRecorder()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(body))
	r.Header.Set("X-Hub-Signature-256", "sha256="+hex.EncodeToString(mac.Sum(nil)))
	h.reg.receiveWhatsApp(w, r)
	if w.Code != code {
		h.t.Fatalf("hook expected %d got %d", code, w.Code)
	}
	return w.Body.String()
}

func TestWhatsAppWebhook(t *testing.T) {
	const token, secret, proof = "example-access-token", "example-signing-secret", "appsecret_proof"
	sent := make(chan string, 9)
	agent := answering("**hello**")
	m := channelTestManager(t, agent, func(r *http.Request) (*http.Response, error) {
		if r.URL.Host == "lookaside.fbsbx.com" {
			return jsonAnswer("the picture"), nil
		}
		if r.Header.Get("Authorization") != "Bearer "+token || r.URL.Host != "graph.facebook.com" {
			t.Error("wrong destination")
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "/media1"):
			return jsonAnswer(`{"url":"https://lookaside.fbsbx.com/x","file_size":11}`), nil
		case r.Method == "GET":
			if r.URL.Query().Get(proof) == "" {
				t.Error("no proof of the app secret")
			}
			return jsonAnswer(`{"id":"12345678","display_phone_number":"+1 555 0100","verified_name":"Example Shop"}`), nil
		}
		b, _ := io.ReadAll(r.Body)
		if !bytes.Contains(b, []byte(`"status":"read"`)) {
			sent <- string(b)
		}
		return jsonAnswer("{}"), nil
	})
	settings := 0
	m.customers = func() { settings++ }
	data := channelRequest(t, m, `{"action":"connect","channel":"whatsapp_cloud","owner":"15551234567","address":"12345678","token":"`+token+`","appToken":"`+secret+`"}`, 200)
	if strings.Contains(data, token) || strings.Contains(data, secret) || !strings.Contains(data, "Example Shop") {
		t.Fatal("leaked credentials, or doesn't name the number")
	}
	s := m.session("whatsapp_cloud")
	rec := s.record()
	reg := &agentRegistry{}
	reg.slots = []*agentSlot{nil, {server: &server{workspace: &workspace{channels: m}}}}
	hook := metaHook{t, reg, secret}
	path := "/hooks/whatsapp/" + rec.Path
	hook.call("GET", "/api/status", "", "", 404)
	hook.call("GET", path+"?hub.mode=subscribe&hub.challenge=42&hub.verify_token=wrong", "", "", 403)
	check := path + "?hub.mode=subscribe&hub.challenge=42&hub.verify_token=" + rec.Verify
	if hook.call("GET", check, "", "", 200) != "42" {
		t.Fatal("bad challenge")
	}
	eventually(t, "it is connected", func() bool { return strings.Contains(channelRequest(t, m, "", 200), `"state":"connected"`) })
	ts := time.Now().Unix()
	payload := fmt.Sprintf(`{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages","value":{"metadata":{"phone_number_id":"12345678"},"contacts":[{"wa_id":"15559999999","profile":{"name":"Sam"}}],"messages":[{"id":"one","from":"15551234567","timestamp":"%d","type":"text","text":{"body":"hi"}}]}}]}]}`, ts)
	id := func(id string) string { return strings.Replace(payload, `"one"`, `"`+id+`"`, 1) }
	stranger := func(name string) string {
		return strings.Replace(id(name), `"from":"15551234567"`, `"from":"15559999999"`, 1)
	}
	hook.call("POST", path, id("unsigned"), "wrong", 403)
	hook.call("POST", path, stranger("sender"), secret, 200)
	hook.call("POST", path, strings.Replace(id("recipient"), "12345678", "00000000", 1), secret, 200)
	hook.call("POST", path, strings.Replace(id("ancient"), fmt.Sprint(ts), "1000000000", 1), secret, 200)
	hook.call("POST", path, payload, secret, 200)
	hook.call("POST", path, payload, secret, 200)
	if b := <-sent; !strings.Contains(b, `"to":"15551234567"`) || !strings.Contains(b, "*hello*") {
		t.Fatal("wrong response", b)
	}
	// Turning customers on takes effect at once, and keeps the connection.
	channelRequest(t, m, `{"action":"connect","channel":"whatsapp_cloud","owner":"15551234567","anyone":true}`, 200)
	if m.session("whatsapp_cloud") != s || settings != 1 || !answersCustomers(m.dir) {
		t.Fatal("the rules were not followed")
	}
	picture := strings.Replace(stranger("picture"), `"type":"text","text":{"body":"hi"}`, `"type":"image","image":{"id":"media1","mime_type":"image/jpeg","caption":"Is this yours?"}`, 1)
	hook.call("POST", path, picture, secret, 200)
	<-sent
	heard := agent.all()
	if len(heard) != 2 || heard[0].access != "" || heard[1].access != accessCustomer || heard[1].from != "Sam (+15559999999)" || heard[1].text != "Is this yours?" {
		t.Fatalf("heard %+v", heard)
	}
	f, err := heard[1].files[0].open(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if raw, _ := io.ReadAll(f); string(raw) != "the picture" || heard[1].files[0].name != "image.jpg" {
		t.Fatal("wrong picture")
	}
	channelRequest(t, m, `{"action":"disconnect","channel":"whatsapp_cloud"}`, 200)
	hook.call("GET", check, "", "", 404)
	if _, err := os.Stat(channelFilePath(m.dir, "whatsapp_cloud")); !os.IsNotExist(err) || settings != 2 {
		t.Fatal("credentials retained")
	}
}

func TestMetaSaysWhatToFix(t *testing.T) {
	m := channelTestManager(t, nil, func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 400, Body: io.NopCloser(strings.NewReader(`{"error":{"message":"Error validating access token: private words","code":190}}`))}, nil
	})
	out := channelRequest(t, m, `{"action":"connect","channel":"whatsapp_cloud","owner":"15551234567","address":"12345678","token":"example-access-token","appToken":"example-signing-secret"}`, 400)
	if !strings.Contains(out, "rejected the access token") || strings.Contains(out, "private words") || m.session("whatsapp_cloud") != nil {
		t.Fatal(out)
	}
}

func TestChannelProcess(t *testing.T) {
	if os.Getenv("CHANNEL_TEST_CHILD") != "1" {
		return
	}
	var c map[string]any
	decoder := json.NewDecoder(os.Stdin)
	if decoder.Decode(&c) != nil || c["token"] == "" || c["owner"] != nil {
		os.Exit(3)
	}
	say := func(v any) { b, _ := json.Marshal(v); fmt.Println(string(b)) }
	say(map[string]any{"type": "ready"})
	if c["channel"] == "buzz" {
		say(channelEvent{Type: "message", ID: "a", Text: "question", Sender: buzzOwner, Place: buzzRoom, PlaceName: "general", Mentioned: true})
		var r buzzRequest
		if decoder.Decode(&r) != nil || r.Op != "send" || r.Place != buzzRoom || r.ReplyTo != "a" || r.Text != "answer [redacted]" {
			os.Exit(4)
		}
		say(map[string]any{"type": "answer", "id": r.ID, "event": "b"})
		if decoder.Decode(&r) != nil || r.File == nil || r.File.Name != "a.txt" || r.File.Data != "aGk=" {
			os.Exit(5)
		}
		say(map[string]any{"type": "answer", "id": r.ID, "event": "c"})
	} else {
		say(channelEvent{Type: "message", ID: "a", Text: "question", Sender: "123456789012345678", Place: "1", Private: true})
	}
	io.Copy(io.Discard, os.Stdin)
	os.Exit(0)
}

func childAdapter(ctx context.Context, _ string) *exec.Cmd {
	c := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestChannelProcess$")
	c.Env = append(os.Environ(), "CHANNEL_TEST_CHILD=1")
	return c
}

func TestBuzzSendsThroughItsProgram(t *testing.T) {
	secret := strings.Repeat("b", 64)
	agent := &testAgent{files: map[string]string{"f": "hi"}}
	agent.say = func(channelMessage) channelReply {
		return channelReply{text: "answer " + secret, files: []chatFile{{ID: "f", Name: "a.txt", Size: 2}}}
	}
	m := channelTestManager(t, agent, nil)
	m.command = childAdapter
	channelRequest(t, m, `{"action":"connect","channel":"buzz","owner":"`+buzzOwner+`","token":"`+secret+`","address":"https://team.communities.buzz.xyz","places":["`+buzzRoom+`"]}`, 200)
	s := m.session("buzz")
	eventually(t, "both parts arrive", func() bool {
		s.wire.mu.Lock()
		defer s.wire.mu.Unlock()
		return s.wire.next == 2 && len(s.wire.waits) == 0
	})
	s.answers.Wait()
	if heard := agent.all(); len(heard) != 1 || heard[0].access != accessShared || heard[0].key != "in:"+buzzRoom+":a" || heard[0].title != "general · question" {
		t.Fatalf("heard %+v", heard)
	}
	if s.record().Token != secret || strings.Contains(channelRequest(t, m, "", 200), secret) || strings.Contains(channelRequest(t, m, "", 200), "could not be sent") {
		t.Fatal("state")
	}
	info, err := os.Stat(channelFilePath(m.dir, "buzz"))
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("credential file permissions")
	}
	data, _ := os.ReadFile(channelFilePath(m.dir, "buzz"))
	if bytes.Contains(data, []byte("question")) || !bytes.Contains(data, []byte(`"seen":["a"]`)) {
		t.Fatal("bad receipt storage")
	}
}

// discordServer plays Discord for a bot named Robin.
func discordFake(t *testing.T, sent chan<- string) telegramTransport {
	return func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "discord.com" || r.Header.Get("Authorization") != "Bot example-test-token" {
			t.Errorf("wrong destination %s", r.URL)
		}
		path := strings.TrimPrefix(r.URL.Path, "/api/v10")
		switch {
		case path == "/users/@me":
			return jsonAnswer(`{"id":"5","username":"Robin"}`), nil
		case path == "/applications/@me":
			return jsonAnswer(`{"id":"9","flags":524288,"owner":{"id":"123456789012345678","username":"sam"}}`), nil
		case path == "/users/@me/guilds":
			return jsonAnswer(`[{"id":"7","name":"Home"}]`), nil
		case path == "/guilds/7":
			return jsonAnswer(`{"id":"7","name":"Home","roles":[{"id":"7","permissions":"3072"}]}`), nil
		case path == "/guilds/7/channels":
			return jsonAnswer(`[{"id":"71","name":"private","type":0,"permission_overwrites":[{"id":"7","type":0,"allow":"0","deny":"1024"}]},{"id":"72","name":"general","type":0,"position":2},{"id":"73","name":"voice","type":2}]`), nil
		case strings.HasPrefix(path, "/guilds/7/members/"):
			return jsonAnswer(`{"roles":[]}`), nil
		case strings.HasSuffix(path, "/typing"):
			return jsonAnswer(``), nil
		case strings.HasSuffix(path, "/threads"):
			return jsonAnswer(`{"id":"88"}`), nil
		}
		b, _ := io.ReadAll(r.Body)
		sent <- path + " " + string(b)
		if strings.HasSuffix(path, "/messages") {
			return jsonAnswer(`{"id":"501"}`), nil
		}
		return jsonAnswer("{}"), nil
	}
}

func TestDiscordFindsItsOwnerAndPlaces(t *testing.T) {
	sent := make(chan string, 9)
	agent := &testAgent{}
	agent.say = func(channelMessage) channelReply { return channelReply{text: strings.Repeat("word ", 500)} }
	m := channelTestManager(t, agent, discordFake(t, sent))
	m.command = childAdapter
	out := channelRequest(t, m, `{"action":"connect","channel":"discord","token":"example-test-token"}`, 200)
	for _, want := range []string{`"owner":"123456789012345678"`, `"ownerName":"sam"`, `"content":"on"`, "client_id=9"} {
		if !strings.Contains(out, want) {
			t.Errorf("no %s in %s", want, out)
		}
	}
	if out = channelRequest(t, m, `{"action":"check","channel":"discord"}`, 200); !strings.Contains(out, `"found":{"channels":[{"id":"72","name":"general","server":"Home"}],"pick":"72"}`) {
		t.Fatal(out)
	}
	for range 2 { // 2500 characters are two messages
		if got := <-sent; !strings.HasPrefix(got, "/channels/1/messages ") {
			t.Fatal(got)
		}
	}
	// In a server each conversation gets a thread of its own.
	s := m.session("discord")
	s.hear(channelEvent{ID: "b", Text: "hello", Sender: "123456789012345678", Place: "72", PlaceName: "general", Mentioned: true})
	if got := <-sent; !strings.HasPrefix(got, "/channels/88/messages ") {
		t.Fatal(got)
	}
	if heard := agent.all(); heard[1].key != "in:88" || heard[1].access != accessShared {
		t.Fatalf("heard %+v", heard)
	}
	<-sent
	if _, err := s.tell(t.Context(), channelReply{text: "news"}); err == nil {
		t.Fatal("the fake opens no private chats")
	}
	<-sent
	channelRequest(t, m, `{"action":"connect","channel":"discord","owner":"123456789012345678","home":"720000000000000000","homeName":"general"}`, 200)
	posted := ""
	at, err := s.tell(t.Context(), channelReply{text: "news", sent: func(id string) { posted = id }})
	if got := <-sent; err != nil || posted != "501" || !strings.HasPrefix(got, "/channels/720") || at.key != "in:720000000000000000" || !at.shared {
		t.Fatalf("%+v %v", at, err)
	}
}

func TestSlackSpeaksInThreads(t *testing.T) {
	sent := make(chan string, 9)
	agent := &testAgent{files: map[string]string{"f": "hi"}}
	agent.say = func(channelMessage) channelReply {
		return channelReply{text: "**Done** <!channel>", files: []chatFile{{ID: "f", Name: "a.txt", Size: 2}}}
	}
	m := channelTestManager(t, agent, func(r *http.Request) (*http.Response, error) {
		if !hostIs(r.URL.String(), "slack.com") {
			t.Error("wrong destination")
		}
		r.ParseForm()
		switch method := strings.TrimPrefix(r.URL.Path, "/api/"); method {
		case "auth.test":
			return jsonAnswer(`{"ok":true,"team":"Example","user_id":"UBOT"}`), nil
		case "users.info":
			return jsonAnswer(`{"ok":true,"user":{"id":"U12345678","name":"sam"}}`), nil
		case "users.conversations":
			return jsonAnswer(`{"ok":true,"channels":[{"id":"C1","name":"team"},{"id":"C2","name":"general","is_general":true}]}`), nil
		case "files.getUploadURLExternal":
			return jsonAnswer(`{"ok":true,"upload_url":"https://files.slack.com/up","file_id":"F1"}`), nil
		case "chat.postMessage", "files.completeUploadExternal":
			sent <- method + " " + r.Form.Encode()
		}
		return jsonAnswer(`{"ok":true,"ts":"1.5"}`), nil
	})
	out := channelRequest(t, m, `{"action":"connect","channel":"slack","owner":"U12345678","token":"xoxb-example-token-1","appToken":"xapp-example-token-1"}`, 200)
	if !strings.Contains(out, `"team":"Example"`) || !strings.Contains(out, `"ownerName":"sam"`) {
		t.Fatal(out)
	}
	s := m.session("slack")
	s.hear(channelEvent{ID: "1.1", Text: "hello", Sender: "U12345678", Place: "C1", PlaceName: "#team", Mentioned: true})
	if got := <-sent; !strings.Contains(got, "thread_ts=1.1") || !strings.Contains(got, "%2ADone%2A") || strings.Contains(got, "%3C%21channel") {
		t.Fatal(got)
	}
	if got := <-sent; !strings.Contains(got, "F1") || !strings.Contains(got, "thread_ts=1.1") {
		t.Fatal(got)
	}
	if heard := agent.all(); heard[0].key != "in:C1:1.1" {
		t.Fatalf("heard %+v", heard)
	}
}

// The owner hears what a colleague wrote, never their own words.
func TestTheOwnerHearsAboutColleagues(t *testing.T) {
	m := channelTestManager(t, &testAgent{}, nil)
	told := make(chan string, 2)
	m.notify = func(where, title, text string) { told <- where + ": " + title + ": " + text }
	s := &channelSession{manager: m, ctx: t.Context(), rec: channelRecord{channelConfig: channelConfig{Channel: "slack", Owner: "UOWNER", Token: "xoxb-example-token-1",
		channelRules: channelRules{Open: []string{"C1"}, Relay: "telegram"}}}}
	defer s.answers.Wait() // they write in the test's folder
	s.hear(channelEvent{ID: "1", Text: "mine", Sender: "UOWNER", Place: "C1", PlaceName: "#team", Mentioned: true})
	s.hear(channelEvent{ID: "2", Text: "Is it ready?", Sender: "UOTHER", Name: "Dana", Place: "C1", PlaceName: "#team", Mentioned: true})
	select {
	case got := <-told:
		if got != "telegram: Dana wrote in #team on Slack: Is it ready?" {
			t.Fatal(got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the owner heard nothing")
	}
}

func TestDiscordPings(t *testing.T) {
	got, _ := json.Marshal(channelRules{}.pings())
	if string(got) != `{"parse":["users"],"replied_user":true}` {
		t.Fatal(string(got))
	}
	got, _ = json.Marshal(channelRules{Mentions: map[string]bool{"users": false, "roles": true, "replied": false}}.pings())
	if string(got) != `{"parse":["roles"],"replied_user":false}` {
		t.Fatal(string(got))
	}
	c := channelConfig{Channel: "discord", Owner: "12345678901234567", Token: "example-test-token", channelRules: channelRules{Mentions: map[string]bool{"here": true}}}
	if c.problem() == "" {
		t.Fatal("took a mention Discord doesn't have")
	}
}

// People who connected a channel before it took several people and places keep it.
func TestOldChannelFilesStillLoad(t *testing.T) {
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, managedStateDir), 0700)
	for name, old := range map[string]string{
		"buzz":           `{"channel":"buzz","owner":"` + buzzOwner + `","token":"` + strings.Repeat("b", 64) + `","appToken":"` + buzzRoom + `","address":"https://team.communities.buzz.xyz","seen":["a"]}`,
		"slack":          `{"channel":"slack","owner":"U12345678","token":"xoxb-example-token-1","appToken":"xapp-example-token-1"}`,
		"whatsapp_cloud": `{"channel":"whatsapp_cloud","owner":"15551234567","token":"example-access-token","appToken":"example-signing-secret","address":"12345678","path":"` + strings.Repeat("a", 32) + `","verify":"azaris_` + strings.Repeat("b", 32) + `","verified":true}`,
	} {
		if err := os.WriteFile(channelFilePath(dir, name), []byte(old), 0600); err != nil {
			t.Fatal(err)
		}
	}
	buzz, _ := loadChannel(dir, "buzz")
	if !slices.Equal(buzz.Places, []string{buzzRoom}) || buzz.AppToken != "" || buzz.Seen[0] != "a" {
		t.Fatalf("%+v", buzz)
	}
	_, slack := loadChannel(dir, "slack")
	if whatsApp, _ := loadChannel(dir, "whatsapp_cloud"); !slack || !whatsApp.Verified || answersCustomers(dir) {
		t.Fatal("a channel was lost")
	}
}

func TestMarkup(t *testing.T) {
	const text = "# Plan\n- **One** & *two*\n- `a<b`\n\n```go\nx := 1 < 2\n```\nSee [the site](https://example.com/a_b)."
	for name, test := range map[string]struct {
		m    markup
		want string
	}{
		"plain":    {plainMarkup, "Plan\n• One & two\n• a<b\n\nx := 1 < 2\nSee the site (https://example.com/a_b)."},
		"slack":    {slackMarkup, "*Plan*\n• *One* &amp; _two_\n• `a&lt;b`\n\n```\nx := 1 &lt; 2\n```\nSee <https://example.com/a_b|the site>."},
		"telegram": {telegramMarkup, "<b>Plan</b>\n• <b>One</b> &amp; <i>two</i>\n• <code>a&lt;b</code>\n\n<pre>x := 1 &lt; 2</pre>\nSee <a href=\"https://example.com/a_b\">the site</a>."},
	} {
		if got := test.m.render(text); got != test.want {
			t.Errorf("%s:\n%s\nwant\n%s", name, got, test.want)
		}
	}
}
