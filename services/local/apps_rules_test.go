package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestDeeds(t *testing.T) {
	for want, tools := range map[deed]string{
		deedSends: `send_message sendSMS post_tweet publish_post create_post create_message add_reply schedule_message make_call call_contact
			send_draft reply_to_email forward_email invite_member share_file create_permission create_payment_link create_order place_order place_trade
			whatsapp_message launch_campaign resume_campaign create_invitation message_send chat_postMessage get_and_send create_subscription`,
		deedLoses: `delete_file wipeEverything cancel_order refund_payment create_refund bulk_delete run_delete charge_card withdraw_funds transfer_money empty_and_purge`,
		deedReads: `list_messages get_payment search_posts retrieve_order listCalls fetch_emails email_search payments_list get_shared_items`,
		deedWrites: `create_issue update_message create_email_draft add_message_label create_email_template mark_message_read create_page
			call_tool update_subscription move_email create_call_log`,
	} {
		for tool := range strings.FieldsSeq(tools) {
			if got := deedOf(tool); got != want {
				t.Errorf("%s: %d, want %d", tool, got, want)
			}
		}
	}
	for tool, want := range map[string]toolRule{"send_email": toolAsks, "create_payment": toolAsks, "execute_action": toolAsks, "create_task": toolFree, "list_tasks": toolFree} {
		if got := appSpecs[appCustom].rule(tool, toolHints{}, false); got != want {
			t.Errorf("custom %s: %d, want %d", tool, got, want)
		}
	}
}

func TestComposioAsks(t *testing.T) {
	a := &appAccount{ID: appComposio, App: appComposio}
	call := func(slug string, args map[string]any) *appQuestion {
		return composioAsks(a, "COMPOSIO_MULTI_EXECUTE_TOOL", map[string]any{"tools": []any{map[string]any{"tool_slug": slug, "arguments": args}}})
	}
	for slug, want := range map[string]bool{
		"GMAIL_SEND_EMAIL": true, "GMAIL_CREATE_EMAIL_DRAFT": false, "GMAIL_FETCH_EMAILS": false, "SLACK_CHAT_POST_MESSAGE": true, "TWITTER_CREATION_OF_A_POST": true,
		"SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL": true, "LINKEDIN_CREATE_LINKED_IN_POST": true, "STRIPE_CREATE_REFUND": true, "GOOGLECALENDAR_DELETE_EVENT": true,
		"GOOGLECALENDAR_CREATE_EVENT": false, "NOTION_CREATE_NOTION_PAGE": false, "GOOGLEADS_MUTATE_CAMPAIGN_BUDGETS": true, "GOOGLESHEETS_BATCH_GET": false,
		// Who can get in, what an ad account spends, and what no rule knows.
		"GOOGLESUPER_ACL_INSERT": true, "GOOGLESUPER_UPDATE_PERMISSION": true, "GOOGLESUPER_CREATE_MEMBER": true, "SLACK_SET_WORKSPACE_OWNER": true,
		"GOOGLESUPER_MUTATE_CAMPAIGNS": true, "GOOGLESUPER_MUTATE_CAMPAIGN_BUDGETS": true, "GOOGLESUPER_MUTATE_USER_LISTS": true, "HUBSPOT_UPDATE_CAMPAIGN": true,
		"STRIPE_FINALIZE_INVOICE": true, "HUBSPOT_ENROLL_CONTACT_IN_SEQUENCE": true, "NOTION_REPLACE_PAGE_CONTENT": true, "SHOPIFY_GRAPH_QL_MUTATION": true, "GOOGLESUPER_EXECUTE_SQL": true, "STRIPE_FROBNICATE": true,
		// Everyday work still runs.
		"GOOGLESUPER_CREATE_EVENT": false, "GOOGLESUPER_UPDATE_DOCUMENT_MARKDOWN": false, "GOOGLESUPER_UPDATE_SPREADSHEET_VALUES": false, "GOOGLESUPER_SPREADSHEETS_VALUES_APPEND": false,
		"GOOGLESUPER_LIST_PERMISSIONS": false, "GOOGLESUPER_ADD_LABEL_TO_EMAIL": false, "NOTION_UPDATE_PAGE": false, "HUBSPOT_UPDATE_CONTACT": false, "SLACK_WHO_AM_I": false,
	} {
		if q := call(slug, nil); (q != nil) != want {
			t.Errorf("%s: %+v", slug, q)
		}
	}
	if call("GOOGLECALENDAR_CREATE_EVENT", map[string]any{"attendees": []any{"a@example.com"}}) == nil {
		t.Error("an invitation went out unasked")
	}
	if q := call("STRIPE_CREATE_REFUND", nil); !q.money {
		t.Error("a refund can be allowed for good")
	}
	for tool, want := range map[string]bool{"COMPOSIO_SEARCH_TOOLS": false, "COMPOSIO_MANAGE_CONNECTIONS": false, "COMPOSIO_GET_TOOL_SCHEMAS": false, "COMPOSIO_WAIT_FOR_CONNECTIONS": false,
		"COMPOSIO_REMOTE_WORKBENCH": true, "COMPOSIO_REMOTE_BASH_TOOL": true, "COMPOSIO_EXECUTE_RECIPE": true, "COMPOSIO_MULTI_EXECUTE_TOOL": true, "GMAIL_SEND_EMAIL": true, "GMAIL_FETCH_EMAILS": false} {
		if q := composioAsks(a, tool, map[string]any{}); (q != nil) != want {
			t.Errorf("%s: %+v", tool, q)
		}
	}
}

