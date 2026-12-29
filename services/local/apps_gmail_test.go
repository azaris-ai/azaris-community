package main

import (
	"encoding/json"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

// fakeMail answers like Composio does for a Google Workspace sign-in.
func fakeMail(tool string, args map[string]any) string {
	switch tool {
	case composioManage:
		return `{"data":{"results":{"googlesuper":{"status":"active","accounts":[{"status":"ACTIVE"}]}}}}`
	case composioBash:
		return `{"successful":true,"data":{"stdout":"{\"messageText\":\"all of it\"}"}}`
	case composioExecute:
	default:
		return "ok"
	}
	one := args["tools"].([]any)[0].(map[string]any)
	mail := one["arguments"].(map[string]any)
	reply := func(data string) string {
		return `{"successful":true,"data":{"results":[{"response":{"successful":true,` + data + `},"index":0}]},"error":null}`
	}
	switch one["tool_slug"] {
	case "GOOGLESUPER_FETCH_EMAILS":
		if mail["query"] == "gone" {
			return `{"successful":false,"data":{"results":[{"error":"No active connection found for toolkit(s) 'googlesuper' in this session."}]},"error":"1 out of 1 tools failed"}`
		}
		return reply(`"data":{"messages":[{"messageId":"m1","messageText":"","payload":{"headers":[{"name":"Cc","value":"bo@example.com"}],"body":{"data":"UkFX"}}}]}`)
	case "GOOGLESUPER_FETCH_MESSAGE_BY_MESSAGE_ID":
		path := "/mnt/files/mex/a.json"
		switch mail["message_id"] {
		case "odd":
			path = "/mnt/files/a.json; rm -rf /"
		case "none":
			return `{"successful":false,"data":{"results":[{"response":{"successful":false,"data":{"status_code":404},"error":"Requested entity was not found."}}]},"error":"failed"}`
		}
		return strings.Replace(reply(`"data_preview":{"messageText":"all o..."}`), `"index":0}]`, `"index":0}],"remote_file_info":{"file_path":"`+path+`"}`, 1)
	case "GOOGLESUPER_GET_DRAFT":
		if mail["draft_id"] == "blank" {
			return reply(`"data":{"message":{"messageText":"Hi"}}`)
		}
		return reply(`"data":{"message":{"to":"ann@example.com","subject":"Lunch","messageText":"At noon?"}}`)
	}
	return reply(`"data":{"id":"sent"}`)
}

func TestGmailTools(t *testing.T) {
	f := newFakeApp(t, "COMPOSIO_SEARCH_TOOLS", composioExecute, composioManage, composioBash)
	f.answer = fakeMail
	release := make(chan string)
	s, _ := appsTestServer(t, f, held(release))
	defer close(release)
	act(t, s, map[string]any{"action": "connect", "app": appComposio, "values": map[string]string{"api_key": "ck_good"}}, 200)
	mine := func() (out []string) {
		for _, n := range toolNames(s) {
			if strings.HasPrefix(n, gmailPrefix) {
				out = append(out, n)
			}
		}
		return
	}
	if got := mine(); got != nil {
		t.Fatal("tools without Gmail:", got)
	}
	told := make(chan struct{}, 9)
	defer s.agents.apps.onChange(func() { told <- struct{}{} })()
	act(t, s, map[string]any{"action": "composio", "toolkit": kitGoogle}, 200)
	<-told
	if got := mine(); len(got) != len(mailTools)-1 || slices.Contains(got, "GMAIL_MOVE_TO_TRASH") {
		t.Fatal(got)
	}
	for _, tool := range (appTools{s: s}).list() {
		if !json.Valid(tool.(wireTool).InputSchema) {
			t.Error(tool.(wireTool).Name, "has a broken schema")
		}
	}
	for _, app := range []string{"gmail", "google workspace"} {
		if said := useApp(s, checkTool, `{"query":"`+app+`"}`); !strings.Contains(said, `"status":"connected"`) || !strings.Contains(said, "mcp__apps__GMAIL_") {
			t.Fatal(said)
		}
	}
	if said := useApp(s, checkTool, `{"query":"google calendar"}`); !strings.Contains(said, "COMPOSIO_SEARCH_TOOLS, naming Google Workspace") || strings.Contains(said, "GMAIL_") {
		t.Fatal(said)
	}
	last := func() string {
		f.mu.Lock()
		defer f.mu.Unlock()
		return f.bodies[len(f.bodies)-1]
	}

	// Reading takes one call, and leaves the raw message out.
	sent := len(f.called())
	if got := useApp(s, "GMAIL_FETCH_EMAILS", `{"max_results":500,"account":"work"}`); got != `{"messages":[{"cc":"bo@example.com","messageId":"m1","messageText":""}]}` {
		t.Fatal(got)
	}
	for _, want := range []string{`"tool_slug":"GOOGLESUPER_FETCH_EMAILS"`, `"max_results":40`, `"include_payload":false`, `"verbose":false`, `"account":"work"`} {
		if !strings.Contains(last(), want) {
			t.Fatal(want, last())
		}
	}
	if len(f.called()) != sent+1 {
		t.Fatal(f.called())
	}
	// A long one is fetched whole, from Composio's own folder only.
	if got := useApp(s, "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", `{"message_id":"m1"}`); got != `{"messageText":"all of it"}` || !strings.Contains(last(), "/mnt/files/mex/a.json") {
		t.Fatal(got, last())
	}
	if got := useApp(s, "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", `{"message_id":"odd"}`); !strings.Contains(got, "cut short") || strings.Contains(last(), composioBash) {
		t.Fatal(got, last())
	}
	if got := useApp(s, "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", `{"message_id":"none"}`); !strings.Contains(got, "Not done: Google Workspace said: Requested entity was not found.") {
		t.Fatal(got)
	}

	// Sending waits for the owner, who sees the mail.
	chat := startTurn(t, s)
	asked := func(tool, args, answer string) (detail, got string) {
		done := make(chan string, 1)
		go func() { done <- useApp(s, tool, `{"chat_id":"`+chat+`",`+args) }()
		detail = answerNext(t, s, answer)
		return detail, <-done
	}
	sent = len(f.called())
	detail, got := asked("GMAIL_SEND_EMAIL", `"recipient_email":"ann@example.com","subject":"FREE_LUNCH_NOW","body":"Hi"}`, "deny")
	if !strings.Contains(detail, "Send email in Google Workspace?") || !strings.Contains(detail, "recipient_email: ann@example.com") || strings.Contains(detail, "tool_slug") || strings.Contains(detail, "chat_id") || !strings.Contains(got, "said no") || len(f.called()) != sent {
		t.Fatal(detail, got)
	}
	detail, got = asked("GMAIL_SEND_DRAFT", `"draft_id":"d1"}`, "once")
	if !strings.Contains(detail, "ann@example.com") || !strings.Contains(detail, "At noon?") || got != `{"id":"sent"}` {
		t.Fatal(detail, got)
	}
	sent = len(f.called())
	if got := useApp(s, "GMAIL_SEND_DRAFT", `{"chat_id":"`+chat+`","draft_id":"blank"}`); !strings.Contains(got, "wasn't sent") || len(f.called()) != sent+1 {
		t.Fatal(got)
	}
	if got := useApp(s, "GMAIL_CREATE_EMAIL_DRAFT", `{"body":"Hi"}`); got != `{"id":"sent"}` {
		t.Fatal(got)
	}

	// Somebody else's message: even a look is shown first.
	if got := useAppAsGuest(s, "GMAIL_FETCH_EMAILS", `{}`); !strings.HasPrefix(got, "Not done") {
		t.Fatal(got)
	}

	// The owner's switches count here too.
	sent = len(f.called())
	if got := useApp(s, "GMAIL_BATCH_MODIFY_MESSAGES", `{"messageIds":["m1"],"addLabelIds":["trash"]}`); !strings.Contains(got, "GMAIL_MOVE_TO_TRASH") || len(f.called()) != sent {
		t.Fatal(got)
	}
	act(t, s, map[string]any{"action": "switch", "account": appComposio, "toolkit": kitGoogle, "on": true}, 200)
	if _, got := asked("GMAIL_MOVE_TO_TRASH", `"message_id":"m1"}`, "once"); got != `{"id":"sent"}` {
		t.Fatal(got)
	}
	act(t, s, map[string]any{"action": "access", "account": appComposio, "toolkit": kitGoogle, "access": map[string]any{"later": false, "agents": map[string]bool{}}}, 200)
	if got := mine(); got != nil {
		t.Fatal("still there:", got)
	}
	act(t, s, map[string]any{"action": "access", "account": appComposio, "toolkit": kitGoogle}, 200)

	// Disconnected at Composio: the tools go, and the agent has the link.
	if got := useApp(s, "GMAIL_FETCH_EMAILS", `{"query":"gone"}`); !strings.Contains(got, "open=google_workspace") || mine() != nil {
		t.Fatal(got, mine())
	}
}

// The code for Composio's shell, run on an answer as it is saved there.
func TestReadSaved(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("no python3")
	}
	read := func(data any, into any) int {
		t.Helper()
		saved, _ := json.Marshal(map[string]any{"results": []any{map[string]any{"response": map[string]any{"data": data}}}})
		cmd := exec.Command(python, "-c", readSaved, "/dev/stdin")
		cmd.Stdin = strings.NewReader(string(saved))
		out, err := cmd.Output()
		if err != nil || json.Unmarshal(out, into) != nil || len(out) >= 30000 {
			t.Fatal(err, len(out))
		}
		return len(out)
	}
	message := map[string]any{"messageId": "m1", "messageText": strings.Repeat("é", 90000), "payload": map[string]any{"headers": []any{map[string]any{"name": "CC", "value": "bo@example.com"}}}}
	var mail struct{ Messages []map[string]any }
	read(map[string]any{"messages": []any{message, map[string]any{"messageId": "m2", "messageText": "short", "payload": nil}}}, &mail)
	long, _ := mail.Messages[0]["messageText"].(string)
	if len(mail.Messages) != 2 || !strings.HasSuffix(long, "more characters)") || mail.Messages[0]["cc"] != "bo@example.com" || mail.Messages[0]["payload"] != nil || mail.Messages[1]["messageText"] != "short" {
		t.Fatal(mail.Messages[0]["cc"], mail.Messages[1])
	}
	// Elsewhere a payload is an app's own, and a long list says what is missing.
	rows := make([]any, 9000)
	for i := range rows {
		rows[i] = map[string]any{"id": i, "payload": "kept"}
	}
	var list []any
	read(rows, &list)
	if first, _ := list[0].(map[string]any); len(list) < 50 || first["payload"] != "kept" || !strings.HasSuffix(list[len(list)-1].(string), "more not shown)") {
		t.Fatal(len(list), list[0])
	}
}
