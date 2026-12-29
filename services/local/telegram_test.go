package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type telegramTransport func(*http.Request) (*http.Response, error)

func (f telegramTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func telegramResponse(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}
}

// fakeTelegram plays Telegram for one bot named MockBot.
type fakeTelegram struct {
	t       *testing.T
	token   string
	updates chan string
	sent    chan map[string]any
	refuse  bool // the next message, as Telegram does with bad markup
	posted  atomic.Int64
}

func newFakeTelegram(t *testing.T) *fakeTelegram {
	return &fakeTelegram{t: t, token: "123456789:" + strings.Repeat("x", 35), updates: make(chan string, 10), sent: make(chan map[string]any, 50)}
}

func (f *fakeTelegram) client() *http.Client {
	return &http.Client{Transport: telegramTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "api.telegram.org" || r.URL.Scheme != "https" {
			f.t.Error("unexpected destination")
		}
		if r.URL.Path == "/file/bot"+f.token+"/photos/1.jpg" {
			return telegramResponse(200, "a picture"), nil
		}
		method := strings.TrimPrefix(r.URL.Path, "/bot"+f.token+"/")
		switch method {
		case "getMe":
			return telegramResponse(200, `{"ok":true,"result":{"is_bot":true,"username":"MockBot"}}`), nil
		case "getWebhookInfo":
			return telegramResponse(200, `{"ok":true,"result":{"url":""}}`), nil
		case "getFile":
			return telegramResponse(200, `{"ok":true,"result":{"file_path":"photos/1.jpg"}}`), nil
		case "deleteWebhook", "sendChatAction":
			return telegramResponse(200, `{"ok":true,"result":true}`), nil
		case "getUpdates":
			raw, _ := io.ReadAll(r.Body)
			if strings.Contains(string(raw), `"timeout":0`) {
				select {
				case batch := <-f.updates:
					return telegramResponse(200, `{"ok":true,"result":[`+batch+`]}`), nil
				default:
					return telegramResponse(200, `{"ok":true,"result":[]}`), nil
				}
			}
			select {
			case <-r.Context().Done():
				return nil, r.Context().Err()
			case batch := <-f.updates:
				return telegramResponse(200, `{"ok":true,"result":[`+batch+`]}`), nil
			}
		}
		raw, _ := io.ReadAll(r.Body)
		if strings.Contains(string(raw), f.token) {
			f.t.Error("the token was sent")
		}
		if f.refuse && strings.Contains(string(raw), "parse_mode") {
			f.refuse = false
			return telegramResponse(400, `{"ok":false,"description":"can't parse entities"}`), nil
		}
		out := map[string]any{}
		if json.Unmarshal(raw, &out) != nil {
			out["form"] = string(raw)
		}
		out["method"] = method
		if method == "setMyCommands" {
			return telegramResponse(200, `{"ok":true,"result":true}`), nil
		}
		id := 5000 + f.posted.Add(1)
		out["message_id"] = id
		chat, _ := out["chat_id"].(float64)
		f.sent <- out
		return telegramResponse(200, fmt.Sprintf(`{"ok":true,"result":{"message_id":%d,"chat":{"id":%.0f}}}`, id, chat)), nil
	})}
}

func (f *fakeTelegram) next(want string) map[string]any {
	f.t.Helper()
	select {
	case m := <-f.sent:
		if want != "" && m["text"] != want {
			f.t.Fatalf("sent %v, not %q", m, want)
		}
		return m
	case <-time.After(5 * time.Second):
		f.t.Fatalf("nothing was sent, want %q", want)
		return nil
	}
}

func telegramSays(id, from int, chat, text, extra string) string {
	if chat == "" {
		chat = fmt.Sprintf(`{"id":%d,"type":"private"}`, from)
	}
	body, _ := json.Marshal(text)
	return fmt.Sprintf(`{"update_id":%d,"message":{"message_id":%d,"date":%d,"from":{"id":%d,"first_name":"P%d"},"chat":%s,"text":%s%s}}`, id, id, time.Now().Unix()+1, from, from, chat, body, extra)
}

const telegramGroup = `{"id":-1001234567890,"type":"supergroup","title":"Family"}`

