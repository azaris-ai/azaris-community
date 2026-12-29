package main

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type chatDetail struct {
	Chat     chatSummary     `json:"chat"`
	Messages []chatMessage   `json:"messages"`
	Queue    []queuedMessage `json:"queue"`
	Draft    string          `json:"draft"`
	More     bool            `json:"more"`
}

func (d chatDetail) last() chatMessage {
	if len(d.Messages) == 0 {
		return chatMessage{}
	}
	return d.Messages[len(d.Messages)-1]
}

// request calls the handler the way the page does.
func request(s *server, agent, path string, body any) *httptest.ResponseRecorder {
	method, data := "GET", ""
	if body != nil {
		raw, _ := json.Marshal(body)
		method, data = "POST", string(raw)
	}
	host := ""
	for h := range s.hosts {
		host = h
	}
	if host == "" {
		panic("use the first agent's server")
	}
	req := httptest.NewRequest(method, "http://"+host+"/api/"+path, strings.NewReader(data))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Origin", "http://"+host)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Azaris-Agent", agent)
	w := httptest.NewRecorder()
	owner(s).ServeHTTP(w, req)
	return w
}

func into[T any](t *testing.T, w *httptest.ResponseRecorder, status int) (out T) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status %d, want %d: %s", w.Code, status, w.Body)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func openChat(t *testing.T, s *server, agent, chat string) chatDetail {
	t.Helper()
	return into[chatDetail](t, request(s, agent, "chats?id="+chat, nil), 200)
}

// send posts one message and returns its ID.
func send(t *testing.T, s *server, agent, chat, text string, extra ...map[string]any) string {
	t.Helper()
	body := map[string]any{"sessionId": chat, "turnId": newUUID(), "message": text}
	for _, more := range extra {
		for k, v := range more {
			body[k] = v
		}
	}
	into[map[string]any](t, request(s, agent, "chat", body), 200)
	return body["turnId"].(string)
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("timed out: " + what)
		}
	}
}

// settled waits until a chat has nothing left to do.
func settled(t *testing.T, s *server, agent, chat string) (d chatDetail) {
	t.Helper()
	eventually(t, "the reply ends", func() bool {
		d = openChat(t, s, agent, chat)
		return !d.Chat.Running && len(d.Queue) == 0
	})
	return d
}

// say sends a message and returns the finished reply.
func say(t *testing.T, s *server, chat, text string) chatMessage {
	t.Helper()
	send(t, s, "", chat, text)
	return settled(t, s, "", chat).last()
}

type streamed struct {
	Type    string      `json:"type"`
	Text    string      `json:"text"`
	Step    chatStep    `json:"step"`
	File    chatFile    `json:"file"`
	Message chatMessage `json:"message"`
	Error   *chatError  `json:"error"`
	Next    bool        `json:"next"`
	ID      string      `json:"id"`
	Agent   string      `json:"agent"`
}

// follow opens an event stream on a real connection.
func (h *harness) follow(path string) (next func() (streamed, bool), done func()) {
	h.t.Helper()
	resp, err := http.Get(h.ts.URL + "/api/" + path)
	if err != nil {
		h.t.Fatal(err)
	}
	if resp.StatusCode != 200 {
		h.t.Fatalf("%s: status %d", path, resp.StatusCode)
	}
	scan := bufio.NewScanner(resp.Body)
	scan.Buffer(nil, 4<<20)
	return func() (e streamed, ok bool) {
		for scan.Scan() {
			if data, found := strings.CutPrefix(scan.Text(), "data: "); found {
				if err := json.Unmarshal([]byte(data), &e); err != nil {
					h.t.Error(err)
				}
				return e, true
			}
		}
		return e, false
	}, func() { resp.Body.Close() }
}

// scripted is a backend whose replies a test writes.
type scripted func(ctx context.Context, session, prompt string, s *activityStream, emit func(string) error) event

func (scripted) Mode() string                   { return "live" }
func (scripted) Connected(context.Context) bool { return true }
func (b scripted) Reply(ctx context.Context, session, prompt string, emit func(string) error) event {
	s, _ := ctx.Value(activityKey{}).(*activityStream)
	return b(ctx, session, prompt, s, emit)
}
