package hostipc

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeVerifier struct {
	peer Peer
	err  error
}

func (f fakeVerifier) Verify(*net.UnixConn) (Peer, error) { return f.peer, f.err }

// serve starts a Server on a fresh socket and returns its path.
func serve(t *testing.T, v Verifier, verbs map[string]Verb) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "hipc")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, "d.sock")
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	s := &Server{Verifier: v, Verbs: verbs, Build: "test-build", Logf: t.Logf}
	go func() {
		defer close(done)
		_ = s.Serve(ctx, ln)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	return path
}

func dial(t *testing.T, path string) *Client {
	t.Helper()
	c, err := Dial(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

func ctx5(t *testing.T) context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func codeOf(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

var testVerbs = map[string]Verb{
	"status": {MinRole: RoleStatus, Handle: func(_ context.Context, p Peer, _ json.RawMessage) (any, error) {
		return map[string]any{"mode": "serviced", "uid": p.UID}, nil
	}},
	"chat": {MinRole: RoleConsole, Handle: func(_ context.Context, _ Peer, args json.RawMessage) (any, error) {
		var a struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal(args, &a); err != nil || a.Text == "" {
			return nil, Errorf(CodeInvalid, "text is required")
		}
		return map[string]string{"echo": a.Text}, nil
	}},
	"boom": {MinRole: RoleStatus, Handle: func(context.Context, Peer, json.RawMessage) (any, error) {
		panic("kaboom")
	}},
	"leak": {MinRole: RoleStatus, Handle: func(context.Context, Peer, json.RawMessage) (any, error) {
		return nil, errors.New("secret internal detail")
	}},
}

func TestHelloReportsRoleAndProtocol(t *testing.T) {
	path := serve(t, fakeVerifier{peer: Peer{PID: 1, UID: 501, Role: RoleStatus}}, testVerbs)
	var h HelloResult
	if err := dial(t, path).Call(ctx5(t), "hello", nil, &h); err != nil {
		t.Fatal(err)
	}
	if h != (HelloResult{Protocol: ProtocolVersion, Build: "test-build", Role: "status"}) {
		t.Fatalf("hello = %+v", h)
	}
}

func TestRoleGatesVerbs(t *testing.T) {
	status := dial(t, serve(t, fakeVerifier{peer: Peer{UID: 502, Role: RoleStatus}}, testVerbs))
	if err := status.Call(ctx5(t), "status", nil, nil); err != nil {
		t.Fatalf("status as status role: %v", err)
	}
	if err := status.Call(ctx5(t), "chat", map[string]string{"text": "hi"}, nil); codeOf(err) != CodeForbidden {
		t.Fatalf("chat as status role: %v, want forbidden", err)
	}

	console := dial(t, serve(t, fakeVerifier{peer: Peer{UID: 501, Role: RoleConsole}}, testVerbs))
	var out map[string]string
	if err := console.Call(ctx5(t), "chat", map[string]string{"text": "hi"}, &out); err != nil || out["echo"] != "hi" {
		t.Fatalf("chat as console: %v %v", out, err)
	}
	if err := console.Call(ctx5(t), "chat", map[string]string{}, nil); codeOf(err) != CodeInvalid {
		t.Fatalf("bad args: %v, want invalid", err)
	}
}

func TestUnknownVerbPanicAndUntypedErrors(t *testing.T) {
	c := dial(t, serve(t, fakeVerifier{peer: Peer{Role: RoleConsole}}, testVerbs))
	if err := c.Call(ctx5(t), "run_shell", nil, nil); codeOf(err) != CodeUnknownVerb {
		t.Fatalf("unknown verb: %v", err)
	}
	if err := c.Call(ctx5(t), "boom", nil, nil); codeOf(err) != CodeInternal {
		t.Fatalf("panic: %v", err)
	}
	err := c.Call(ctx5(t), "leak", nil, nil)
	if codeOf(err) != CodeInternal || strings.Contains(err.Error(), "secret") {
		t.Fatalf("untyped error leaked: %v", err)
	}
	// The connection survives all of that.
	if err := c.Call(ctx5(t), "status", nil, nil); err != nil {
		t.Fatal(err)
	}
}

func TestRefusedPeerGetsForbiddenAndNoVerbRuns(t *testing.T) {
	ran := false
	verbs := map[string]Verb{"status": {MinRole: RoleStatus, Handle: func(context.Context, Peer, json.RawMessage) (any, error) {
		ran = true
		return nil, nil
	}}}
	c := dial(t, serve(t, fakeVerifier{err: errors.New("bad signature")}, verbs))
	err := c.Call(ctx5(t), "status", nil, nil)
	if codeOf(err) != CodeForbidden {
		t.Fatalf("refused peer: %v, want forbidden", err)
	}
	if ran {
		t.Fatal("a verb ran for a refused peer")
	}
	// RoleNone from a verifier that "succeeds" is a refusal too.
	c2 := dial(t, serve(t, fakeVerifier{peer: Peer{Role: RoleNone}}, verbs))
	if err := c2.Call(ctx5(t), "hello", nil, nil); codeOf(err) != CodeForbidden {
		t.Fatalf("RoleNone: %v", err)
	}
}

func rawConn(t *testing.T, path string) net.Conn {
	t.Helper()
	conn, err := net.Dial("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	return conn
}

func readLine(t *testing.T, conn net.Conn) map[string]any {
	t.Helper()
	buf := make([]byte, 0, 4096)
	one := make([]byte, 1)
	for {
		n, err := conn.Read(one)
		if err != nil {
			t.Fatalf("read: %v (got %q)", err, buf)
		}
		if n == 1 && one[0] == '\n' {
			break
		}
		buf = append(buf, one[:n]...)
	}
	var m map[string]any
	if err := json.Unmarshal(buf, &m); err != nil {
		t.Fatalf("bad frame %q: %v", buf, err)
	}
	return m
}

func TestMalformedFrames(t *testing.T) {
	path := serve(t, fakeVerifier{peer: Peer{Role: RoleConsole}}, testVerbs)

	// Unknown top-level field with an id: answered invalid, connection kept.
	conn := rawConn(t, path)
	_, _ = conn.Write([]byte(`{"id":"7","verb":"status","exec":"rm -rf /"}` + "\n"))
	if m := readLine(t, conn); m["id"] != "7" || m["ok"] != false {
		t.Fatalf("unknown field: %v", m)
	}
	_, _ = conn.Write([]byte(`{"id":"8","verb":"status"}` + "\n"))
	if m := readLine(t, conn); m["id"] != "8" || m["ok"] != true {
		t.Fatalf("after invalid frame: %v", m)
	}

	// No id: answered once, then the connection closes.
	conn2 := rawConn(t, path)
	_, _ = conn2.Write([]byte("not json\n"))
	if m := readLine(t, conn2); m["ok"] != false {
		t.Fatalf("garbage: %v", m)
	}
	if _, err := conn2.Read(make([]byte, 1)); err == nil {
		t.Fatal("connection stayed open after an id-less frame")
	}

	// A frame over MaxFrame closes the connection without an answer.
	conn3 := rawConn(t, path)
	big := `{"id":"9","verb":"status","args":{"x":"` + strings.Repeat("a", MaxFrame) + `"}}` + "\n"
	go func() { _, _ = conn3.Write([]byte(big)) }()
	if _, err := conn3.Read(make([]byte, 1)); err == nil {
		t.Fatal("oversized frame was answered")
	}
}

func TestBusyWhenTooManyInflight(t *testing.T) {
	release := make(chan struct{})
	var started sync.WaitGroup
	started.Add(MaxInflight)
	verbs := map[string]Verb{"slow": {MinRole: RoleStatus, Handle: func(context.Context, Peer, json.RawMessage) (any, error) {
		started.Done()
		<-release
		return "done", nil
	}}}
	c := dial(t, serve(t, fakeVerifier{peer: Peer{Role: RoleStatus}}, verbs))
	errs := make(chan error, MaxInflight)
	for range MaxInflight {
		go func() { errs <- c.Call(ctx5(t), "slow", nil, nil) }()
	}
	started.Wait()
	if err := c.Call(ctx5(t), "slow", nil, nil); codeOf(err) != CodeBusy {
		t.Fatalf("17th call: %v, want busy", err)
	}
	close(release)
	for range MaxInflight {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
}

func TestClientFailsPendingCallsWhenTheDaemonGoesAway(t *testing.T) {
	// A "daemon" that reads one request and hangs up without answering.
	dir, err := os.MkdirTemp("", "hipc")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "d.sock")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		_, _ = conn.Read(make([]byte, 256))
		conn.Close()
	}()
	c := dial(t, path)
	if err := c.Call(ctx5(t), "status", nil, nil); codeOf(err) != CodeUnavailable {
		t.Fatalf("pending call after hang-up: %v, want unavailable", err)
	}
	if err := c.Call(ctx5(t), "status", nil, nil); codeOf(err) != CodeUnavailable {
		t.Fatalf("call after hang-up: %v, want unavailable", err)
	}
}

func TestShutdownAnswersOrClosesInflightCalls(t *testing.T) {
	verbs := map[string]Verb{"hang": {MinRole: RoleStatus, Handle: func(ctx context.Context, _ Peer, _ json.RawMessage) (any, error) {
		<-ctx.Done()
		return nil, Errorf(CodeUnavailable, "The Azaris daemon is stopping.")
	}}}
	dir, err := os.MkdirTemp("", "hipc")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "d.sock")
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = (&Server{Verifier: fakeVerifier{peer: Peer{Role: RoleStatus}}, Verbs: verbs}).Serve(ctx, ln)
	}()
	c := dial(t, path)
	errc := make(chan error, 1)
	go func() { errc <- c.Call(ctx5(t), "hang", nil, nil) }()
	time.Sleep(50 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Serve didn't return after cancel with a call in flight")
	}
	if err := <-errc; codeOf(err) != CodeUnavailable {
		t.Fatalf("in-flight call at shutdown: %v, want unavailable", err)
	}
}

func TestStreamingVerbSendsEventsBeforeTheResult(t *testing.T) {
	verbs := map[string]Verb{
		"count": {MinRole: RoleConsole, Stream: func(ctx context.Context, _ Peer, args json.RawMessage, emit func(any) error) (any, error) {
			var a struct{ N int }
			_ = json.Unmarshal(args, &a)
			for i := 1; i <= a.N; i++ {
				if err := emit(map[string]int{"i": i}); err != nil {
					return nil, err
				}
			}
			return map[string]int{"total": a.N}, nil
		}},
	}
	c := dial(t, serve(t, fakeVerifier{peer: Peer{Role: RoleConsole}}, verbs))
	var got []int
	var out struct{ Total int }
	err := c.CallStream(ctx5(t), "count", map[string]int{"N": 3}, func(ev json.RawMessage) error {
		var e struct{ I int }
		_ = json.Unmarshal(ev, &e)
		got = append(got, e.I)
		return nil
	}, &out)
	if err != nil || out.Total != 3 || len(got) != 3 || got[0] != 1 || got[2] != 3 {
		t.Fatalf("events %v result %+v err %v", got, out, err)
	}
	// Plain Call on a streaming verb drops the events and returns the result.
	if err := c.Call(ctx5(t), "count", map[string]int{"N": 2}, &out); err != nil || out.Total != 2 {
		t.Fatalf("call: %+v %v", out, err)
	}
	// Streaming verbs are role-gated like any other.
	low := dial(t, serve(t, fakeVerifier{peer: Peer{Role: RoleStatus}}, verbs))
	if err := low.CallStream(ctx5(t), "count", map[string]int{"N": 1}, func(json.RawMessage) error {
		t.Error("event delivered to a status-role caller")
		return nil
	}, nil); codeOf(err) != CodeForbidden {
		t.Fatalf("status role: %v", err)
	}
}

func TestStreamingCallerAbandonsOnEventError(t *testing.T) {
	stopped := make(chan struct{})
	verbs := map[string]Verb{"forever": {MinRole: RoleStatus, Stream: func(ctx context.Context, _ Peer, _ json.RawMessage, emit func(any) error) (any, error) {
		defer close(stopped)
		for {
			if err := emit("tick"); err != nil {
				return nil, err
			}
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(5 * time.Millisecond):
			}
		}
	}}}
	c := dial(t, serve(t, fakeVerifier{peer: Peer{Role: RoleStatus}}, verbs))
	n := 0
	err := c.CallStream(ctx5(t), "forever", nil, func(json.RawMessage) error {
		n++
		if n == 3 {
			return errors.New("enough")
		}
		return nil
	}, nil)
	if err == nil || err.Error() != "enough" {
		t.Fatalf("err = %v", err)
	}
	// Closing the connection stops the handler.
	c.Close()
	select {
	case <-stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("handler kept streaming to a closed connection")
	}
}

func TestAVerbsContextLastsAsLongAsItsCallersConnection(t *testing.T) {
	ended := make(chan struct{})
	verbs := map[string]Verb{"hold": {MinRole: RoleStatus, Handle: func(ctx context.Context, _ Peer, _ json.RawMessage) (any, error) {
		context.AfterFunc(ctx, func() { close(ended) })
		return nil, nil
	}}}
	c := dial(t, serve(t, fakeVerifier{peer: Peer{Role: RoleStatus}}, verbs))
	if err := c.Call(ctx5(t), "hold", nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := c.Call(ctx5(t), "hello", nil, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ended:
		t.Fatal("the verb's context ended while its caller was still connected")
	default:
	}
	c.Close()
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the verb's context outlived its caller's connection")
	}
}
