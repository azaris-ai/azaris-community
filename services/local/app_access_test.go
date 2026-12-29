package main

import (
	"context"
	"maps"
	"slices"
	"strings"
	"testing"
)

const samplePEM = "-----BEGIN " + "PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"

func agentAppList(t *testing.T, s *server, body any, status int) []agentApp {
	t.Helper()
	return into[struct{ Apps []agentApp }](t, request(s, "", "agent/apps", body), status).Apps
}

func TestAgentApps(t *testing.T) {
	f := newFakeApp(t, "list_issues")
	f.answer = func(string, map[string]any) string {
		return `{"data":{"toolkit_connection_statuses":[{"toolkit":"googlecalendar","has_active_connection":true}]}}`
	}
	s, _ := appsTestServer(t, f, quiet())
	if apps := agentAppList(t, s, nil, 200); apps == nil || len(apps) != 0 {
		t.Fatalf("%v", apps)
	}
	f.token = "ghp_good"
	act(t, s, map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": "ghp_good"}}, 200)
	f.token, f.tools = "good", []string{"COMPOSIO_SEARCH_TOOLS"}
	act(t, s, map[string]any{"action": "connect", "app": appComposio, "values": map[string]string{"api_key": "ck_good"}}, 200)
	for _, name := range toolNames(s) {
		if strings.HasSuffix(name, "SEARCH_TOOLS") {
			useApp(s, name, `{}`)
		}
	}
	on := func(apps []agentApp) map[string]bool {
		out := map[string]bool{}
		for _, a := range apps {
			out[a.ID] = a.On
		}
		return out
	}
	set := func(id string, want bool, status int) map[string]bool {
		t.Helper()
		return on(agentAppList(t, s, map[string]any{"id": id, "on": want}, status))
	}
	if got := on(agentAppList(t, s, nil, 200)); !maps.Equal(got, map[string]bool{"github": true, appComposio: true, appComposio + "/googlecalendar": true}) {
		t.Fatal(got)
	}
	if got := set(appComposio+"/googlecalendar", false, 200); got[appComposio+"/googlecalendar"] || !got[appComposio] || !got["github"] {
		t.Fatal(got)
	}
	if a := s.agents.apps.account(appComposio).Toolkits["googlecalendar"].Access; a.allows(defaultAgent) || !a.allows("later") {
		t.Fatalf("%+v", a)
	}
	if got := set("github", false, 200); got["github"] || slices.Contains(toolNames(s), "github__list_issues") {
		t.Fatal(got)
	}
	// Switched on for everybody is the same as no choice.
	if set("github", true, 200); s.agents.apps.account("github").Access != nil || !slices.Contains(toolNames(s), "github__list_issues") {
		t.Fatal("still switched off")
	}
	// What comes through Composio can't be on while Composio is off.
	if got := set(appComposio, false, 200); got[appComposio+"/googlecalendar"] {
		t.Fatal(got)
	}
	set(appComposio+"/googlecalendar", true, 404)
	set("notion", true, 404)
}

// Servers the owner added are apps of their own, and one that is connected
// later under the same ID starts with everybody.
func TestAddedServersHaveTheirOwnSwitch(t *testing.T) {
	f := newFakeApp(t, "find")
	f.token = "key"
	s, _ := appsTestServer(t, f, quiet())
	add := func(name, path string) {
		t.Helper()
		act(t, s, map[string]any{"action": "connect", "app": appCustom, "label": name, "values": map[string]string{"url": f.URL + path, "token": "key"}}, 200)
	}
	add("Family notes", "/a")
	add("Shop stock", "/b")
	apps := agentAppList(t, s, map[string]any{"id": appCustom, "on": false}, 200)
	if len(apps) != 2 || apps[0] != (agentApp{appCustom, appCustom, "Family notes", "127.0.0.1", false}) || apps[1].Name != "Shop stock" || !apps[1].On {
		t.Fatalf("%+v", apps)
	}
	act(t, s, map[string]any{"action": "disconnect", "account": appCustom}, 200)
	add("Something else", "/c")
	for _, a := range agentAppList(t, s, nil, 200) {
		if !a.On {
			t.Fatalf("%+v", a)
		}
	}
}

// Two GitHub accounts are told apart by whose they are, and two servers by
// where they are, without the owner naming them.
func TestAccountsNameThemselves(t *testing.T) {
	f := newFakeApp(t, "list_issues")
	s, _ := appsTestServer(t, f, quiet())
	connect := func(token, login string, status int) appsAnswer {
		f.token, f.login = token, login
		return act(t, s, map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": token}}, status)
	}
	connect("ghp_one", "sam-work", 200)
	if out := connect("ghp_two", "sam-work", 422); !strings.Contains(out.Error, "@sam-work is already connected") {
		t.Fatal(out.Error)
	}
	out := connect("ghp_two", "sam-home", 200)
	if a := out.State.Accounts[1]; a.Values["login"] != "@sam-home" || s.agents.apps.account(a.ID).name() != "GitHub (@sam-home)" {
		t.Fatalf("%+v", a)
	}
	// Each has its own switch in the agent's settings.
	act(t, s, map[string]any{"action": "rename", "account": "github", "label": "Work"}, 200)
	apps := agentAppList(t, s, map[string]any{"id": "github", "on": false}, 200)
	if want := []agentApp{{"github", "github", "GitHub", "Work · sam-work", false}, {"github_2", "github", "GitHub", "sam-home", true}}; !slices.Equal(apps, want) {
		t.Fatalf("%+v", apps)
	}
	for i, want := range []string{"127.0.0.1", "127.0.0.1 2"} {
		f.token = "key"
		out := act(t, s, map[string]any{"action": "connect", "app": appCustom, "values": map[string]string{"url": f.URL + "/" + string(rune('a'+i)), "token": "key"}}, 200)
		if a := s.agents.apps.account(out.Account); a.Label != want {
			t.Fatal(a.Label)
		}
	}
	if out := act(t, s, map[string]any{"action": "connect", "app": appCustom, "values": map[string]string{"url": f.URL + "/a", "token": "key"}}, 422); !strings.Contains(out.Error, "already connected") {
		t.Fatal(out.Error)
	}
}

func TestCalendarBorrowsTheMailPassword(t *testing.T) {
	s, _ := appsTestServer(t, newFakeApp(t), quiet())
	s.agents.apps.script = func(context.Context, string, string, string, scriptRequest) (scriptReply, error) {
		return scriptReply{OK: true, Tools: []appTool{{Name: "list_events"}}}, nil
	}
	mail := act(t, s, map[string]any{"action": "connect", "app": "email", "values": map[string]string{"provider": "icloud", "email": "sam@icloud.com", "password": "abcd-efgh-ijkl-mnop"}}, 200)
	act(t, s, map[string]any{"action": "connect", "app": "apple_calendar", "from": mail.Account, "values": map[string]string{"email": "sam@icloud.com"}}, 200)
	if v := s.agents.apps.account("apple_calendar").Values; v["password"] != "abcd-efgh-ijkl-mnop" || v["email"] != "sam@icloud.com" {
		t.Fatal(v)
	}
	act(t, s, map[string]any{"action": "disconnect", "account": "apple_calendar"}, 200)
	act(t, s, map[string]any{"action": "connect", "app": "apple_calendar", "from": "github", "values": map[string]string{}}, 422)
	// The switch beside the key counts from the first call.
	if out := act(t, s, map[string]any{"action": "connect", "app": "kalshi", "on": true, "values": map[string]string{"key_id": "a952bcbe-ec3b-4b5b-b8f9-11dae589608c", "private_key": samplePEM}}, 200); !s.agents.apps.account(out.Account).Allow {
		t.Fatal("the switch was lost")
	}
}

func TestRelinkAfterAnImport(t *testing.T) {
	f := newFakeApp(t, "list_issues")
	f.token = "ghp_good"
	s, _ := appsTestServer(t, f, quiet())
	act(t, s, map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": "ghp_good"}}, 200)
	h := s.agents.apps
	if err := h.relink([]string{"github", "notion", "google-calendar", "telegram", "apps", "composio", "my-own-thing", "Notion", ""}); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, r := range h.view(nil).Relink {
		ids = append(ids, r.ID)
	}
	if !slices.Equal(ids, []string{"notion", "google_calendar", appComposio}) {
		t.Fatal(ids)
	}
	if act(t, s, map[string]any{"action": "dismiss"}, 200); h.view(nil).Relink != nil {
		t.Fatal("still there")
	}
}
