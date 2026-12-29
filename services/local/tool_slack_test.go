package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
)

// slackFake plays a workspace. It keeps every request.
type slackFake struct {
	mu     sync.Mutex
	calls  []string // method, token and parameters
	joined bool
	team   string // the user token's workspace
}

func (f *slackFake) serve(r *http.Request) (*http.Response, error) {
	r.ParseForm()
	method, token := strings.TrimPrefix(r.URL.Path, "/api/"), strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, method+" "+token[:5]+" "+r.Form.Encode())
	user := strings.HasPrefix(token, "xoxp-")
	switch method {
	case "auth.test":
		if user {
			return jsonAnswer(`{"ok":true,"team":"Garden Club","team_id":"` + f.team + `","user":"sam"}`), nil
		}
		return jsonAnswer(`{"ok":true,"team":"Garden Club","team_id":"T1","user_id":"UBOT"}`), nil
	case "users.lookupByEmail":
		if r.Form.Get("email") == "sam@example.com" {
			return jsonAnswer(`{"ok":true,"user":{"id":"U123456789","name":"sam"}}`), nil
		}
		return jsonAnswer(`{"ok":false,"error":"users_not_found"}`), nil
	case "users.info":
		return jsonAnswer(`{"ok":true,"user":{"id":"` + r.Form.Get("user") + `","name":"dana","profile":{"display_name":"Dana"}}}`), nil
	case "users.list":
		return jsonAnswer(`{"ok":true,"members":[{"id":"U1","name":"dana","profile":{"email":"dana@example.com"}},{"id":"U2","name":"old","deleted":true},{"id":"U3","name":"bot","is_bot":true}]}`), nil
	case "conversations.list":
		if r.Form.Get("cursor") == "" {
			return jsonAnswer(`{"ok":true,"channels":[{"id":"C111111111","name":"general"}],"response_metadata":{"next_cursor":"n"}}`), nil
		}
		return jsonAnswer(`{"ok":true,"channels":[{"id":"C222222222","name":"planning"}]}`), nil
	case "conversations.join":
		f.joined = true
	case "conversations.history":
		if !user && !f.joined {
			return jsonAnswer(`{"ok":false,"error":"not_in_channel"}`), nil
		}
		return jsonAnswer(`{"ok":true,"messages":[{"ts":"1700000060.1","user":"U1","text":"<@U1> see <https://example.com|the plan> &amp; <#C1|general>","reply_count":2},{"ts":"1700000000.1","user":"U1","text":"first"}]}`), nil
	case "search.messages":
		return jsonAnswer(`{"ok":true,"messages":{"total":1,"matches":[{"ts":"1700000000.1","username":"dana","text":"the plan","permalink":"https://example.slack.com/p1","channel":{"id":"C1","name":"general"}}]}}`), nil
	}
	return jsonAnswer(`{"ok":true,"ts":"1.5"}`), nil
}

func (f *slackFake) last(method string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := len(f.calls) - 1; i >= 0; i-- {
		if strings.HasPrefix(f.calls[i], method+" ") {
			got, _ := url.QueryUnescape(f.calls[i])
			return got
		}
	}
	return ""
}

func TestSlackTools(t *testing.T) {
	s := chatServer(t, t.TempDir(), held(nil))
	if got, _ := useTool(t, s, "slack_read", map[string]any{"channel": "general"}); got != string(noSlack) {
		t.Fatal(got)
	}
	f := &slackFake{team: "T1"}
	m := channelTestManager(t, &testAgent{}, f.serve)
	s.workspace = &workspace{channels: m}
	connect := func(more string, code int) string {
		t.Helper()
		return channelRequest(t, m, `{"action":"connect","channel":"slack","owner":"sam@example.com","token":"xoxb-example-token-1","appToken":"xapp-example-token-1"`+more+`}`, code)
	}
	if said := connect(`,"people":["nobody@example.com"]`, 400); !strings.Contains(said, "Nobody in this Slack workspace uses nobody@example.com") {
		t.Fatal(said)
	}
	if said := connect("", 200); !strings.Contains(said, `"owner":"U123456789"`) {
		t.Fatal(said)
	}

	// As the bot: it walks into a public channel, and can't search.
	got := must(t, s, "slack_read", map[string]any{"channel": "#planning", "after": "2023-11-14"})["said"].(string)
	if !f.joined || !strings.Contains(got, "@Dana see the plan (https://example.com) ") || !strings.Contains(got, " #general") || strings.Index(got, "first") > strings.Index(got, "the plan") {
		t.Fatal(got)
	}
	if call := f.last("conversations.history"); !strings.Contains(call, "xoxb-") || !strings.Contains(call, "channel=C222222222") || !strings.Contains(call, "oldest=1699920000") {
		t.Fatal(call)
	}
	if got, _ := useTool(t, s, "slack_search", map[string]any{"query": "plan"}); !strings.Contains(got, "User OAuth token") {
		t.Fatal(got)
	}
	if got := must(t, s, "slack_list", map[string]any{"what": "people", "query": "DANA"})["said"].(string); !strings.Contains(got, "dana@example.com") || strings.Contains(got, "U2") || strings.Contains(got, "U3") {
		t.Fatal(got)
	}

	// With the owner's token it reads and searches as them, and still posts as itself.
	f.team = "T2"
	if said := connect(`,"userToken":"xoxp-example-token-1"`, 400); !strings.Contains(said, "another Slack workspace") {
		t.Fatal(said)
	}
	f.team = "T1"
	before := m.session("slack")
	if said := connect(`,"userToken":"xoxp-example-token-1"`, 200); strings.Contains(said, "xoxp-") || !strings.Contains(said, `"reader":"sam"`) || m.session("slack") != before {
		t.Fatal(said)
	}
	connect("", 200) // a blank one keeps it
	if got := must(t, s, "slack_search", map[string]any{"query": "plan"})["said"].(string); !strings.Contains(got, "https://example.slack.com/p1") || !strings.Contains(f.last("search.messages"), "xoxp-") {
		t.Fatal(got)
	}
	must(t, s, "slack_post", map[string]any{"to": "general", "text": "**Done** <@U123456789> <!channel> xoxp-example-token-1"})
	if call := f.last("chat.postMessage"); !strings.Contains(call, "xoxb-") || !strings.Contains(call, "*Done* <@U123456789> &lt;!channel&gt; [redacted]") {
		t.Fatal(call)
	}
	// Moving to another workspace leaves the old token behind.
	f.team = "T2"
	if said := connect("", 200); strings.Contains(said, "reader") || m.session("slack").record().UserToken != "" {
		t.Fatal(said)
	}
	raw, _ := json.Marshal(customerTools)
	if strings.Contains(string(raw), "slack_") {
		t.Fatal("customers got Slack")
	}
}