func telegramRequest(t *testing.T, b *telegramBot, code int, body string) telegramView {
	t.Helper()
	method := "POST"
	if body == "" {
		method = "GET"
	}
	rec := doIntegrationReq(t, b, method, "/api/telegram", body)
	if rec.Code != code || rec.Header().Get("Cache-Control") != "no-store" || strings.Contains(rec.Body.String(), "xxxxx") {
		t.Fatalf("unexpected or unsafe response, status %d %s", rec.Code, rec.Body)
	}
	var v telegramView
	if json.Unmarshal(rec.Body.Bytes(), &v) != nil {
		t.Fatal("invalid response")
	}
	return v
}

func TestTelegramOwnerAndDelivery(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	f := newFakeTelegram(t)
	client := f.client()
	agent := &testAgent{}
	agent.say = func(m channelMessage) channelReply { return channelReply{text: "reply " + m.text} }
	b := newTelegramClient(ctx, dir, agent, client)
	defer func() { b.Close() }()
	telegramRequest(t, b, 400, `{"action":"configure","token":"invalid"}`)
	telegramRequest(t, b, 400, `{"action":"configure","owner":42}`)
	v := telegramRequest(t, b, 200, `{"action":"configure","token":"`+f.token+`"}`)
	if !v.Pairing || len(v.Code) != 32 || v.Link != "https://t.me/MockBot?start="+v.Code || telegramRequest(t, b, 200, "").Code != v.Code {
		t.Fatalf("invalid challenge %+v", v)
	}
	if _, err := os.Stat(b.path()); !os.IsNotExist(err) {
		t.Fatal("persisted unconfirmed token")
	}
	f.updates <- strings.Join([]string{
		telegramSays(1, 7, "", "/start wrong", ""),
		telegramSays(2, 7, telegramGroup, "/start "+v.Code, ""),
		telegramSays(3, 7, "", "/start "+v.Code, `,"forward_origin":{}`),
		telegramSays(4, 42, "", "/start "+v.Code, ""),
		telegramSays(5, 7, "", "/start "+v.Code, ""),
	}, ",")
	hello := f.next("")
	if hello["chat_id"] != 42.0 || !strings.Contains(hello["text"].(string), "It&#39;s me, Robin") {
		t.Fatal("no greeting", hello)
	}
	if v = telegramRequest(t, b, 200, ""); !v.Connected || v.Owner != 42 || v.OwnerName != "P42" || v.Code != "" {
		t.Fatalf("pairing failed %+v", v)
	}
	fi, err := os.Stat(b.path())
	if err != nil || fi.Mode().Perm() != 0600 {
		t.Fatal("wrong file permissions")
	}
	f.updates <- strings.Join([]string{telegramSays(6, 7, "", "other", ""), telegramSays(7, 42, "", "ok", "")}, ",")
	f.next("reply ok")
	b.Close()
	b = newTelegramClient(ctx, dir, agent, client)
	if !b.snapshot().Connected {
		t.Fatal("pairing lost on restart")
	}
	f.updates <- telegramSays(7, 42, "", "duplicate", "") + "," + telegramSays(8, 42, "", "new", "")
	f.next("reply new")
	if heard := agent.all(); len(heard) != 2 || heard[0].access != "" || heard[0].key != "42" {
		t.Fatalf("heard %+v", heard)
	}
	deliver := func(text string) error { _, err := b.tell(ctx, channelReply{text: text}); return err }
	if err := deliver("result " + f.token); err != nil {
		t.Fatal(err)
	}
	f.next("result [redacted]")
	if h := b.health(ctx); !h.Checked || !h.PrivacyMode || h.TokenRevoked || h.Elsewhere {
		t.Fatalf("health %+v", h)
	}
	telegramRequest(t, b, 200, `{"action":"disconnect","pairingID":"`+v.PairingID+`"}`)
	if _, err := os.Stat(b.path()); !os.IsNotExist(err) || len(f.sent) != 0 || deliver("after") == nil {
		t.Fatal("disconnect failure")
	}
}

