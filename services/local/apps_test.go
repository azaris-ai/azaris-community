package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func doIntegrationReq(t *testing.T, h http.Handler, method, path, body string, mutate ...func(*http.Request)) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Host = "127.0.0.1:3210"
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:3210")
	}
	for _, m := range mutate {
		m(req)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// fakeApp is one server that plays every app: their MCP servers, their check
// addresses and their sign-in services.
type fakeApp struct {
	acts bool // its Composio takes an action for each app
	*httptest.Server
	mu     sync.Mutex
	token  string // the bearer it accepts
	login  string // whose token it is
	calls  []string
	bodies []string
	answer func(tool string, args map[string]any) string
	tools  []string
	forms  []url.Values
}

func newFakeApp(t *testing.T, tools ...string) *fakeApp {
	f := &fakeApp{token: "good", tools: tools}
	f.Server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeApp) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, _ := io.ReadAll(r.Body)
	reply := func(v any) { w.Header().Set("Content-Type", "application/json"); json.NewEncoder(w).Encode(v) }
	switch {
	case strings.Contains(r.URL.Path, "/.well-known/oauth-protected-resource"):
		reply(map[string]any{"resource": f.URL, "authorization_servers": []string{f.URL}})
		return
	case strings.Contains(r.URL.Path, "/.well-known/oauth-authorization-server"):
		reply(map[string]any{"issuer": f.URL, "authorization_endpoint": f.URL + "/authorize", "token_endpoint": f.URL + "/token", "registration_endpoint": f.URL + "/register"})
		return
	case r.URL.Path == "/register":
		reply(map[string]any{"client_id": "client-1"})
		return
	case r.URL.Path == "/token":
		form, _ := url.ParseQuery(string(raw))
		f.forms = append(f.forms, form)
		if form.Get("grant_type") == "refresh_token" && form.Get("refresh_token") != "refresh-"+fmt.Sprint(len(f.forms)-1) {
			w.WriteHeader(400)
			return
		}
		f.token = "access-" + fmt.Sprint(len(f.forms))
		reply(map[string]any{"access_token": f.token, "refresh_token": "refresh-" + fmt.Sprint(len(f.forms)), "expires_in": 3600})
		return
	}
	if got := r.Header.Get("Authorization"); got != "Bearer "+f.token && r.Header.Get("X-Consumer-Api-Key") != "ck_"+f.token {
		w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="`+f.URL+`/.well-known/oauth-protected-resource"`)
		w.WriteHeader(401)
		return
	}
	if f.login != "" && r.URL.Path == "/user" {
		reply(map[string]string{"login": f.login})
		return
	}
	var m struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		} `json:"params"`
	}
	json.Unmarshal(raw, &m)
	answer := func(result any) { reply(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": result}) }
	switch m.Method {
	case "initialize":
		w.Header().Set("Mcp-Session-Id", "s1")
		answer(map[string]any{"protocolVersion": "2025-06-18"})
	case "tools/list":
		var list []map[string]any
		for _, name := range f.tools {
			fields := map[string]any{"title": map[string]any{"type": "string"}}
			if f.acts && name == composioManage {
				fields["action"] = map[string]any{"type": "string"}
			}
			list = append(list, map[string]any{"name": name, "description": "Does " + name, "inputSchema": map[string]any{"type": "object", "properties": fields}})
		}
		answer(map[string]any{"tools": list})
	case "tools/call":
		f.calls = append(f.calls, m.Params.Name)
		f.bodies = append(f.bodies, string(raw))
		text := "did " + m.Params.Name
		if f.answer != nil {
			text = f.answer(m.Params.Name, m.Params.Arguments)
		}
		// As a stream, with something else in front.
		w.Header().Set("Content-Type", "text/event-stream")
		result, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"content": []any{map[string]string{"type": "text", "text": text}}}})
		fmt.Fprintf(w, "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\ndata: %s\n\n", result)
	default:
		w.WriteHeader(202)
	}
}

func (f *fakeApp) called() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

// appsServer is a server whose hub talks to f instead of the internet.
func appsTestServer(t *testing.T, f *fakeApp, b backend) (*server, string) {
	t.Helper()
	dir := t.TempDir()
	s := chatServer(t, dir, b)
	h := s.agents.apps
	h.net.allowInsecureNet = true
	h.later = func(work func()) { work() }
	h.rewrite = func(address string) string {
		u, err := url.Parse(address)
		if err != nil || u.Host == "" {
			return address
		}
		return f.URL + u.Path
	}
	if err := h.open(dir); err != nil {
		t.Fatal(err)
	}
	return s, dir
}

func quiet() scripted {
	return func(context.Context, string, string, *activityStream, func(string) error) event { return evDone }
}

type appsAnswer struct {
	appsView
	State   appsView    `json:"state"`
	Error   string      `json:"error"`
	Account string      `json:"account"`
	SignIn  signInStart `json:"signIn"`
	URL     string      `json:"url"`

	Connected bool `json:"connected"`
}

func act(t *testing.T, s *server, body map[string]any, status int) appsAnswer {
	t.Helper()
	return into[appsAnswer](t, request(s, "", "apps", body), status)
}

func toolNames(s *server) []string {
	var names []string
	for _, tool := range (appTools{s: s}).list() {
		names = append(names, tool.(wireTool).Name)
	}
	return names
}

func useApp(s *server, name, args string) string { return useAppOf(appTools{s: s}, name, args) }

func useAppAsGuest(s *server, name, args string) string {
	return useAppOf(appTools{s: s, guests: true}, name, args)
}

func useAppOf(tools appTools, name, args string) string {
	result, ok := tools.use(context.Background(), name, json.RawMessage(args))
	if !ok {
		return "no such tool"
	}
	return result.(mcpResult).text()
}

// answerNext answers the next question the owner gets and returns its text.
func answerNext(t *testing.T, s *server, answer string) string {
	t.Helper()
	for range 400 {
		s.prompts.mu.Lock()
		for id, p := range s.prompts.entries {
			detail := p.label + "\n" + p.detail
			s.prompts.mu.Unlock()
			if code := request(s, "", "respond", map[string]any{"id": id, "answer": answer}).Code; code != 200 {
				t.Fatalf("respond: %d", code)
			}
			return detail
		}
		s.prompts.mu.Unlock()
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("the owner was never asked")
	return ""
}

func startTurn(t *testing.T, s *server) string {
	t.Helper()
	chat := newUUID()
	if code := request(s, "", "chat", map[string]any{"sessionId": chat, "turnId": newUUID(), "message": "go"}).Code; code != 200 {
		t.Fatal(code)
	}
	return chat
}

func TestAppCatalog(t *testing.T) {
	seen := map[string]bool{}
	for id, a := range appSpecs {
		if a.Name == "" || a.About == "" || !(a.Script || a.MCP != "" || a.Kind == "custom") {
			t.Errorf("%s is incomplete", id)
		}
		for _, f := range a.Fields {
			if f.Key == "" || f.Label == "" {
				t.Errorf("%s has a field without a name", id)
			}
		}
		if a.MCP != "" && a.MCP[0] != '{' {
			address, _ := a.server(map[string]string{"project_ref": "abcdefghijklmnop"}, true)
			if err := validateCustomHTTPSURL(address, false); err != nil {
				t.Errorf("%s: %v", id, err)
			}
		}
	}
	// The agent has no browser here, and an address in the setup help is a link.
	inBrowser, bare := regexp.MustCompile(`(?i)in its browser|your browser`), regexp.MustCompile(`\([a-z]+(\.[a-z]+)+\)`)
	for id, a := range appSpecs {
		for _, line := range append(slices.Clone(a.How), a.Steps...) {
			if inBrowser.MatchString(line) || bare.MatchString(line) {
				t.Errorf("%s: %s", id, line)
			}
		}
	}
	for _, id := range []string{"rfms", "walmart", "motive"} {
		if appSpecs[id].Switch == nil {
			t.Errorf("%s has no switch to allow changes", id)
		}
	}
	for _, kit := range []string{"basecamp", "jobber", "xero"} {
		if toolkitNames[kit] == "" {
			t.Errorf("%s isn't in the list of apps", kit)
		}
	}
	for _, d := range appDirectory {
		if seen[d.ID] {
			t.Errorf("%s is listed twice", d.ID)
		}
		if seen[d.ID] = true; !d.Tile && d.Toolkit == "" {
			t.Errorf("%s has no way to connect", d.ID)
		}
		if d.Tile && d.Toolkit == "" && appSpecs[d.ID] == nil {
			t.Errorf("%s is on the page, but nothing here knows it", d.ID)
		}
	}
}

func TestToastLocations(t *testing.T) {
	one, two := "6f1c2b3a-1d2e-4f5a-9b8c-7d6e5f4a3b2c", "7f1c2b3a-1d2e-4f5a-9b8c-7d6e5f4a3b2c"
	in := map[string]string{"client_id": "id", "client_secret": "secret", "restaurant_guid": "Downtown: " + strings.ToUpper(two) + "\nHarbor " + one + ", " + one, "api_url": "ws-api.toasttab.com/orders"}
	v, err := appSpecs["toast"].clean(in, nil, false)
	if err != nil || v["restaurant_guid"] != one+"\n"+two || v["api_url"] != "https://ws-api.toasttab.com" {
		t.Fatal(v, err)
	}
	for key, bad := range map[string]string{"restaurant_guid": "Downtown", "api_url": "https://toasttab.com.evil.example/api"} {
		wrong := maps.Clone(in)
		wrong[key] = bad
		if _, err := appSpecs["toast"].clean(wrong, nil, false); err == nil {
			t.Errorf("%s should be refused", bad)
		}
	}
}

func TestToolRules(t *testing.T) {
	yes, no := true, false
	github, paypal := appSpecs[appGitHub], &appSpec{Gated: []string{"refund"}, Deny: []string{"debug"}}
	for _, c := range []struct {
		spec  *appSpec
		tool  string
		hints toolHints
		allow bool
		want  toolRule
	}{
		{github, "list_issues", toolHints{}, false, toolFree},
		{github, "create_issue", toolHints{}, false, toolFree},
		{github, "delete_file", toolHints{}, false, toolAsks},
		{paypal, "refund", toolHints{}, false, toolHidden},
		{paypal, "refund", toolHints{}, true, toolAsks},
		{paypal, "debug", toolHints{}, true, toolHidden},
		{&appSpec{}, "wipeEverything", toolHints{}, false, toolAsks},
		{&appSpec{}, "sync", toolHints{Destructive: &yes}, false, toolAsks},
		{&appSpec{}, "sync", toolHints{Destructive: &no}, false, toolFree},
		{&appSpec{AskWrites: true}, "create_post", toolHints{}, false, toolAsks},
		{&appSpec{AskWrites: true}, "update_list", toolHints{}, false, toolAsks},
		{&appSpec{AskWrites: true}, "get_post", toolHints{}, false, toolFree},
		{&appSpec{AskWrites: true}, "get_post", toolHints{ReadOnly: &no}, false, toolAsks},
		{&appSpec{GuardDelete: true}, "delete_contact", toolHints{}, false, toolHidden},
	} {
		if got := c.spec.rule(c.tool, c.hints, c.allow); got != c.want {
			t.Errorf("%s: %d, want %d", c.tool, got, c.want)
		}
	}
	for slug, guarded := range map[string]bool{
		"GMAIL_DELETE_MESSAGE": true, "GMAIL_MOVE_TO_TRASH": true, "GMAIL_SEND_EMAIL": false, "GOOGLECALENDAR_DELETE_EVENT": false,
		"BOX_LIST_TRASHED_ITEMS": false, "GOOGLEADS_MUTATE_CAMPAIGN_BUDGETS": true, "HIGHLEVEL_REMOVE_CONTACT_TAGS": false,
	} {
		if guardedSlug(slug) != guarded {
			t.Errorf("%s: guarded should be %v", slug, guarded)
		}
	}
}

func TestConnectAndApprove(t *testing.T) {
	f := newFakeApp(t, "list_issues", "delete_file")
	release := make(chan string)
	s, dir := appsTestServer(t, f, held(release))
	defer close(release)

	if out := act(t, s, map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": "ghp_wrong"}}, 422); !strings.Contains(out.Error, "refused") || len(out.State.Accounts) != 0 {
		t.Fatal(out)
	}
	f.token = "ghp_good"
	changed := make(chan struct{}, 9)
	defer s.agents.apps.onChange(func() { changed <- struct{}{} })()
	w := request(s, "", "apps", map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": "ghp_good"}})
	if strings.Contains(w.Body.String(), "ghp_good") {
		t.Fatal("the key came back")
	}
	out := into[appsAnswer](t, w, 200)
	if a := out.State.Accounts[0]; out.Account != "github" || a.Tools != 2 || !slices.Equal(a.Saved, []string{"token"}) || a.Checked == 0 {
		t.Fatalf("%+v", a)
	}
	<-changed // open conversations hear of it, so nobody needs a new chat
	if names := toolNames(s); !slices.Equal(names, []string{checkTool, "github__list_issues", "github__delete_file"}) {
		t.Fatal(names)
	}
	if got := useApp(s, "github__list_issues", `{}`); got != "did list_issues" {
		t.Fatal(got)
	}

	// A risky one waits for the owner. Without a chat there is nobody to ask.
	if got := useApp(s, "github__delete_file", `{"title":"a"}`); !strings.HasPrefix(got, "Not done") || len(f.called()) != 1 {
		t.Fatal(got)
	}
	chat := startTurn(t, s)
	answer := make(chan string, 1)
	ask := func() { answer <- useApp(s, "github__delete_file", `{"title":"notes.md","chat_id":"`+chat+`"}`) }
	go ask()
	if detail := answerNext(t, s, "deny"); !strings.Contains(detail, "Delete file in GitHub?") || !strings.Contains(detail, "title: notes.md") || strings.Contains(detail, "chat_id") {
		t.Fatal(detail)
	}
	if got := <-answer; !strings.Contains(got, "said no") || len(f.called()) != 1 {
		t.Fatal(got)
	}
	go ask()
	answerNext(t, s, "always")
	if got := <-answer; got != "did delete_file" {
		t.Fatal(got)
	}
	if ask(); <-answer != "did delete_file" || strings.Contains(strings.Join(f.bodies, ""), "chat_id") {
		t.Fatal("it asked again, or passed the chat on")
	}
	// The owner can take it back.
	yes := s.agents.apps.account("github").Always[0]
	act(t, s, map[string]any{"action": "forget", "account": "github", "agent": yes.Agent, "tool": yes.Tool}, 200)
	if len(s.agents.apps.account("github").Always) != 0 {
		t.Fatal("still allowed")
	}

	// Saved for the next start, readable by nobody else.
	info, err := os.Stat(filepath.Join(dir, appsFile))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatal(info, err)
	}
	again := newAppsHub()
	if err := again.open(dir); err != nil || again.account("github").Values["token"] != "ghp_good" || len(again.offers(defaultAgent)) != 2 {
		t.Fatal("not saved")
	}

	// A key the app stops accepting says so, and says how to go on.
	f.token = "other"
	if got := useApp(s, "github__list_issues", `{}`); !strings.Contains(got, "/app/integrations?open=github") {
		t.Fatal(got)
	}
	if a := act(t, s, map[string]any{"action": "check", "account": "github"}, 422).State.Accounts[0]; !a.Reconnect || a.Problem == "" {
		t.Fatalf("%+v", a)
	}
	act(t, s, map[string]any{"action": "disconnect", "account": "github"}, 200)
	if names := toolNames(s); len(names) != 1 {
		t.Fatal(names)
	}
}

func TestNobodyApprovesInTheBackground(t *testing.T) {
	f := newFakeApp(t, "delete_file")
	f.token = "ghp_good"
	var s *server
	said := ""
	s, _ = appsTestServer(t, f, scripted(func(_ context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		said = useApp(s, "github__delete_file", `{}`)
		emit("done")
		return evDone
	}))
	act(t, s, map[string]any{"action": "connect", "app": "github", "values": map[string]string{"token": "ghp_good"}}, 200)
	if _, err := s.converse(t.Context(), conversation{source: "telegram", key: "1"}, "delete it"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(said, "owner's yes") || len(f.called()) != 0 {
		t.Fatal(said, f.called())
	}
}

func TestSeveralAccountsAndAccess(t *testing.T) {
	f := newFakeApp(t, "list_issues")
	f.token = "ghp_good"
	s, _ := appsTestServer(t, f, quiet())
	connect := func(label, token string, status int) appsAnswer {
		return act(t, s, map[string]any{"action": "connect", "app": "github", "label": label, "values": map[string]string{"token": token}}, status)
	}
	connect("Home", "ghp_good", 200)
	if out := connect("Home", "ghp_good", 422); !strings.Contains(out.Error, "already") {
		t.Fatal(out.Error)
	}
	f.token = "ghp_two"
	connect("Work", "ghp_two", 200)
	if names := toolNames(s); !slices.Contains(names, "github_2__list_issues") || !slices.Contains(names, "github__list_issues") {
		t.Fatal(names)
	}
	act(t, s, map[string]any{"action": "access", "account": "github_2", "access": map[string]any{"later": true, "agents": map[string]bool{defaultAgent: false, "stranger": true}}}, 200)
	if got := useApp(s, "github_2__list_issues", `{}`); got != "no such tool" {
		t.Fatal(got)
	}
	a := s.agents.apps.account("github_2")
	if a.Access.allows(defaultAgent) || !a.Access.allows("later") || len(a.Access.Agents) != 1 {
		t.Fatalf("%+v", a.Access)
	}
	if said := useApp(s, checkTool, `{"query":"github"}`); !strings.Contains(said, `"status":"connected"`) || strings.Contains(said, "Work") {
		t.Fatal(said)
	}
	act(t, s, map[string]any{"action": "disconnect", "account": "github"}, 200)
	if said := useApp(s, checkTool, `{"query":"GitHub"}`); !strings.Contains(said, appIsOff) {
		t.Fatal(said)
	}
	for said, query := range map[string]string{appIsAvailable: "notion", "/app/integrations?open=custom_mcp": "my own thing"} {
		if got := useApp(s, checkTool, `{"query":"`+query+`"}`); !strings.Contains(got, said) {
			t.Fatal(got)
		}
	}
}

func TestAppSignIn(t *testing.T) {
	f := newFakeApp(t, "search", "send_mail")
	s, _ := appsTestServer(t, f, quiet())
	h := s.agents.apps
	start := act(t, s, map[string]any{"action": "sign-in", "app": appCustom, "label": "My server", "values": map[string]string{"url": f.URL + "/mcp"}, "origin": "http://localhost:3210"}, 200).SignIn
	u, _ := url.Parse(start.URL)
	q := u.Query()
	if u.Path != "/authorize" || q.Get("code_challenge_method") != "S256" || q.Get("redirect_uri") != "http://localhost:3210/oauth/callback" || start.Manual {
		t.Fatal(start)
	}
	back := func(query string) *httptest.ResponseRecorder {
		return doIntegrationReq(t, s, "GET", appCallback+"?"+query, "", func(r *http.Request) { r.RemoteAddr = "127.0.0.1:9" })
	}
	if w := back("state=guess&code=c"); w.Code != 400 || len(f.forms) != 0 {
		t.Fatal(w.Code)
	}
	if w := back("state=" + url.QueryEscape(q.Get("state")) + "&code=c1"); w.Code != 303 || strings.Contains(w.Header().Get("Location"), "code") {
		t.Fatal(w.Code, w.Body)
	}
	if w := back("state=" + url.QueryEscape(q.Get("state")) + "&code=c1"); w.Code != 400 {
		t.Fatal("a sign-in finished twice")
	}
	if form := f.forms[0]; form.Get("code_verifier") == "" || form.Get("client_id") != "client-1" || form.Get("code") != "c1" {
		t.Fatal(form)
	}
	if got := useApp(s, "my_server__search", `{}`); got != "did search" {
		t.Fatal(got, toolNames(s))
	}
	// Many calls at once renew the token once. The new one is saved.
	h.now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() {
			if got := useApp(s, "my_server__search", `{}`); got != "did search" {
				t.Error(got)
			}
		})
	}
	group.Wait()
	if len(f.forms) != 2 || h.account(appCustom).Grant.Refresh != "refresh-2" {
		t.Fatal(len(f.forms), h.account(appCustom).Grant)
	}
	// The app turns the token down early: one renewal, then it works.
	f.token = "other"
	if got := useApp(s, "my_server__search", `{}`); got != "did search" || len(f.forms) != 3 {
		t.Fatal(got, len(f.forms))
	}
	// And when the sign-in is over for good, it says so once.
	h.change(func(s *appsState) error { s.find(appCustom).Grant.Refresh = "old"; return nil })
	f.token = "other"
	if got := useApp(s, "my_server__search", `{}`); !strings.Contains(got, "connected again") || !h.account(appCustom).Reconnect {
		t.Fatal(got)
	}
}

func TestSignInOnlyReturnsHere(t *testing.T) {
	h := newAppsHub()
	for origin, want := range map[string]string{
		"http://localhost:3210": "http://localhost:3210/oauth/callback", "https://azaris.example": "https://azaris.example/oauth/callback",
		"http://azaris.example": "", "javascript:x": "", "https://a.example/path": "", "https://u@a.example": "",
	} {
		got, manual, err := h.returnTo(appOAuth{}, origin)
		if got != want || manual || (err == nil) != (want != "") {
			t.Errorf("%s: %s %v", origin, got, err)
		}
	}
	if got, manual, _ := h.returnTo(appOAuth{Loopback: true}, "https://azaris.example"); got != loopbackReturn || !manual {
		t.Fatal(got)
	}
	if got, _, _ := h.returnTo(appOAuth{IPLoopback: true}, "http://localhost:3210"); got != "http://127.0.0.1:3210/oauth/callback" {
		t.Fatal(got)
	}
}

func TestComposioSwitches(t *testing.T) {
	f := newFakeApp(t, "COMPOSIO_SEARCH_TOOLS", "COMPOSIO_MULTI_EXECUTE_TOOL", "COMPOSIO_MANAGE_CONNECTIONS", "COMPOSIO_REMOTE_WORKBENCH")
	f.answer = func(tool string, args map[string]any) string {
		switch tool {
		case "COMPOSIO_SEARCH_TOOLS":
			return `{"data":{"toolkit_connection_statuses":[{"toolkit":"gmail","has_active_connection":true},{"toolkit":"slack","has_active_connection":false}]}}`
		case "COMPOSIO_MANAGE_CONNECTIONS":
			return `{"data":{"results":{"notion":{"status":"initiated","redirect_url":"https://connect.composio.dev/link/x"}}}}`
		}
		return "ok"
	}
	release := make(chan string)
	s, _ := appsTestServer(t, f, held(release))
	defer close(release)
	act(t, s, map[string]any{"action": "connect", "app": appComposio, "values": map[string]string{"api_key": "ck_good"}}, 200)
	if names := toolNames(s); slices.Contains(names, "composio__COMPOSIO_REMOTE_WORKBENCH") || !slices.Contains(names, "COMPOSIO_SEARCH_TOOLS") && !slices.Contains(names, "composio__COMPOSIO_SEARCH_TOOLS") {
		t.Fatal(names)
	}
	name := func(tool string) string {
		for _, n := range toolNames(s) {
			if strings.HasSuffix(n, tool) {
				return n
			}
		}
		return tool
	}
	useApp(s, name("COMPOSIO_SEARCH_TOOLS"), `{}`)
	kits := s.agents.apps.account(appComposio).Toolkits
	if len(kits) != 1 || !kits["gmail"].Connected {
		t.Fatal(kits)
	}
	if said := useApp(s, checkTool, `{"query":"gmail"}`); !strings.Contains(said, `"status":"connected"`) {
		t.Fatal(said)
	}
	chat := startTurn(t, s)
	run := func(slug string) string {
		return useApp(s, name("COMPOSIO_MULTI_EXECUTE_TOOL"), `{"chat_id":"`+chat+`","tools":[{"tool_slug":"`+slug+`","arguments":{"note":"GMAIL_DELETE_MESSAGE"}}]}`)
	}
	asked := func(slug, answer string) (detail, got string) {
		done := make(chan string, 1)
		go func() { done <- run(slug) }()
		detail = answerNext(t, s, answer)
		return detail, <-done
	}
	if got := run("GMAIL_FETCH_EMAILS"); got != "ok" {
		t.Fatal(got)
	}
	sent := len(f.called())
	if detail, got := asked("GMAIL_SEND_EMAIL", "deny"); !strings.Contains(detail, "Send email in Gmail?") || !strings.Contains(got, "said no") || len(f.called()) != sent {
		t.Fatal(detail, got)
	}
	if _, got := asked("GMAIL_SEND_EMAIL", "always"); got != "ok" || run("gmail_send_email") != "ok" {
		t.Fatal(got)
	}
	// That was for mail only.
	if detail, got := asked("GMAIL_SEND_EMAIL\"},{\"tool_slug\":\"STRIPE_CREATE_REFUND", "deny"); !strings.Contains(detail, "Create refund in Stripe") || !strings.Contains(got, "said no") {
		t.Fatal(detail, got)
	}
	if detail, _ := asked("gmail send.email", "deny"); !strings.Contains(detail, "can't tell") {
		t.Fatal(detail)
	}
	if got := run("gmail_delete_message"); !strings.Contains(got, "Allow deleting and clearing") || !strings.Contains(got, "open=gmail") {
		t.Fatal(got)
	}
	// Taking an account out of Composio waits for a yes, each time.
	unlink := func(answer string) (detail, got string) {
		done := make(chan string, 1)
		go func() {
			done <- useApp(s, name(composioManage), `{"chat_id":"`+chat+`","toolkits":[{"name":"gmail","action":"remove","account_id":"ca_1"}]}`)
		}()
		detail = answerNext(t, s, answer)
		return detail, <-done
	}
	sent = len(f.called())
	if detail, got := unlink("deny"); !strings.Contains(detail, "Disconnect Gmail in Composio?") || !strings.Contains(detail, "ca_1") || !strings.Contains(got, "said no") || len(f.called()) != sent {
		t.Fatal(detail, got)
	}
	for range 2 {
		if _, got := unlink("once"); strings.Contains(got, "Not done") {
			t.Fatal(got)
		}
	}
	if len(f.called()) != sent+2 {
		t.Fatal(f.called())
	}
	act(t, s, map[string]any{"action": "switch", "account": appComposio, "toolkit": "gmail", "on": true}, 200)
	if _, got := asked("GMAIL_DELETE_MESSAGE", "once"); got != "ok" {
		t.Fatal(got)
	}
	act(t, s, map[string]any{"action": "access", "account": appComposio, "toolkit": "gmail", "access": map[string]any{"later": false, "agents": map[string]bool{}}}, 200)
	if got := run("GMAIL_SEND_EMAIL"); !strings.Contains(got, "switched off for you") {
		t.Fatal(got)
	}
	if out := act(t, s, map[string]any{"action": "composio", "toolkit": "notion", "on": true}, 200); out.URL != "https://connect.composio.dev/link/x" {
		t.Fatal(out.URL)
	}
}

func TestComposioSignIn(t *testing.T) {
	f := newFakeApp(t, "COMPOSIO_SEARCH_TOOLS", "COMPOSIO_MANAGE_CONNECTIONS")
	f.answer = func(string, map[string]any) string {
		return `{"data":{"results":{"notion":{"status":"initiated","redirect_url":"https://connect.composio.dev/link/x"}}}}`
	}
	s, _ := appsTestServer(t, f, quiet())
	h := s.agents.apps
	signIn := func(who map[string]any) {
		t.Helper()
		body := map[string]any{"action": "sign-in", "origin": "http://localhost:3210"}
		maps.Copy(body, who)
		u, _ := url.Parse(act(t, s, body, 200).SignIn.URL)
		// Without offline_access the sign-in would end within the hour.
		if u.Path != "/authorize" || !strings.Contains(u.Query().Get("scope"), "offline_access") {
			t.Fatal(u)
		}
		w := doIntegrationReq(t, s, "GET", appCallback+"?code=c&state="+url.QueryEscape(u.Query().Get("state")), "", func(r *http.Request) { r.RemoteAddr = "127.0.0.1:9" })
		if w.Code != 303 {
			t.Fatal(w.Code, w.Body)
		}
	}
	headers := func() map[string]string {
		t.Helper()
		at, err := h.reach(h.account(appComposio))
		if err != nil {
			t.Fatal(err)
		}
		return at.headers
	}
	signIn(map[string]any{"app": appComposio})
	if got := headers(); len(got) != 1 || got["Authorization"] != "Bearer access-1" {
		t.Fatal(got)
	}
	if out := act(t, s, map[string]any{"action": "composio", "toolkit": "notion", "on": true}, 200); out.URL != "https://connect.composio.dev/link/x" || !out.State.Accounts[0].SignedIn {
		t.Fatal(out)
	}
	// It renews itself.
	h.now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	act(t, s, map[string]any{"action": "check", "account": appComposio}, 200)
	if got := headers(); got["Authorization"] != "Bearer access-2" {
		t.Fatal(got)
	}
	// A key takes the place of the sign-in, and the other way round. What the
	// owner chose for the account stays.
	act(t, s, map[string]any{"action": "switch", "account": appComposio, "toolkit": "gmail", "on": true}, 200)
	act(t, s, map[string]any{"action": "connect", "account": appComposio, "values": map[string]string{}}, 422)
	if h.account(appComposio).Grant == nil {
		t.Fatal("a change that failed ended the sign-in")
	}
	key := "ck_" + f.token
	act(t, s, map[string]any{"action": "connect", "account": appComposio, "values": map[string]string{"api_key": key}}, 200)
	if got := headers(); len(got) != 1 || got["x-consumer-api-key"] != key || h.account(appComposio).Grant != nil {
		t.Fatal(got)
	}
	signIn(map[string]any{"account": appComposio})
	a := h.account(appComposio)
	if got := headers(); len(got) != 1 || got["Authorization"] == "" || a.Values["api_key"] != "" || !a.Toolkits["gmail"].Allow {
		t.Fatal(got, a)
	}
	act(t, s, map[string]any{"action": "sign-in", "app": appComposio, "origin": "http://localhost:3210"}, 422)
}

// Composio adds a connection each time it is given only an app's name, so a
// look has to say that it is one.
func TestComposioLooksBeforeItAdds(t *testing.T) {
	f := newFakeApp(t, "COMPOSIO_MANAGE_CONNECTIONS")
	var did []string
	accounts := `[]`
	f.answer = func(_ string, args map[string]any) string {
		one := args["toolkits"].([]any)[0].(map[string]any)
		did = append(did, fmt.Sprint(one["action"]))
		if one["action"] == "add" {
			return `{"data":{"results":{"googlesuper":{"toolkit":"googlesuper","status":"initiated","redirect_url":"https://connect.composio.dev/link/x"}}}}`
		}
		return `{"data":{"results":{"googlesuper":{"toolkit":"googlesuper","accounts":` + accounts + `}}}}`
	}
	s, _ := appsTestServer(t, f, quiet())
	h := s.agents.apps
	act(t, s, map[string]any{"action": "connect", "app": appComposio, "values": map[string]string{"api_key": "ck_good"}}, 200)
	h.setTools(appComposio, []appTool{{Name: "COMPOSIO_MANAGE_CONNECTIONS", InputSchema: json.RawMessage(`{"properties":{"toolkits":{"items":{"properties":{"action":{"enum":["add","list"]}}}}}}`)}})
	ask := func(start bool) appsAnswer {
		t.Helper()
		return act(t, s, map[string]any{"action": "composio", "toolkit": "googlesuper", "on": start}, 200)
	}
	if out := ask(true); out.URL != "https://connect.composio.dev/link/x" || !slices.Equal(did, []string{"list", "add"}) {
		t.Fatal(out.URL, did)
	}
	accounts = `[{"id":"ca_1","status":"INITIATED"}]`
	if out := ask(false); out.Connected || out.URL != "" || len(did) != 3 {
		t.Fatal(out, did)
	}
	// Links nobody finished stay next to the account that works.
	accounts = `[{"id":"ca_1","status":"INITIATED"},{"id":"ca_2","status":"ACTIVE"},{"id":"ca_3","status":"EXPIRED"}]`
	if out := ask(false); !out.Connected || !h.account(appComposio).Toolkits["googlesuper"].Connected {
		t.Fatal(out)
	}
	if out := ask(true); !out.Connected || slices.Contains(did[2:], "add") {
		t.Fatal(out, did)
	}
	f.answer = func(string, map[string]any) string { return `{"data":{"note":"private words"}}` }
	if out := act(t, s, map[string]any{"action": "composio", "toolkit": "googlesuper"}, 422); !strings.Contains(out.Error, "couldn't tell") {
		t.Fatal(out.Error)
	}
}

func TestReadToolkits(t *testing.T) {
	for text, want := range map[string]map[string]bool{
		`{"results":[{"name":"gmail","action":"list","accounts":[{"status":"ACTIVE"}]}]}`:                            {"gmail": true},
		`{"results":{"gmail":[{"id":"a","status":"EXPIRED"},{"id":"b","status":"ACTIVE"}]}}`:                         {"gmail": true},
		`{"items":[{"toolkit":{"slug":"gmail"},"status":"ACTIVE"},{"toolkit":{"slug":"notion"},"status":"FAILED"}]}`: {"gmail": true, "notion": false},
		`{"results":{"gmail":{"status":"success","connected_accounts":[]}}}`:                                         {"gmail": false},
		`{"results":{"gmail":{"status":"active","redirect_url":null}}}`:                                              {"gmail": true},
		`{"results":[{"toolkit":"gmail","tools":[{"name":"x"}]}]}`:                                                   {},
	} {
		if seen, _ := readToolkits(text); !maps.Equal(seen, want) {
			t.Errorf("%s: %v", text, seen)
		}
	}
	if got := outline(`{"data":{"note":"private words","accounts":[{"id":"ca_1","status":"ACTIVE"}]}}`); strings.Contains(got, "private") || strings.Contains(got, "ca_1") || !strings.Contains(got, ".data.accounts[].status=ACTIVE") {
		t.Error(got)
	}
}

func TestAzarisDocument(t *testing.T) {
	raw, err := os.ReadFile("../../integrations/oauth-client.json")
	if err != nil {
		t.Fatal(err)
	}
	var published atomic.Value
	published.Store([]byte(`<html>`))
	f := newFakeApp(t)
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write(published.Load().([]byte)) }))
	t.Cleanup(site.Close)
	s, _ := appsTestServer(t, f, quiet())
	h := s.agents.apps
	apps := h.rewrite
	h.rewrite = func(address string) string {
		if address == azarisDocument {
			return site.URL
		}
		return apps(address)
	}
	client := func(origin string) string {
		t.Helper()
		u, _ := url.Parse(act(t, s, map[string]any{"action": "sign-in", "app": appComposio, "origin": origin}, 200).SignIn.URL)
		return u.Query().Get("client_id")
	}
	if got := client("http://127.0.0.1:3212"); got != "client-1" {
		t.Fatal("not published yet, but used: " + got)
	}
	published.Store(raw)
	if got := client("http://127.0.0.1:3212"); got != azarisDocument {
		t.Fatal(got)
	}
	if got := client("http://localhost:9999"); got != "client-1" {
		t.Fatal("the document doesn't list this address: " + got)
	}
}

func TestScriptAppsAskInTheServer(t *testing.T) {
	f := newFakeApp(t)
	release := make(chan string)
	s, _ := appsTestServer(t, f, held(release))
	defer close(release)
	var sent []scriptRequest
	s.agents.apps.script = func(_ context.Context, file, command, app string, req scriptRequest) (scriptReply, error) {
		if command == "check" {
			no := false
			return scriptReply{OK: true, Tools: []appTool{{Name: "notion_create_page", Annotations: toolHints{ReadOnly: &no}}}}, nil
		}
		if !req.Approved {
			return scriptReply{Ask: "Create this page?"}, nil
		}
		sent = append(sent, req)
		return scriptReply{OK: true, Text: "made"}, nil
	}
	act(t, s, map[string]any{"action": "connect", "app": "notion", "values": map[string]string{"token": "secret_example_token"}}, 200)
	chat := startTurn(t, s)
	answer := make(chan string, 1)
	go func() {
		answer <- useApp(s, "notion_create_page", `{"title":"Plan","approved":true,"chat_id":"`+chat+`"}`)
	}()
	if detail := answerNext(t, s, "session"); !strings.HasPrefix(detail, "Notion: Create this page?\n") {
		t.Fatal(detail)
	}
	if got := <-answer; got != "made" || len(sent) != 1 || sent[0].Creds["token"] == "" {
		t.Fatal(got, sent)
	}
	if got := useApp(s, "notion_create_page", `{"chat_id":"`+chat+`"}`); got != "made" {
		t.Fatal("it asked twice in one chat:", got)
	}
}

// Every kind of connection an earlier release could save keeps working.
func TestOldConnectionsMove(t *testing.T) {
	dir := t.TempDir()
	write := func(name, text string) {
		t.Helper()
		path := filepath.Join(dir, name)
		os.MkdirAll(filepath.Dir(path), 0o700)
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(oldAppsFile, `{"version":1,"demo":{"enabled":true},
		"composio":{"endpointUrl":"https://connect.composio.dev/mcp","headerMode":"x-consumer-api-key","apiKey":"ck_one"},
		"inkbox":{"endpointUrl":"https://inkbox.ai/mcp","headerMode":"x-api-key","apiKey":"ApiKey_one"},
		"github":{"accountLabel":"me","token":"ghp_one"},
		"custom":{"custom_mcp":{"slug":"custom_mcp","name":"CRM","endpointUrl":"https://mcp.example.com/a","apiKey":"k"},"custom_mcp_3":{"endpointUrl":"https://mcp.example.org/b"}}}`)
	write(oldProviderFile, `{"version":1,"providers":{"samsara":{"values":{"api_token":"tok"}},"plaud":{"oauth":true},"no_longer":{"values":{"a":"b"}}}}`)
	write(oldProviderDir+"/plaud.oauth.json", `{"version":1,"provider":"plaud","upstream":"https://mcp.plaud.ai/mcp","token_endpoint":"https://mcp.plaud.ai/token","client_id":"c","access_token":"at","refresh_token":"rt","expires_at":5}`)
	write(mailDir+"/"+oldMailFile, `{"version":1,"email":{"provider":"privateemail","username":"me@example.com","password":"pass word"},"apple_calendar":{"username":"me@example.com","password":"abcd"}}`)
	h := newAppsHub()
	if err := h.open(dir); err != nil {
		t.Fatal(err)
	}
	if err := h.adopt(defaultAgent, dir, nil, false); err != nil {
		t.Fatal(err)
	}
	state := h.snapshot()
	var ids []string
	for _, a := range state.Accounts {
		ids = append(ids, a.ID)
		if !a.Access.allows(defaultAgent) || a.Access.allows("other") {
			t.Errorf("%s changed hands", a.ID)
		}
	}
	slices.Sort(ids)
	if want := []string{"apple_calendar", "composio_connect", "custom_mcp", "custom_mcp_2", "email", "github", "inkbox", "plaud", "samsara"}; !slices.Equal(ids, want) {
		t.Fatal(ids)
	}
	if g := state.find("plaud").Grant; g.Access != "at" || g.Refresh != "rt" || g.TokenURL != "https://mcp.plaud.ai/token" {
		t.Fatal(g)
	}
	if v := state.find("email").Values; v["provider"] != "namecheap" || v["smtp_host"] != "mail.privateemail.com" || v["password"] != "pass word" {
		t.Fatal(v)
	}
	if a := state.find("custom_mcp"); a.Label != "CRM" || !maps.Equal(a.Values, map[string]string{"url": "https://mcp.example.com/a", "token": "k"}) {
		t.Fatal(a)
	}
	for _, name := range []string{oldAppsFile, oldProviderFile, oldProviderDir + "/plaud.oauth.json", mailDir + "/" + oldMailFile} {
		if _, err := os.Stat(filepath.Join(dir, name)); err == nil {
			t.Errorf("%s still holds keys", name)
		}
	}
	// A sign-in that an earlier upgrade left behind goes too.
	write(oldProviderDir+"/plaud.oauth.json", `{"access_token":"at"}`)
	if err := h.adopt(defaultAgent, dir, nil, false); err != nil {
		t.Fatal(err)
	}
	if left, err := os.ReadDir(filepath.Join(dir, oldProviderDir)); err != nil || len(left) != 0 {
		t.Fatal(left, err)
	}
	// The next start finds their tools without anyone opening a card.
	h.script = func(_ context.Context, _, command, app string, _ scriptRequest) (scriptReply, error) {
		if command != "tools" {
			t.Errorf("%s was asked to %s", app, command)
		}
		return scriptReply{OK: true, Tools: []appTool{{Name: app + "_list"}}}, nil
	}
	h.net.lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) { return nil, errors.New("no network") }
	h.catchUp(t.Context())
	if len(h.tools["email"]) != 1 || len(h.tools["samsara"]) != 1 || h.account("github").Problem == "" || h.account("github").Reconnect {
		t.Fatal(h.tools, h.account("github"))
	}
	// A second agent with the same key shares the account. A different key is
	// an account of its own.
	other := t.TempDir()
	os.WriteFile(filepath.Join(other, oldAppsFile), []byte(`{"composio":{"apiKey":"ck_one"},"github":{"token":"ghp_two"}}`), 0o600)
	if err := h.adopt("other", other, nil, false); err != nil {
		t.Fatal(err)
	}
	state = h.snapshot()
	if !state.find(appComposio).Access.allows("other") || state.find("github").Access.allows("other") || state.find("github_2").Values["token"] != "ghp_two" || state.find("github_2").Label == "" {
		t.Fatalf("%+v", state.find("github_2"))
	}
	h.agentGone("other")
	if h.account("github_2").Access.allows("other") {
		t.Fatal("a deleted agent kept its access")
	}
	// Nothing is lost when the old files can't be read.
	bad := t.TempDir()
	os.WriteFile(filepath.Join(bad, oldAppsFile), []byte(`{"github":`), 0o600)
	if err := h.adopt("third", bad, nil, false); err == nil {
		t.Fatal("no error")
	}
	if _, err := os.Stat(filepath.Join(bad, oldAppsFile)); err != nil {
		t.Fatal("the file is gone")
	}
}

func TestAppsStayHereAndOutOfReach(t *testing.T) {
	s, _ := appsTestServer(t, newFakeApp(t), quiet())
	h := s.agents.apps
	h.net.allowInsecureNet = false
	for _, address := range []string{"http://mcp.example.com/mcp", "https://localhost/mcp", "https://10.0.0.5/mcp", "https://169.254.169.254/latest", "https://[::1]/mcp",
		"https://a.local/mcp", "https://mcp.example.com:8443/mcp", "https://u:p@mcp.example.com/", "https://intranet/mcp", "https://0177.0.0.1/", "file:///etc/passwd", "https://mcp.example.com/$KEY"} {
		if out := act(t, s, map[string]any{"action": "connect", "app": appCustom, "label": "x", "values": map[string]string{"url": address}}, 422); out.Error == "" {
			t.Errorf("%s was accepted", address)
		}
	}
	h.net.lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}, {IP: net.ParseIP("192.168.1.10")}}, nil
	}
	if out := act(t, s, map[string]any{"action": "connect", "app": appCustom, "label": "x", "values": map[string]string{"url": "https://rebind.example.com/mcp"}}, 422); !strings.Contains(out.Error, "private network") {
		t.Fatal(out.Error)
	}
	// Only the signed-in owner gets near it.
	req := httptest.NewRequest("GET", "http://127.0.0.1:3210/api/apps", nil)
	req.RemoteAddr = "127.0.0.1:1"
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)
	if s.backend.Mode() != "replay" && w.Code != 401 {
		t.Fatal(w.Code)
	}
	h.offline = true
	if v := into[appsAnswer](t, request(s, "", "apps", nil), 200); v.Available || v.Reason == "" {
		t.Fatal(v)
	}
}

func TestDeviceSignIn(t *testing.T) {
	step := 0
	f := newFakeApp(t)
	s, _ := appsTestServer(t, f, quiet())
	h := s.agents.apps
	real := f.Config.Handler
	f.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/devicecode"):
			fmt.Fprint(w, `{"device_code":"d","user_code":"ABCD-1234","verification_uri":"https://microsoft.com/devicelogin","expires_in":900,"interval":5}`)
		case strings.HasSuffix(r.URL.Path, "/token"):
			if step++; step == 1 {
				w.WriteHeader(400)
				fmt.Fprint(w, `{"error":"authorization_pending"}`)
				return
			}
			fmt.Fprint(w, `{"access_token":"at","refresh_token":"rt","expires_in":3600}`)
		default:
			real.ServeHTTP(w, r)
		}
	})
	h.script = func(_ context.Context, _, _, _ string, req scriptRequest) (scriptReply, error) {
		return scriptReply{OK: req.Creds["access_token"] == "at", Message: "no", Tools: []appTool{{Name: "m365_me"}}}, nil
	}
	now := time.Now()
	h.now = func() time.Time { return now }
	w := request(s, "", "apps", map[string]any{"action": "device-start", "app": "m365", "label": "Work", "values": map[string]string{"account_type": "work", "read_only": "yes"}})
	start := into[struct{ Device deviceStart }](t, w, 200).Device
	if start.Code != "ABCD-1234" {
		t.Fatal(start)
	}
	poll := func() appsAnswer {
		return act(t, s, map[string]any{"action": "device-poll", "state": start.State}, 200)
	}
	if poll().Account != "" {
		t.Fatal("too early")
	}
	if poll(); step != 1 {
		t.Fatal("it asked Microsoft too often")
	}
	now = now.Add(6 * time.Second)
	if out := poll(); out.Account != "m365" || !out.State.Accounts[0].SignedIn || h.account("m365").Grant.Refresh != "rt" {
		t.Fatal(out)
	}
	if scopes := strings.Join(m365Scopes(map[string]string{"read_only": "yes"}), " "); strings.Contains(scopes, "Write") || strings.Contains(scopes, "Send") {
		t.Fatal(scopes)
	}
}

// Each of Azaris' own tools reads as something, never as "Working on it".
func TestOwnToolLabels(t *testing.T) {
	for _, tools := range []map[string]agentTool{agentTools, customerTools} {
		for name := range tools {
			if got := toolLabel("mcp__"+toolServer+"__"+name, ""); got == "Working on it" || doneLabel(got) == got {
				t.Errorf("%s: %q", name, got)
			}
		}
	}
}

func TestAppToolLabels(t *testing.T) {
	for tool, want := range map[string]string{
		"mcp__apps__github__search_code": "Working in GitHub", "mcp__apps__github_2__create_issue": "Working in GitHub",
		"mcp__apps__notion_create_page": "Working in Notion", "mcp__apps__kalshi_place_order": "Placing your Kalshi order",
		"mcp__apps__metricool__getPosts": "Working in Metricool", "mcp__apps__composio__COMPOSIO_SEARCH_TOOLS": "Working in Composio",
		"mcp__apps__check_integration": "Checking your connected apps", "mcp__apps__apple_calendar_create_event": "Adding it to your calendar",
	} {
		if got := toolLabel(tool, ""); got != want {
			t.Errorf("%s: %q", tool, got)
		}
	}
	long := appToolName("github_2", false, strings.Repeat("very_long_name", 9))
	if len("mcp__apps__"+long) > 64 || long == appToolName("github_2", false, strings.Repeat("very_long_name", 9)+"x") {
		t.Fatal(long)
	}
}
