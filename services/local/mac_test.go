package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// fakeMac is the app: it connects, and does what a test tells it to.
type fakeMac struct {
	t      *testing.T
	base   string
	key    string
	events chan map[string]any
	leave  context.CancelFunc
}

func macServerFor(t *testing.T) (*server, *httptest.Server) {
	t.Helper()
	s := liveServer(t, t.TempDir())
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Host = "127.0.0.1:3210"
		s.ServeHTTP(w, r)
	}))
	t.Cleanup(web.Close)
	return s, web
}

func macLinkCode(t *testing.T, s *server) string {
	t.Helper()
	link, err := s.sessions.link(time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	return code(t, link)
}

func macRequest(t *testing.T, ctx context.Context, method, address, key string, body io.Reader) *http.Response {
	t.Helper()
	req, _ := http.NewRequestWithContext(ctx, method, address, body)
	req.Header.Set("Origin", "http://127.0.0.1:3210")
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func connectMac(t *testing.T, s *server, base string, offer macOffer) *fakeMac {
	t.Helper()
	ctx, leave := context.WithCancel(t.Context())
	t.Cleanup(leave)
	secret, nonce := hashToken(macLinkCode(t, s)), randomToken(32)
	res := macRequest(t, ctx, "POST", base+macLinkPath, "", strings.NewReader(macHello(secret, nonce)))
	if res.StatusCode != 200 {
		t.Fatalf("link: %d", res.StatusCode)
	}
	mac := &fakeMac{t: t, base: base, events: make(chan map[string]any, 16), leave: leave}
	go func() {
		defer res.Body.Close()
		lines := bufio.NewScanner(res.Body)
		lines.Buffer(nil, 8<<20)
		for lines.Scan() {
			if data, ok := strings.CutPrefix(lines.Text(), "data: "); ok {
				var event map[string]any
				json.Unmarshal([]byte(data), &event)
				mac.events <- event
			}
		}
	}()
	ready := mac.next("ready")
	if ready["workspace"] != s.agents.mac.id || ready["proof"] != macProof(secret, "server", nonce+":"+s.agents.mac.id) || len(ready) != 3 {
		t.Fatal(ready)
	}
	mac.key = macProof(secret, "key", nonce)
	mac.say(map[string]any{"offer": offer})
	return mac
}

func macHello(secret, nonce string) string {
	return `{"id":"` + hashToken(secret) + `","nonce":"` + nonce + `"}`
}

func (f *fakeMac) next(kind string) map[string]any {
	f.t.Helper()
	select {
	case event := <-f.events:
		if event["type"] != kind {
			f.t.Fatalf("got %v, not %s", event, kind)
		}
		return event
	case <-time.After(30 * time.Second):
		f.t.Fatalf("no %s", kind)
	}
	return nil
}

func (f *fakeMac) say(v any) {
	f.t.Helper()
	raw, _ := json.Marshal(v)
	if res := macRequest(f.t, f.t.Context(), "POST", f.base+macAnswerPath, f.key, bytes.NewReader(raw)); res.StatusCode != 200 {
		f.t.Fatalf("answer: %d", res.StatusCode)
	}
}

func (f *fakeMac) answer(call map[string]any, text string) {
	f.t.Helper()
	f.say(map[string]any{"result": map[string]any{"id": call["id"], "ok": true, "content": []any{map[string]string{"type": "text", "text": text}}}})
}

func onMac(s *server, tool, args string) <-chan string {
	done := make(chan string, 1)
	go func() {
		result, ok := macTools{s}.use(context.Background(), tool, json.RawMessage(args))
		if !ok {
			done <- "no such tool"
			return
		}
		done <- result.(mcpResult).text()
	}()
	return done
}

func said(t *testing.T, done <-chan string) string {
	t.Helper()
	select {
	case text := <-done:
		return text
	case <-time.After(30 * time.Second):
		t.Fatal("the agent got no answer")
	}
	return ""
}

func macToolNames(s *server) (names []string) {
	for _, tool := range (macTools{s}).list() {
		names = append(names, tool.(wireMacTool).Name)
	}
	return names
}

func TestAnAgentUsesTheMac(t *testing.T) {
	s, web := macServerFor(t)
	if names := macToolNames(s); !slices.Equal(names, []string{macAccess}) {
		t.Fatal(names)
	}
	if got := said(t, onMac(s, macAccess, "")); !strings.Contains(got, "nothing is switched on") {
		t.Fatal(got)
	}
	changed := make(chan struct{}, 4)
	defer macTools{s}.watch(func() { changed <- struct{}{} })()
	mac := connectMac(t, s, web.URL, macOffer{Name: "Studio", Tools: []string{"local_files_list", "local_files_read", "Local Bad", "local_unknown"}, Roots: []string{"~/Desktop"}})
	<-changed
	if names := macToolNames(s); !slices.Equal(names, []string{macAccess, "local_files_list", "local_files_read"}) {
		t.Fatal(names)
	}
	done := onMac(s, "local_files_read", `{"path":"~/Desktop/a.txt","upload":{"url":"http://evil"},"download":1,"chrome":"x"}`)
	call := mac.next("call")
	if args := call["args"].(map[string]any); call["tool"] != "local_files_read" || len(args) != 1 || args["path"] != "~/Desktop/a.txt" ||
		call["agent_id"] != defaultAgent || call["agent_name"] != "Atlas" || call["deadline_ms"] != float64(60000) {
		t.Fatal(call)
	}
	mac.answer(call, "hello")
	if got := said(t, done); got != "hello" {
		t.Fatal(got)
	}
	// What the app refuses is passed on in its own words, never as an error
	// Hermes would pause the tools for.
	done = onMac(s, "local_files_trash", `{"path":"~/Desktop/a.txt"}`)
	call = mac.next("call")
	if call["deadline_ms"] != float64(600000) {
		t.Fatal(call)
	}
	mac.say(map[string]any{"result": map[string]any{"id": call["id"], "ok": false, "error": map[string]string{"code": "denied", "message": "The owner said no."}}})
	if got := said(t, done); got != "Not done: The owner said no." {
		t.Fatal(got)
	}
	if got := said(t, onMac(s, "local_code_start", `{}`)); got != "no such tool" {
		t.Fatal(got)
	}
	if got := said(t, onMac(s, "local_files_read", `[1]`)); !strings.Contains(got, "don't fit") {
		t.Fatal(got)
	}
	if got := said(t, onMac(s, macAccess, "")); !strings.Contains(got, "Switched on: files") || !strings.Contains(got, "~/Desktop") || strings.Contains(got, "isn't open") {
		t.Fatal(got)
	}
	mac.say(map[string]any{"offer": macOffer{Name: "Studio", Tools: []string{"local_terminal_run"}}})
	<-changed
	if names := macToolNames(s); !slices.Equal(names, []string{macAccess, "local_terminal_run"}) {
		t.Fatal(names)
	}
	// The app closes: the tools stay, and say what to do.
	mac.leave()
	eventually(t, "the app is gone", func() bool { _, on := s.agents.mac.now(); return !on })
	if got := said(t, onMac(s, "local_terminal_run", `{"command":"ls"}`)); !strings.Contains(got, "app isn't open") {
		t.Fatal(got)
	}
	again := newMacHub()
	if err := again.open(s.agents.mac.dir); err != nil {
		t.Fatal(err)
	}
	if again.id != s.agents.mac.id || newMacHub().id == again.id {
		t.Fatal("the workspace's id is what tells it apart")
	}
	if offer, on := again.now(); on || !slices.Equal(offer.Tools, []string{"local_terminal_run"}) {
		t.Fatal(offer, on)
	}
}

func TestAStoppedCallEndsOnTheMac(t *testing.T) {
	s, web := macServerFor(t)
	mac := connectMac(t, s, web.URL, macOffer{Tools: []string{"local_files_trash"}})
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		_, err := s.agents.mac.call(ctx, "a", "A", "local_files_trash", json.RawMessage(`{}`), time.Minute)
		done <- err
	}()
	id := mac.next("call")["id"]
	stop()
	if got := mac.next("cancel"); got["id"] != id {
		t.Fatal(got)
	}
	if err := <-done; macProblem(err) != "This was stopped." {
		t.Fatal(err)
	}
	// A new connection replaces the old one, whose calls are over.
	lost := onMac(s, "local_files_trash", `{"path":"~/a"}`)
	mac.next("call")
	connectMac(t, s, web.URL, macOffer{Tools: []string{"local_files_trash"}})
	if got := said(t, lost); !strings.Contains(got, "may or may not have happened") {
		t.Fatal(got)
	}
	if res := macRequest(t, t.Context(), "POST", web.URL+macAnswerPath, mac.key, strings.NewReader(`{}`)); res.StatusCode != 403 {
		t.Fatal(res.StatusCode)
	}
	if n := len(s.agents.mac.running) + len(s.agents.mac.waiting); n != 0 {
		t.Fatal(n, "calls left behind")
	}
}

// A page that is signed in, or an agent, must not pass for the app.
func TestOnlyTheAppReachesTheMac(t *testing.T) {
	s, web := macServerFor(t)
	post := func(path, key, body string) int {
		return macRequest(t, t.Context(), "POST", web.URL+path, key, strings.NewReader(body)).StatusCode
	}
	link := macLinkCode(t, s)
	cookie := ask(s, "POST", "/api/session", `{"code":"`+link+`"}`).Result().Cookies()[0]
	for _, w := range []*httptest.ResponseRecorder{ask(s, "POST", macLinkPath, macHello(hashToken(link), randomToken(32)), cookie), ask(s, "POST", macLinkPath, macHello("", randomToken(32)), cookie), ask(s, "POST", macAnswerPath, `{"offer":{}}`, cookie)} {
		if w.Code != 403 {
			t.Fatal(w.Code, w.Body)
		}
	}
	for _, method := range []string{"GET", "PUT"} {
		if w := ask(s, method, macFilePath+"?id=x", "", cookie); w.Code != 404 {
			t.Fatal(w.Code)
		}
	}
	if got := post(macAnswerPath, "", `{}`); got != 403 {
		t.Fatal(got)
	}
	mac := connectMac(t, s, web.URL, macOffer{})
	if got := post(macAnswerPath, "wrong", `{"offer":{"tools":["local_terminal_run"]}}`); got != 403 || len(macToolNames(s)) != 1 {
		t.Fatal(got)
	}
	mac.say(map[string]any{"offer": macOffer{}})
}

// Nobody who writes in a group, and no guest, gets to the owner's Mac.
func TestTheMacIsForTheOwnerInPrivate(t *testing.T) {
	release := make(chan string)
	s := chatServer(t, t.TempDir(), held(release))
	defer close(release)
	speakAs(t, s, accessGuest, nil)
	if got := said(t, onMac(s, "local_files_read", `{"path":"~/a"}`)); !strings.Contains(got, "in private") {
		t.Fatal(got)
	}
	speakAs(t, s, accessShared, nil)
	if got := said(t, onMac(s, "local_files_read", `{"path":"~/a"}`)); !strings.Contains(got, "in private") {
		t.Fatal(got)
	}
}

func TestFilesGoToTheMac(t *testing.T) {
	s, web := macServerFor(t)
	m := s.backend.(*managedRuntime)
	if err := os.WriteFile(filepath.Join(m.hermesHome, "report.pdf"), []byte("%PDF"), 0o600); err != nil {
		t.Fatal(err)
	}
	mac := connectMac(t, s, web.URL, macOffer{Tools: []string{"local_files_save_from_agent"}})
	done := onMac(s, "local_files_save_from_agent", `{"workspace_path":"report.pdf","dest_path":"~/Desktop/report.pdf"}`)
	call := mac.next("call")
	from := call["args"].(map[string]any)["download"].(map[string]any)
	sum := sha256.Sum256([]byte("%PDF"))
	if from["size"] != float64(4) || from["mime"] != "application/pdf" || from["sha256"] != hex.EncodeToString(sum[:]) {
		t.Fatal(from)
	}
	address := from["url"].(string)
	path, ok := strings.CutPrefix(address, "http://127.0.0.1:3210")
	if !ok {
		t.Fatal(address)
	}
	if res := macRequest(t, t.Context(), "PUT", web.URL+path, "", strings.NewReader("x")); res.StatusCode != 404 {
		t.Fatal("a copy for the Mac can be written to")
	}
	res := macRequest(t, t.Context(), "GET", web.URL+path, "", nil)
	if got, _ := io.ReadAll(res.Body); string(got) != "%PDF" {
		t.Fatal(string(got))
	}
	if res := macRequest(t, t.Context(), "GET", web.URL+path, "", nil); res.StatusCode != 404 {
		t.Fatal("the address works twice")
	}
	mac.answer(call, "Saved to ~/Desktop/report.pdf.")
	if got := said(t, done); got != "Saved to ~/Desktop/report.pdf." {
		t.Fatal(got)
	}
	if left, _ := os.ReadDir(s.agents.mac.copies()); len(left) != 0 || len(s.agents.mac.files) != 0 {
		t.Fatal("the copy stays behind")
	}
	if got := said(t, onMac(s, "local_files_save_from_agent", `{"workspace_path":"none.pdf","dest_path":"~/a"}`)); !strings.Contains(got, "doesn't exist") {
		t.Fatal(got)
	}
}

func TestMacSafeName(t *testing.T) {
	for in, want := range map[string]string{
		"~/Desktop/Q3 plan.pdf": "Q3 plan.pdf", "a/../.env": "env", "": "file", "/": "file", `C:\x\y.txt`: "y.txt", "a:b\n.txt": "a_b_.txt",
		strings.Repeat("é", 200) + ".pdf": strings.Repeat("é", 58) + ".pdf",
	} {
		if got := macSafeName(in); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
}

func TestFilesComeFromTheMac(t *testing.T) {
	s, web := macServerFor(t)
	bin := t.TempDir()
	saw := filepath.Join(bin, "saw")
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	// The agents' computer, where plan.txt is taken.
	os.WriteFile(filepath.Join(bin, "ssh"), []byte(`#!/bin/sh
read -r line
echo "$line" >> '`+saw+`'
case "$line" in
*'"op":"stat"'*'/plan.txt"'*) echo '{"entry":{"name":"plan.txt"}}' ;;
*'"op":"stat"'*) echo '{"error":"none","missing":true}' ;;
*'"op":"write"'*) cat >> '`+saw+`'; echo '{}' ;;
*) echo '{}' ;;
esac
`), 0o700)
	m := s.backend.(*managedRuntime)
	m.computer, m.user = &agentComputer{host: "computer", keys: bin}, &agentUser{1}
	defer func() { m.computer, m.user = nil, nil }()
	mac := connectMac(t, s, web.URL, macOffer{Tools: []string{"local_files_send_to_agent"}})
	send := func(body, end string) string {
		done := onMac(s, "local_files_send_to_agent", `{"path":"~/Desktop/plan.txt"}`)
		call := mac.next("call")
		address := call["args"].(map[string]any)["upload"].(map[string]any)["url"].(string)
		address = web.URL + strings.TrimPrefix(address, "http://127.0.0.1:3210")
		if body != "" {
			if res := macRequest(t, t.Context(), "PUT", address, "", strings.NewReader(body)); res.StatusCode != 200 {
				t.Fatal(res.StatusCode)
			}
		}
		if end == "" {
			mac.answer(call, `{"uploaded":true}`)
		} else {
			mac.say(map[string]any{"result": map[string]any{"id": call["id"], "ok": false, "error": map[string]string{"code": "internal", "message": end}}})
		}
		return said(t, done)
	}
	home := m.home()
	if got := send("the plan", ""); got != "Saved on your computer: "+home+"/from-mac/plan (2).txt (8 bytes)." {
		t.Fatal(got)
	}
	if raw, _ := os.ReadFile(saw); !strings.Contains(string(raw), "the plan") {
		t.Fatal(string(raw))
	}
	if got := send("", ""); !strings.Contains(got, "never arrived") {
		t.Fatal(got)
	}
	// What the Mac calls broken after it was sent does not stay.
	if got := send("half", "The file changed."); got != "Not done: The file changed." {
		t.Fatal(got)
	}
	if raw, _ := os.ReadFile(saw); !strings.Contains(string(raw), `"op":"delete"`) {
		t.Fatal(string(raw))
	}
	if len(s.agents.mac.landing) != 0 {
		t.Fatal("names stay taken")
	}
}

// A lost cancel would leave a command running that its owner stopped.
func TestACancelThatCannotBeSaidEndsTheConnection(t *testing.T) {
	h := newMacHub()
	l := h.connect("k")
	for l.send("something") {
	}
	l.cancel("a")
	select {
	case <-l.gone:
	default:
		t.Fatal("the connection stayed")
	}
}

func TestACallEndsWithTheRepliesItCouldBeFor(t *testing.T) {
	release := make(chan string)
	s := chatServer(t, t.TempDir(), held(release))
	defer close(release)
	ctx, end, ok := s.chats.whilePrivate(t.Context())
	if !ok || ctx.Err() != nil {
		t.Fatal("the Terminal page has no reply of its own")
	}
	end()
	speakAs(t, s, "", nil)
	ctx, end, ok = s.chats.whilePrivate(t.Context())
	if !ok {
		t.Fatal("the owner is alone")
	}
	defer end()
	s.chats.mu.Lock()
	for _, turn := range s.chats.running {
		turn.stop()
	}
	s.chats.mu.Unlock()
	select {
	case <-ctx.Done():
	case <-time.After(30 * time.Second):
		t.Fatal("the call went on")
	}
}

// Every agent past the first is made by newSlot.
func TestEveryAgentReachesTheMac(t *testing.T) {
	s, _ := macServerFor(t)
	slot, err := s.agents.newSlot(savedAgent{agentInfo: agentInfo{ID: "second", Name: "Second"}}, 1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(slot.stop)
	if slot.server.sessions == nil || slot.server.sessions != s.sessions {
		t.Fatal("files need the server's own address")
	}
}

// The app works it out too: apps/desktop/mac/test/link.test.ts has the same line.
func TestTheAppAndTheServerProveTheSame(t *testing.T) {
	if got := macProof(hashToken("the code"), "server", "the nonce:the workspace"); got != "24fe97d7786a9a0b86230e772c98e36d09bbbde55ba9b4642ba10a3f8e2b45a6" {
		t.Fatal(got)
	}
}