// pairedTelegram is a bot whose owner is 42, saved the way older versions did.
func pairedTelegram(t *testing.T, f *fakeTelegram, agent channelAgent) *telegramBot {
	t.Helper()
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, managedStateDir), 0700)
	old := fmt.Sprintf(`{"token":%q,"username":"MockBot","owner":42,"offset":1,"pairingID":%q,"pairedAt":1}`, f.token, strings.Repeat("a", 32))
	if err := os.WriteFile(filepath.Join(dir, managedStateDir, "telegram.json"), []byte(old), 0600); err != nil {
		t.Fatal(err)
	}
	b := newTelegramClient(context.Background(), dir, agent, f.client())
	t.Cleanup(b.Close)
	if !b.snapshot().Connected {
		t.Fatal("an old pairing was lost")
	}
	return b
}

func TestTelegramGroupsAndPeople(t *testing.T) {
	f := newFakeTelegram(t)
	agent := &testAgent{}
	agent.say = func(m channelMessage) channelReply { return channelReply{text: "to " + m.text} }
	b := pairedTelegram(t, f, agent)
	id := `,"pairingID":"` + strings.Repeat("a", 32) + `"}`
	telegramRequest(t, b, 400, `{"action":"rules","people":[7,-5]`+id)
	telegramRequest(t, b, 400, `{"action":"rules","free":[123456789]`+id)
	telegramRequest(t, b, 409, `{"action":"rules","people":[777],"pairingID":"x"}`)
	if v := telegramRequest(t, b, 200, `{"action":"rules","people":[777,42,777],"addressed":true`+id); len(v.People) != 1 || !v.Addressed {
		t.Fatalf("rules %+v", v)
	}
	n := 1
	say := func(from int, chat, text, extra string) { n++; f.updates <- telegramSays(n, from, chat, text, extra) }
	topic := `,"message_thread_id":5,"is_topic_message":true`
	say(42, telegramGroup, "lunch?", "")
	say(999, telegramGroup, "Robin, hello", "")
	say(777, telegramGroup, "Robin, one", topic)
	if got := f.next("to Robin, one"); got["chat_id"] != -1001234567890.0 || got["message_thread_id"] != 5.0 {
		t.Fatal(got)
	}
	say(42, telegramGroup, "@MockBot two", "")
	f.next("to two")
	say(42, telegramGroup, "three", `,"reply_to_message":{"from":{"id":1,"username":"MockBot"},"text":"earlier"}`)
	f.next("to three")
	say(777, "", "four", "")
	if f.next("to four")["chat_id"] != 777.0 {
		t.Fatal("wrong chat")
	}
	telegramRequest(t, b, 200, `{"action":"rules","free":[-1001234567890]`+id)
	say(42, telegramGroup, "five", "")
	f.next("to five")
	heard := agent.all()
	for i, want := range []channelMessage{
		{key: "in:-1001234567890:5", access: accessGuest, from: "P777"}, {key: "in:-1001234567890", access: accessShared}, {key: "in:-1001234567890", access: accessShared, quote: "earlier"},
		{key: "777", access: accessGuest, from: "P777"}, {key: "in:-1001234567890", access: accessShared},
	} {
		if got := heard[i]; got.key != want.key || got.access != want.access || got.from != want.from || got.quote != want.quote {
			t.Errorf("message %d: %+v", i, got)
		}
	}
	if len(heard) != 5 {
		t.Fatalf("%d messages", len(heard))
	}
}