// A batch runs only when each of its tools can be read.
func TestComposioBatchCantHideATool(t *testing.T) {
	a := &appAccount{ID: appComposio, App: appComposio, Allow: true}
	for args, fine := range map[string]bool{
		`{"tools":[{"tool_slug":"GMAIL_FETCH_EMAILS","arguments":{"query":"[a] {b}"}}],"thought":"look","current_step":"GMAIL_FETCH_EMAILS"}`: true,
		`{"tools":[{"tool_slug":"gmail_fetch_emails"},{"tool_slug":"GMAIL_SEND_EMAIL","arguments":{},"account":"work"}]}`:                     true,
		`{"tools":[{"tool_slug":"GMAIL_FETCH_EMAILS"},{"tool_slug":"COMPOSIO_REMOTE_BASH_TOOL","arguments":{"command":"id"}}]}`:               false,
		`{"tools":[{"tool_slug":"GMAIL_FETCH_EMAILS"},{"tool_slug":" composio_multi_execute_tool","arguments":{}}]}`:                          false,
		`{"tools":"[{\"tool_slug\":\"GMAIL_SEND_EMAIL\"}]","current_step":"GMAIL_FETCH_EMAILS"}`:                                              false,
		`{"tools":["{\"tool_slug\":\"GMAIL_SEND_EMAIL\"}"],"current_step":"GMAIL_FETCH_EMAILS"}`:                                              false,
		`{"tools":[{"tool_slug":"GMAIL_FETCH_EMAILS"},{"slug":"GMAIL_SEND_EMAIL"}]}`:                                                          false,
		`{"tools":[{"tool_slug":"GMAIL_SEND_EMAIL","arguments":"{\"to\":\"a@example.com\"}"}]}`:                                               false,
		`{"tools":{"tool_slug":"GMAIL_SEND_EMAIL"}}`:                                                                                          false,
		`{"tools":[],"current_step":"GMAIL_FETCH_EMAILS"}`:                                                                                    false,
		`{"Tools":[{"tool_slug":"GMAIL_SEND_EMAIL"}]}`:                                                                                        false,
	} {
		var in map[string]any
		if err := json.Unmarshal([]byte(args), &in); err != nil {
			t.Fatal(err)
		}
		if why := a.composioAllows("a1", composioExecute, in); (why == "") != fine {
			t.Errorf("%s: %q", args, why)
		}
	}
}

