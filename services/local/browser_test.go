package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeBrowser is the program on the agents' computer: a test says what it does.
type fakeBrowser struct {
	t     *testing.T
	heard chan map[string]any
	out   *io.PipeWriter
	once  sync.Once
}

func (f *fakeBrowser) say(line string) {
	f.t.Helper()
	if _, err := io.WriteString(f.out, line+"\n"); err != nil {
		f.t.Errorf("say: %v", err)
	}
}

func (f *fakeBrowser) next(key string) map[string]any {
	f.t.Helper()
	select {
	case m := <-f.heard:
		if m[key] == nil {
			f.t.Fatalf("heard %v, not %s", m, key)
		}
		return m
	case <-time.After(5 * time.Second):
		f.t.Fatalf("heard no %s", key)
	}
	return nil
}

func (f *fakeBrowser) quit() { f.once.Do(func() { f.out.Close() }) }

// withBrowsers gives every agent of s a computer that starts fake browsers.
func withBrowsers(t *testing.T, s *server) <-chan *fakeBrowser {
	t.Helper()
	started := make(chan *fakeBrowser, 8)
	m := s.backend.(*managedRuntime)
	m.computer, m.user = &agentComputer{checked: time.Now().Add(time.Hour)}, &agentUser{1}
	s.agents.browsers.start = func(*managedRuntime) (io.WriteCloser, io.ReadCloser, func(), error) {
		inR, inW := io.Pipe()
		outR, outW := io.Pipe()
		f := &fakeBrowser{t: t, heard: make(chan map[string]any, 32), out: outW}
		go func() {
			lines := bufio.NewScanner(inR)
			for lines.Scan() {
				var m map[string]any
				json.Unmarshal(lines.Bytes(), &m)
				f.heard <- m
			}
			f.quit()
		}()
		started <- f
		return inW, outR, f.quit, nil
	}
	t.Cleanup(func() {
		hub := s.agents.browsers
		hub.mu.Lock()
		for _, b := range hub.open {
			b.endLocked()
		}
		hub.mu.Unlock()
		m.computer, m.user = nil, nil
	})
	return started
}

func browse(s *server, ctx context.Context, tool, args string) <-chan string {
	done := make(chan string, 1)
	go func() {
		result, ok := browserTools{s}.use(ctx, tool, json.RawMessage(args))
		if !ok {
			done <- "no such tool"
			return
		}
		done <- result.(mcpResult).text()
	}()
	return done
}

func TestAnAgentUsesItsBrowser(t *testing.T) {
	s := liveServer(t, tempDir(t))
	started := withBrowsers(t, s)
	done := browse(s, t.Context(), "browser_open", `{"url":"https://example.com"}`)
	f := <-started
	f.say(`{"ready":true}`)
	call := f.next("call")
	if call["tool"] != "browser_open" || call["args"].(map[string]any)["url"] != "https://example.com" {
		t.Fatal(call)
	}
	// Only pictures and words come through, whatever a page got it to say.
	f.say(`{"call":"` + call["call"].(string) + `","content":[{"type":"text","text":"Example"},{"type":"resource","text":"x"},{"type":"image","mimeType":"image/svg+xml","data":"PHN2Zz4="}]}`)
	if got := said(t, done); got != "Example" {
		t.Fatal(got)
	}

	// The next call finds it open, and what went wrong is said as it is.
	done = browse(s, t.Context(), "browser_click", `{"ref":"@e1"}`)
	call = f.next("call")
	f.say(`{"call":"` + call["call"].(string) + `","error":"There is no @e1."}`)
	if got := said(t, done); got != "Not done: There is no @e1." {
		t.Fatal(got)
	}

	// A stopped reply stops the page's work too.
	ctx, stop := context.WithCancel(t.Context())
	done = browse(s, ctx, "browser_snapshot", ``)
	call = f.next("call")
	stop()
	if got := said(t, done); !strings.Contains(got, "stopped") {
		t.Fatal(got)
	}
	if m := f.next("cancel"); m["cancel"] != call["call"] {
		t.Fatal(m)
	}

	// It crashes: the call ends, and the next one starts another.
	done = browse(s, t.Context(), "browser_snapshot", ``)
	f.next("call")
	f.quit()
	if got := said(t, done); got != "Not done: "+string(errBrowserGone) {
		t.Fatal(got)
	}
	done = browse(s, t.Context(), "browser_tabs", ``)
	f = <-started
	f.say(`{"failed":"There is no browser on this computer."}`)
	if got := said(t, done); !strings.Contains(got, "couldn't start") {
		t.Fatal(got)
	}
	if got := said(t, browse(s, t.Context(), "browser_evaluate", ``)); got != "no such tool" {
		t.Fatal(got)
	}
}