func TestTelegramFilesAndButtons(t *testing.T) {
	f := newFakeTelegram(t)
	agent := &testAgent{files: map[string]string{"p": "png", "d": "pdf"}}
	agent.say = func(m channelMessage) channelReply {
		if m.text == "delete it" {
			return channelReply{text: "May I?", ask: &channelAsk{id: "step1", approval: true, choices: []string{"once", "always", "deny"}}}
		}
		return channelReply{text: "Here & **there**", files: []chatFile{{ID: "p", Name: "a.png", Type: "image/png", Size: 3}, {ID: "d", Name: "b.pdf", Type: "application/pdf", Size: 3}}}
	}
	f.refuse = true
	pairedTelegram(t, f, agent)
	photo := `,"media_group_id":"g","photo":[{"file_id":"small","file_size":1},{"file_id":"large","file_size":9}]`
	f.updates <- strings.Replace(telegramSays(2, 42, "", "look", photo), `"text"`, `"caption"`, 1)
	f.updates <- telegramSays(3, 42, "", "", photo)
	f.next("Here & **there**") // the markup was refused, so it went out plain
	if got := f.next(""); got["method"] != "sendPhoto" || !strings.Contains(got["form"].(string), `filename="a.png"`) {
		t.Fatal(got)
	}
	if got := f.next(""); got["method"] != "sendDocument" || !strings.Contains(got["form"].(string), "pdf") {
		t.Fatal(got)
	}
	heard := agent.all()
	if len(heard) != 1 || heard[0].text != "look" || len(heard[0].files) != 2 {
		t.Fatalf("heard %+v", heard)
	}
	body, err := heard[0].files[0].open(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if raw, _ := io.ReadAll(body); string(raw) != "a picture" {
		t.Fatal("wrong file")
	}
	f.updates <- telegramSays(4, 42, "", "delete it", "")
	raw, _ := json.Marshal(f.next("May I?")["reply_markup"])
	if !strings.Contains(string(raw), `{"callback_data":"step1:0","text":"Approve"}`) || !strings.Contains(string(raw), `"text":"Deny"`) {
		t.Fatalf("buttons %s", raw)
	}
	press := func(id, from int) string {
		return fmt.Sprintf(`{"update_id":%d,"callback_query":{"id":"q","from":{"id":%d},"data":"step1:2","message":{"message_id":4,"chat":{"id":42}}}}`, id, from)
	}
	f.updates <- press(5, 777)
	if got := f.next("Only my owner can answer this."); got["method"] != "answerCallbackQuery" || len(agent.picks) != 0 {
		t.Fatal("somebody else answered")
	}
	f.updates <- press(6, 42)
	if f.next("")["method"] != "editMessageReplyMarkup" || f.next("OK: Deny")["method"] != "answerCallbackQuery" || agent.picks[0] != "step1=deny" {
		t.Fatal("the owner's answer was lost")
	}
}

func TestTelegramReadOnlyAndRedaction(t *testing.T) {
	token := "123456:" + strings.Repeat("y", 35)
	payload := `{"action":"configure","token":"` + token + `"}`
	for _, dir := range []string{"", t.TempDir()} {
		calls := 0
		client := &http.Client{Transport: telegramTransport(func(r *http.Request) (*http.Response, error) {
			calls++
			return telegramResponse(401, `{"ok":false,"description":"`+token+`"}`), nil
		})}
		b := newTelegramClient(context.Background(), dir, nil, client)
		rec := doIntegrationReq(t, b, "POST", "/api/telegram", payload)
		if dir == "" && (rec.Code != 403 || calls != 0) || dir != "" && (rec.Code != 502 || calls != 1) || strings.Contains(rec.Body.String(), token) {
			t.Fatal("unexpected response")
		}
		rec = doIntegrationReq(t, b, "POST", "/api/telegram", payload, func(r *http.Request) { r.Header.Del("Origin") })
		if rec.Code != 403 {
			t.Fatal("missing origin accepted")
		}
		b.Close()
	}
}

func TestTelegramRejectsUnsafeSavedState(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	b := newTelegram(ctx, dir, nil)
	if b.client.Transport.(*http.Transport).Proxy != nil || b.client.CheckRedirect(nil, nil) != http.ErrUseLastResponse {
		t.Fatal("transport must not proxy or follow redirects")
	}
	b.Close()
	if err := os.WriteFile(b.path(), []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"invalid", "public", "symlink"} {
		switch mode {
		case "public":
			if err := b.save(telegramState{Token: "123456:" + strings.Repeat("x", 35), Username: "MockBot", Owner: 42, Offset: 1, PairingID: randomID(), PairedAt: time.Now().Unix()}); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(b.path(), 0644); err != nil {
				t.Fatal(err)
			}
		case "symlink":
			file := b.path() + ".original"
			if err := os.Rename(b.path(), file); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(file, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(file, b.path()); err != nil {
				t.Skip(err)
			}
		}
		client := &http.Client{Transport: telegramTransport(func(*http.Request) (*http.Response, error) {
			t.Error("unsafe state triggered poll")
			return nil, errors.New("unexpected poll")
		})}
		check := newTelegramClient(ctx, dir, nil, client)
		view := check.snapshot()
		check.Close()
		if view.Connected || view.Warning == "" || view.PairingID != "" {
			t.Fatalf("accepted %s state", mode)
		}
	}
}