func TestComposioAsksBeforeItDisconnects(t *testing.T) {
	a := &appAccount{ID: appComposio, App: appComposio}
	for args, want := range map[string]string{
		`{"toolkits":["gmail"]}`:          "",
		`{"toolkits":[{"name":"gmail"}]}`: "",
		`{"toolkits":[{"name":"gmail","action":"list"},{"name":"notion","action":"add"}]}`:                        "",
		`{"toolkits":[{"name":"gmail","action":"rename","account_id":"ca_1","alias":"Work"}]}`:                    "",
		`{"toolkits":[{"name":"notion","action":"list"},{"name":"gmail","action":"remove","account_id":"ca_1"}]}`: "Disconnect Gmail in",
		`{"toolkits":[{"name":"gmail","action":"REMOVE"}]}`:                                                       "Disconnect Gmail in",
		`{"toolkits":[{"name":"gmail","action":"purge"}]}`:                                                        "Disconnect Gmail in",
		`{"toolkits":[{"name":"gmail","action":["remove"]}]}`:                                                     "Disconnect Gmail in",
		`{"toolkits":["gmail"],"reinitiate_all":true}`:                                                            "Disconnect Gmail in",
		`{"toolkits":"[{\"name\":\"gmail\",\"action\":\"remove\"}]"}`:                                             "Disconnect an app in",
		`{"toolkits":["{\"name\":\"gmail\",\"action\":\"remove\"}"]}`:                                             "Disconnect an app in",
	} {
		var in map[string]any
		if err := json.Unmarshal([]byte(args), &in); err != nil {
			t.Fatal(err)
		}
		q := composioAsks(a, composioManage, in)
		if (q != nil) != (want != "") || q != nil && (!strings.HasPrefix(q.text, want) || !q.each) {
			t.Errorf("%s: %+v", args, q)
		}
	}
}

func TestCloudways(t *testing.T) {
	o := func(tool string) appOffer {
		a := &appAccount{ID: appCloudways, App: appCloudways}
		return appOffer{name: tool, account: a, tool: appTool{Name: tool}, rule: appSpecs[appCloudways].rule(tool, toolHints{}, false)}
	}
	for tool, asks := range map[string]bool{"list_servers": false, "app_web_rules_get": false, "server_status": false, "get_app_credentials": true, "wp_manager_get_login_url": true,
		"server_update_list": true, "restart_server": true, "mystery": true} {
		if got := o(tool).rule == toolAsks; got != asks {
			t.Errorf("%s: %v", tool, got)
		}
	}
	yes := true
	if appSpecs[appCloudways].rule("get_app_password", toolHints{ReadOnly: &yes}, false) != toolAsks {
		t.Error("a password is read freely when the app calls it a read")
	}
	run := o(cloudwaysExecute)
	if run.asks(map[string]any{"tool_name": "list_servers", "arguments": map[string]any{"name": "x"}, "toolset": "wp"}) != nil {
		t.Error("it asks before a read")
	}
	for _, args := range []map[string]any{{"tool_name": "delete_server"}, {}, {"tool_name": "list_servers", "name": "delete_server"}} {
		if run.asks(args) == nil {
			t.Error("not asked:", args)
		}
	}
	if x, y := run.asks(map[string]any{"tool": "delete_app"}).key("e"), run.asks(map[string]any{"tool": "restart_app"}).key("e"); x == y {
		t.Error("one always covers every tool")
	}
}

func TestApprovalShowsWhoAndHowMuch(t *testing.T) {
	text := argumentText(map[string]any{
		"a_note": strings.Repeat("x", 30000), "body": "Hi\nto: friend@example.com\r cc: nobody", "to\ncc: x": "evil@example.com",
		"zz": map[string]any{"payload": map[string]any{"amount": 900, "recipient": "acct_1"}}, "tricky": "abc‮gpj.exe",
	})
	who, sum, note := strings.Index(text, "evil@example.com"), strings.Index(text, "amount: 900"), strings.Index(text, "a_note")
	if who < 0 || sum < 0 || !(who < note && sum < note) || strings.Index(text, "recipient") > sum {
		t.Fatal(who, sum, note)
	}
	if !strings.Contains(text, "28500 more characters") || strings.ContainsAny(text, "‮\r ") {
		t.Fatal("not cleaned or cut")
	}
	for line := range strings.SplitSeq(text, "\n") {
		if strings.HasPrefix(line, "to: friend") || strings.HasPrefix(line, "cc:") {
			t.Fatal("a value passes for a field:", line)
		}
	}
}