// It is signed in to the owner's accounts.
func TestTheBrowserIsForTheOwnerInPrivate(t *testing.T) {
	release := make(chan string)
	s := chatServer(t, tempDir(t), held(release))
	defer close(release)
	for _, access := range []string{accessGuest, accessShared} {
		speakAs(t, s, access, nil)
		if got := said(t, browse(s, t.Context(), "browser_tabs", ``)); !strings.Contains(got, "in private") {
			t.Fatal(access, got)
		}
	}
}

func TestOnlySoManyBrowsersRun(t *testing.T) {
	s := liveServer(t, tempDir(t))
	started, hub := withBrowsers(t, s), s.agents.browsers
	open := func(agent string) (*browserRun, *fakeBrowser) {
		t.Helper()
		got := make(chan *browserRun, 1)
		go func() {
			b, err := hub.get(t.Context(), agent, nil)
			if err != nil {
				t.Error(err)
			}
			got <- b
		}()
		select {
		case f := <-started:
			f.say(`{"ready":true}`)
			return <-got, f
		case <-got:
			t.Fatalf("no browser started for %s", agent)
			return nil, nil
		}
	}
	first, _ := open("a")
	open("b")
	open("c")
	if _, err := hub.get(t.Context(), "d", nil); !errors.Is(err, errBrowserFull) {
		t.Fatal(err)
	}
	// One that nobody uses makes room, and is itself again when it's wanted.
	hub.mu.Lock()
	first.used = time.Now().Add(-2 * browserSpare)
	hub.mu.Unlock()
	open("d")
	select {
	case <-first.gone:
	case <-time.After(5 * time.Second):
		t.Fatal("the spare one didn't end")
	}
	if err := hub.close(t.Context(), "b"); err != nil || hub.running("b") {
		t.Fatal("still open", err)
	}
	again, _ := open("b")
	hub.mu.Lock()
	again.used = time.Now().Add(-2 * browserIdle)
	hub.mu.Unlock()
	again.rest()
	eventually(t, "an idle one ends", func() bool { return !hub.running("b") })
}

func TestTheOwnerSeesTheBrowser(t *testing.T) {
	s := liveServer(t, tempDir(t))
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Host = "127.0.0.1:3210"
		owner(s).ServeHTTP(w, r)
	}))
	t.Cleanup(web.Close)
	started := withBrowsers(t, s)
	ask := func(ctx context.Context, method, path, body string) *http.Response {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, method, web.URL+path, strings.NewReader(body))
		req.Header.Set("Origin", "http://127.0.0.1:3210")
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	ctx, leave := context.WithCancel(t.Context())
	defer leave()
	streams := make(chan *http.Response, 1)
	go func() { streams <- ask(ctx, "GET", browserViewPath, "") }()
	f := <-started
	f.say(`{"ready":true}`)
	res := <-streams
	defer res.Body.Close()
	lines := bufio.NewScanner(res.Body)
	event := func() (m map[string]any) {
		t.Helper()
		for lines.Scan() {
			if data, ok := strings.CutPrefix(lines.Text(), "data: "); ok {
				json.Unmarshal([]byte(data), &m)
				return m
			}
		}
		t.Fatal("no event")
		return nil
	}
	view := event()["id"].(string)
	if m := f.next("open"); m["view"] != view {
		t.Fatal(m)
	}
	f.say(`{"view":"` + view + `","size":9,"out":{"type":"script","data":"x"}}`)
	f.say(`{"view":"` + view + `","size":70,"out":{"type":"frame","data":"AAAA","width":1280,"height":800,"cookies":"secret"}}`)
	if m := event(); m["type"] != "frame" || m["cookies"] != nil || m["data"] != "AAAA" {
		t.Fatal(m)
	}
	if got := f.next("got")["got"].(float64) + f.next("got")["got"].(float64); got != 79 {
		t.Fatal(got)
	}
	if res := ask(t.Context(), "POST", browserPath, `{"action":"input","view":"`+view+`","input":[{"type":"text","text":"hi"}]}`); res.StatusCode != 200 {
		t.Fatal(res.StatusCode)
	}
	if m := f.next("in"); m["in"].(map[string]any)["text"] != "hi" {
		t.Fatal(m)
	}
	if res := ask(t.Context(), "POST", browserPath, `{"action":"input","view":"other","input":[]}`); res.StatusCode != 404 {
		t.Fatal(res.StatusCode)
	}
	// Closing it says so to whoever is looking.
	if res := ask(t.Context(), "POST", browserPath, `{"action":"close"}`); res.StatusCode != 200 {
		t.Fatal(res.StatusCode)
	}
	if m := event(); m["type"] != "closed" {
		t.Fatal(m)
	}
}
