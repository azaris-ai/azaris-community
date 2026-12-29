package main

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// Every tool must belong to its own app: the owner's switches go by that.
func TestComposioToolList(t *testing.T) {
	if len(composioTools) < 1000 {
		t.Fatal(len(composioTools))
	}
	wrong := 0
	for kit := range composioTools {
		if toolkitNames[kit] == "" {
			t.Errorf("%s isn't on the page", kit)
		}
		for _, slug := range toolsOfKit(kit) {
			if got := toolkitOf(slug); got != kit || !slugShape.MatchString(slug) || strings.HasPrefix(slug, "COMPOSIO_") {
				if wrong++; wrong < 10 {
					t.Errorf("%s is taken for %s, not %s", slug, got, kit)
				}
			}
		}
	}
	for _, slug := range []string{"SLACK_SEND_MESSAGE", "NOTION_CREATE_NOTION_PAGE", "GITHUB_CREATE_AN_ISSUE", "TWILIO_CREATE_MESSAGE", "GOOGLESUPER_FETCH_EMAILS"} {
		if !kitHas(toolkitOf(slug), strings.ToLower(slug)) {
			t.Error(slug, "is missing")
		}
	}
}

func TestDirectTools(t *testing.T) {
	f := newFakeApp(t, "COMPOSIO_SEARCH_TOOLS", composioExecute, composioManage, composioBash, composioDescribe)
	f.acts = true
	on := map[string]bool{"trello": true, "slack": true, "googlecalendar": true}
	looked := 0
	f.answer = func(tool string, args map[string]any) string {
		switch tool {
		case composioManage:
			results := map[string]any{}
			for _, one := range args["toolkits"].([]any) {
				one := one.(map[string]any)
				if one["action"] != "list" {
					return `{"error":"this would have connected something"}`
				}
				kit := one["name"].(string)
				results[kit] = map[string]any{"toolkit": kit, "status": "initiated", "accounts": []any{}}
				if on[kit] {
					results[kit] = map[string]any{"toolkit": kit, "status": "active", "accounts": []any{map[string]any{"status": "ACTIVE"}}}
				}
			}
			raw, _ := json.Marshal(map[string]any{"data": map[string]any{"results": results}})
			return string(raw)
		case composioDescribe:
			looked++
			tools := map[string]any{}
			for _, slug := range args["tool_slugs"].([]any) {
				if slug == "TRELLO_ADD_BOARDS" { // gone since the list was made
					continue
				}
				fields := map[string]any{"id": map[string]any{"type": "string"}, "account": map[string]any{"type": "string"}}
				if slug == "GOOGLECALENDAR_PATCH_EVENT" {
					fields["attendees"] = map[string]any{"type": "array"}
				}
				tools[slug.(string)] = map[string]any{"description": "Does " + slug.(string), "input_schema": map[string]any{"type": "object", "properties": fields}}
			}
			raw, _ := json.Marshal(map[string]any{"data": map[string]any{"tool_schemas": tools}})
			return string(raw)
		case composioExecute:
			one := args["tools"].([]any)[0].(map[string]any)
			return fmt.Sprintf(`{"data":{"results":[{"response":{"successful":true,"data":{"ran":%q,"payload":"kept"}}}]}}`, one["tool_slug"])
		}
		return "ok"
	}
	release := make(chan string)
	s, _ := appsTestServer(t, f, held(release))
	defer close(release)
	h := s.agents.apps

	// What was connected at Composio before is there at once.
	act(t, s, map[string]any{"action": "connect", "app": appComposio, "values": map[string]string{"api_key": "ck_good"}}, 200)
	names := toolNames(s)
	for _, want := range []string{"TRELLO_GET_BOARDS_BY_ID_BOARD", "SLACK_SEND_MESSAGE", "GOOGLECALENDAR_PATCH_EVENT"} {
		if !slices.Contains(names, want) {
			t.Error(want, "is missing")
		}
	}
	for _, name := range names {
		if len(name) > appToolLength || name == "TRELLO_ADD_BOARDS" || strings.HasPrefix(name, "NOTION_") || strings.HasPrefix(name, "SLACK_DELETE_") {
			t.Error(name, "shouldn't be there")
		}
	}
	if said := useApp(s, checkTool, `{"query":"trello"}`); !strings.Contains(said, "start with mcp__apps__TRELLO_; for anything those can't do, COMPOSIO_SEARCH_TOOLS, naming Trello") {
		t.Fatal(said)
	}

	if said := useApp(s, checkTool, `{"query":"slack"}`); !strings.Contains(said, "mcp__apps__SLACK_") || !strings.Contains(said, "open="+appComposio) {
		t.Fatal(said) // it has no tile
	}

	// A tool with an account argument of its own keeps it.
	if got := useApp(s, "TRELLO_GET_BOARDS_BY_ID_BOARD", `{"id":"b1","account":"mine","composio_account":"work"}`); got != `{"payload":"kept","ran":"TRELLO_GET_BOARDS_BY_ID_BOARD"}` {
		t.Fatal(got)
	}
	if sent := f.bodies[len(f.bodies)-1]; !strings.Contains(sent, `"arguments":{"account":"mine","id":"b1"}`) || !strings.Contains(sent, `"account":"work"`) {
		t.Fatal(sent)
	}

	chat := startTurn(t, s)
	asked := func(tool, args string) (detail, got string) {
		done := make(chan string, 1)
		go func() { done <- useApp(s, tool, `{"chat_id":"`+chat+`",`+args) }()
		detail = answerNext(t, s, "deny")
		return detail, <-done
	}
	if detail, got := asked("SLACK_SEND_MESSAGE", `"id":"hello"}`); !strings.Contains(detail, "Send message in Slack?") || !strings.Contains(detail, "id: hello") || !strings.Contains(got, "said no") {
		t.Fatal(detail, got)
	}
	// Changing an event mails its guests, if it has any.
	if got := useApp(s, "GOOGLECALENDAR_PATCH_EVENT", `{"chat_id":"`+chat+`","id":"e1"}`); !strings.Contains(got, "ran") {
		t.Fatal(got)
	}
	if detail, _ := asked("GOOGLECALENDAR_PATCH_EVENT", `"id":"e1","attendees":["ann@example.com"]}`); !strings.Contains(detail, "Google Calendar") {
		t.Fatal(detail)
	}

	// An app switched off for an agent, disconnected at Composio, or new there.
	act(t, s, map[string]any{"action": "access", "account": appComposio, "toolkit": "slack", "access": map[string]any{"later": false, "agents": map[string]bool{}}}, 200)
	if slices.Contains(toolNames(s), "SLACK_SEND_MESSAGE") {
		t.Fatal("still there")
	}
	on["trello"], on["notion"] = false, true
	act(t, s, map[string]any{"action": "check", "account": appComposio}, 200)
	if names := toolNames(s); slices.Contains(names, "TRELLO_GET_BOARDS_BY_ID_BOARD") || !slices.Contains(names, "NOTION_CREATE_NOTION_PAGE") {
		t.Fatal("the list didn't follow")
	}
	// A restart has them without asking again.
	before := looked
	h.catchUp(t.Context())
	if looked != before {
		t.Fatal("described again")
	}
	act(t, s, map[string]any{"action": "disconnect", "account": appComposio}, 200)
	if len(h.tools) != 0 {
		t.Fatal(sortedNames(h.tools))
	}
}

func TestDirectLabels(t *testing.T) {
	for tool, want := range map[string]string{
		"mcp__apps__TRELLO_ADD_CARDS": "Working in Trello", "mcp__apps__GMAIL_SEND_EMAIL": "Sending an email", "mcp__apps__GMAIL_FETCH_EMAILS": "Checking your email",
		"mcp__apps__COMPOSIO_SEARCH_TOOLS": toolLabel("COMPOSIO_SEARCH_TOOLS", ""), "mcp__other__TRELLO_ADD_CARDS": "Working on it",
	} {
		if got := toolLabel(tool, ""); got != want {
			t.Errorf("%s: %q, not %q", tool, got, want)
		}
	}
}