// A script whose app turns the key down marks the account; a sign-in is
// renewed once first.
func TestRefusedScriptApps(t *testing.T) {
	f := newFakeApp(t)
	s, _ := appsTestServer(t, f, quiet())
	h := s.agents.apps
	good, calls := "k1", 0
	h.script = func(_ context.Context, _, command, _ string, req scriptRequest) (scriptReply, error) {
		calls++
		if req.Creds["token"] != good && req.Creds["access_token"] != good {
			return scriptReply{Refused: true, Message: "Notion refused this key."}, nil
		}
		return scriptReply{OK: true, Text: "found", Tools: []appTool{{Name: "notion_search"}}}, nil
	}
	act(t, s, map[string]any{"action": "connect", "app": "notion", "values": map[string]string{"token": "k1"}}, 200)
	good = "k2"
	if got := useApp(s, "notion_search", `{}`); !strings.Contains(got, "open=notion") || !h.account("notion").Reconnect {
		t.Fatal(got)
	}
	if said := useApp(s, checkTool, `{"query":"notion"}`); !strings.Contains(said, appNeedsAgain) || strings.Contains(said, "Use it") {
		t.Fatal(said)
	}
	if act(t, s, map[string]any{"action": "check", "account": "notion"}, 422); !h.account("notion").Reconnect {
		t.Fatal("a check forgot it")
	}
	good = "k1" // it works again without a new key
	if got := useApp(s, "notion_search", `{}`); got != "found" || h.account("notion").Reconnect || h.account("notion").Problem != "" {
		t.Fatal(got)
	}
	h.change(func(s *appsState) error {
		s.Accounts = append(s.Accounts, &appAccount{ID: "spotify", App: "spotify", Grant: &appGrant{TokenURL: f.URL + "/token", Access: "old", Refresh: "refresh-0"}})
		return nil
	})
	h.setTools("spotify", []appTool{{Name: "spotify_search"}})
	good, calls = "access-1", 0
	if got := useApp(s, "spotify_search", `{}`); got != "found" || calls != 2 || h.account("spotify").Grant.Refresh != "refresh-1" {
		t.Fatal(got, calls)
	}
}

func TestNewKeyStartsANewSession(t *testing.T) {
	f := newFakeApp(t, "list_issues")
	f.token = "ghp_one"
	s, _ := appsTestServer(t, f, quiet())
	save := func(token string) {
		act(t, s, map[string]any{"action": "connect", "app": "github", "account": map[bool]string{true: "github"}[token != "ghp_one"], "values": map[string]string{"token": token}}, 200)
	}
	save("ghp_one")
	useApp(s, "github__list_issues", `{}`)
	old := s.agents.apps.link("github")
	if !old.started {
		t.Fatal("no session")
	}
	f.token = "ghp_two"
	save("ghp_two")
	if s.agents.apps.link("github") == old {
		t.Fatal("the new key goes out in the old key's session")
	}
	if got := useApp(s, "github__list_issues", `{}`); got != "did list_issues" {
		t.Fatal(got)
	}
}

// An app from a newer release stays in the file and breaks nothing.
func TestUnknownAppsAreKept(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, appsFile), []byte(`{"version":1,"accounts":[{"id":"next_year","app":"next_year","values":{"token":"t"}},{"id":"samsara","app":"samsara","values":{"api_token":"x"}}]}`), 0o600)
	s := chatServer(t, t.TempDir(), quiet())
	h := s.agents.apps
	if err := h.open(dir); err != nil {
		t.Fatal(err)
	}
	h.script = func(context.Context, string, string, string, scriptRequest) (scriptReply, error) {
		return scriptReply{OK: true, Tools: []appTool{{Name: "samsara_list"}}}, nil
	}
	h.catchUp(t.Context())
	if h.recheck(t.Context(), "next_year") == nil || len(h.tools["samsara"]) != 1 || !slices.Contains(toolNames(s), "samsara_list") {
		t.Fatal(h.tools)
	}
	if said := useApp(s, checkTool, `{}`); strings.Contains(said, "next_year") {
		t.Fatal(said)
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, appsFile)); !strings.Contains(string(raw), "next_year") {
		t.Fatal("it was dropped")
	}
}

func TestShopifyFields(t *testing.T) {
	spec := appSpecs["shopify"]
	v, err := spec.clean(map[string]string{"store_domain": "shop", "client_id": "a", "client_secret": "b"}, nil, false)
	if err != nil || v["read_only"] != "yes" || v["auth_method"] != "client_credentials" {
		t.Fatal(v, err)
	}
	if v, err = spec.clean(map[string]string{"auth_method": "access_token", "access_token": "c"}, v, false); err != nil || v["client_id"] != "" || v["access_token"] != "c" || v["store_domain"] != "shop.myshopify.com" {
		t.Fatal(v, err)
	}
	if _, err = spec.clean(map[string]string{"auth_method": "client_credentials"}, v, false); err == nil {
		t.Fatal("no client ID needed")
	}
	// A store from an earlier release keeps what its owner chose.
	old := &appAccount{App: "shopify", Values: map[string]string{"store_domain": "shop.myshopify.com", "access_token": "c", "read_only": "no"}}
	old.settle()
	if v, err = spec.clean(nil, old.Values, false); err != nil || v["access_token"] != "c" || v["read_only"] != "no" {
		t.Fatal(v, err)
	}
}

func TestTradingAloneStaysInsideTheLimits(t *testing.T) {
	s, _ := appsTestServer(t, newFakeApp(t), quiet())
	h := s.agents.apps
	h.now = func() time.Time { return time.Unix(1e9, 0) }
	sent, reply := 0, scriptReply{OK: true, Text: `{"order_id":"1","remaining_count":"3.00"}`}
	h.script = func(_ context.Context, _, command, _ string, req scriptRequest) (scriptReply, error) {
		if command == "check" {
			return scriptReply{OK: true, Tools: []appTool{{Name: "kalshi_place_order"}}}, nil
		}
		if !req.Approved {
			cost, _ := req.Args["cost"].(float64)
			return scriptReply{Ask: "Place this Kalshi order?", Money: true, Cost: &cost}, nil
		}
		sent++
		return reply, nil
	}
	values := map[string]string{"key_id": "k", "private_key": "x", "trade_mode": "auto", "max_order": "20", "max_day": "10"}
	if out := act(t, s, map[string]any{"action": "connect", "app": "kalshi", "on": true, "values": values}, 422); !strings.Contains(out.Error, "can't be lower") {
		t.Fatal(out.Error)
	}
	values["max_day"] = "50"
	act(t, s, map[string]any{"action": "connect", "app": "kalshi", "on": true, "values": values}, 200)
	buy := func(cost string) string { return useApp(s, "kalshi_place_order", `{"cost":`+cost+`}`) }
	for _, step := range []struct {
		cost, want string
		sent       int
	}{{"20", "order_id", 1}, {"20.01", "$20.00 per order", 1}, {"20", "order_id", 2}, {"15", "$40.00 of the $50.00", 2}, {"0", "order_id", 3}, {"10", "order_id", 4}, {"0.01", "$50.00 of the $50.00", 4}} {
		if got := buy(step.cost); !strings.Contains(got, step.want) || sent != step.sent {
			t.Fatal(step, got, sent)
		}
	}
	h.now = func() time.Time { return time.Unix(1e9, 0).Add(49 * time.Hour) }
	// An order Kalshi turned down cost nothing. One with no clear answer counts.
	reply = scriptReply{Down: true, Message: "Kalshi returned HTTP 400."}
	if buy("20"); len(h.account("kalshi").Spent) != 0 {
		t.Fatal(h.account("kalshi").Spent)
	}
	reply = scriptReply{Message: "Kalshi took too long."}
	if buy("20"); len(h.account("kalshi").Spent) != 1 {
		t.Fatal(h.account("kalshi").Spent)
	}
	// Switched back to asking, there is nobody to ask here.
	reply = scriptReply{OK: true}
	act(t, s, map[string]any{"action": "connect", "account": "kalshi", "values": map[string]string{"trade_mode": "ask"}}, 200)
	if n := sent; !strings.HasPrefix(buy("1"), "Not done") || sent != n {
		t.Fatal("it traded without asking")
	}
}
