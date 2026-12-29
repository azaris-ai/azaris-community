package hosttunnel

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/hashicorp/yamux"
)

// agentServer is a fake agent API on a Unix socket: /health, and /stream
// which sends three SSE events a little apart.
func agentServer(t *testing.T, name string) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "ht")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "a.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, name) })
	mux.HandleFunc("POST /echo", func(w http.ResponseWriter, r *http.Request) { _, _ = io.Copy(w, r.Body) })
	mux.HandleFunc("/stream", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for i := range 3 {
			fmt.Fprintf(w, "data: %d\n\n", i)
			w.(http.Flusher).Flush()
			time.Sleep(30 * time.Millisecond)
		}
	})
	srv := &http.Server{Handler: mux}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return sock
}

// fakeMac serves agents' API sockets (port 8642 only), and answers
// control/exec by echoing.
type fakeMac struct {
	agents map[string]string
	// muxes are agents' port mux sockets (MuxPort).
	muxes map[string]string
}

func (m fakeMac) Socket(id string, port int) (string, int, error) {
	if s, ok := m.agents[id]; ok && port == 8642 {
		return s, 0, nil
	}
	if s, ok := m.muxes[id]; ok && ProfilePort(port) {
		return s, port, nil
	}
	return "", 0, ErrAgentNotHere
}

func (m fakeMac) Control(_ context.Context, id string, req ControlRequest) ControlResponse {
	if _, ok := m.agents[id]; !ok {
		return ControlResponse{Error: ErrAgentNotHere.Error()}
	}
	return ControlResponse{OK: true, State: "started", Rev: req.Op + ":" + string(req.Bundle)}
}

func (m fakeMac) Exec(_ context.Context, id string, req ExecRequest) (ExecResponse, error) {
	return ExecResponse{StdOut: id + ":" + strings.Join(req.Command, " ") + ":" + strings.Repeat("y", 2<<20)}, nil
}

// tunnelPair is Azaris Cloud's session and the Mac's, joined by a pipe, with the
// Mac serving the given agents.
func tunnelPair(t *testing.T, agents map[string]string) *yamux.Session {
	t.Helper()
	return tunnelPairFor(t, fakeMac{agents: agents})
}

func tunnelPairFor(t *testing.T, m fakeMac) *yamux.Session {
	t.Helper()
	a, b := net.Pipe()
	cloud, err := yamux.Client(a, Config())
	if err != nil {
		t.Fatal(err)
	}
	mac, err := yamux.Server(b, Config())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() { cancel(); cloud.Close(); mac.Close() })
	go Serve(ctx, mac, m)
	return cloud
}

func client(conn net.Conn) *http.Client {
	used := false
	return &http.Client{Transport: &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) {
		if used {
			return nil, errors.New("one conn only")
		}
		used = true
		return conn, nil
	}}}
}

func TestStreamsReachTheNamedAgent(t *testing.T) {
	ava, ben := agentServer(t, "ava"), agentServer(t, "ben")
	s := tunnelPair(t, map[string]string{"a1": ava, "b2": ben})
	for id, want := range map[string]string{"a1": "ava", "b2": "ben"} {
		conn, err := open(t.Context(), s, Header{AgentID: id, Target: TargetPort, Port: 8642})
		if err != nil {
			t.Fatal(err)
		}
		resp, err := client(conn).Get("http://agent/health")
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if string(body) != want {
			t.Errorf("%s answered %q", id, body)
		}
	}
}

func TestServerSentEventsStreamThrough(t *testing.T) {
	s := tunnelPair(t, map[string]string{"a1": agentServer(t, "ava")})
	conn, err := open(t.Context(), s, Header{AgentID: "a1", Target: TargetPort, Port: 8642})
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client(conn).Get("http://agent/stream")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	var got []string
	for sc.Scan() {
		if strings.HasPrefix(sc.Text(), "data:") {
			got = append(got, sc.Text())
		}
	}
	if strings.Join(got, ",") != "data: 0,data: 1,data: 2" {
		t.Fatalf("events %v", got)
	}
}

func TestRequestBodyBytesSentWithTheHeaderArentLost(t *testing.T) {
	s := tunnelPair(t, map[string]string{"a1": agentServer(t, "ava")})
	conn, err := open(t.Context(), s, Header{AgentID: "a1", Target: TargetPort, Port: 8642})
	if err != nil {
		t.Fatal(err)
	}
	big := strings.Repeat("x", 300_000)
	resp, err := client(conn).Post("http://agent/echo", "text/plain", strings.NewReader(big))
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if len(body) != len(big) {
		t.Fatalf("echoed %d bytes, want %d", len(body), len(big))
	}
}

func TestTheMacRefusesAgentsItDoesntRun(t *testing.T) {
	s := tunnelPair(t, map[string]string{"a1": agentServer(t, "ava")})
	if _, err := open(t.Context(), s, Header{AgentID: "someone-else", Target: TargetPort, Port: 8642}); !errors.Is(err, ErrAgentNotHere) {
		t.Fatalf("got %v", err)
	}
	// A placed agent whose socket isn't up yet.
	s2 := tunnelPair(t, map[string]string{"a1": "/tmp/nonexistent-azaris.sock"})
	if _, err := open(t.Context(), s2, Header{AgentID: "a1", Target: TargetPort, Port: 8642}); err == nil || !strings.Contains(err.Error(), "isn't answering") {
		t.Fatalf("got %v", err)
	}
	// A port the Mac doesn't publish.
	if _, err := open(t.Context(), s, Header{AgentID: "a1", Target: TargetPort, Port: 22}); !errors.Is(err, ErrAgentNotHere) {
		t.Fatalf("got %v", err)
	}
}

func TestBadHeadersAreRefused(t *testing.T) {
	a, b := net.Pipe()
	cloud, _ := yamux.Client(a, Config())
	mac, _ := yamux.Server(b, Config())
	defer cloud.Close()
	defer mac.Close()
	go Serve(t.Context(), mac, fakeMac{})
	for _, hdr := range []string{"not json\n", `{"agent_id":"a1","target":"shell"}` + "\n"} {
		st, err := cloud.OpenStream()
		if err != nil {
			t.Fatal(err)
		}
		_, _ = st.Write([]byte(hdr))
		line, _ := bufio.NewReader(st).ReadString('\n')
		if !strings.Contains(line, `"ok":false`) {
			t.Errorf("%q answered %q", hdr, line)
		}
		st.Close()
	}
}

func TestControlAndExecAnswerOnTheirOwnStreams(t *testing.T) {
	s := tunnelPair(t, map[string]string{"a1": agentServer(t, "ava")})
	conn, err := open(t.Context(), s, Header{AgentID: "a1", Target: TargetControl})
	if err != nil {
		t.Fatal(err)
	}
	var cr ControlResponse
	if err := call(conn, ControlRequest{Op: "install", Bundle: []byte(`{"x":1}`)}, &cr); err != nil || !cr.OK || cr.Rev != `install:{"x":1}` {
		t.Errorf("control: %+v %v", cr, err)
	}
	if conn, err = open(t.Context(), s, Header{AgentID: "a1", Target: TargetExec}); err != nil {
		t.Fatal(err)
	}
	var er ExecResponse
	if err := call(conn, ExecRequest{Command: []string{"sh", "-c", "true"}}, &er); err != nil || !strings.HasPrefix(er.StdOut, "a1:sh -c true:") || len(er.StdOut) < 2<<20 {
		t.Errorf("exec: %d bytes %v", len(er.StdOut), err)
	}
	if conn, err = open(t.Context(), s, Header{AgentID: "a1", Target: TargetExec}); err != nil {
		t.Fatal(err)
	}
	if err := call(conn, ExecRequest{}, &er); err != nil || er.ExitCode != 126 {
		t.Errorf("empty command: %+v %v", er.ExitCode, err)
	}
}

// viewingMac is a fakeMac that also serves a live view at addr.
type viewingMac struct {
	fakeMac
	addr, key string
}

func (m viewingMac) BrowserView() (string, string, string) { return "tcp", m.addr, m.key }

func TestTheLiveViewIsItsOwnTarget(t *testing.T) {
	view := httptestServer(t, "live view")
	dialMac := func(h Handler) (net.Conn, error) {
		a, b := net.Pipe()
		cloud, _ := yamux.Client(a, Config())
		mac, _ := yamux.Server(b, Config())
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(func() { cancel(); cloud.Close(); mac.Close() })
		go Serve(ctx, mac, h)
		return open(t.Context(), cloud, Header{AgentID: "00000000-0000-0000-0000-000000000000", Target: TargetBrowserView})
	}
	conn, err := dialMac(viewingMac{addr: view})
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client(conn).Get("http://view/")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(body) != "live view" {
		t.Fatalf("live view answered %q", body)
	}
	// The app's key goes on the request, in place of any it came with.
	keyed := appServer(t, BrowserViewKeyHeader, testShellKey)
	for _, forged := range []string{"", "forged"} {
		conn, err := dialMac(viewingMac{addr: keyed, key: testShellKey})
		if err != nil {
			t.Fatal(err)
		}
		req, _ := http.NewRequest(http.MethodGet, "http://view/", nil)
		if forged != "" {
			req.Header.Set(BrowserViewKeyHeader, forged)
		}
		resp, err := client(conn).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("forged %q: live view answered %d", forged, resp.StatusCode)
		}
	}
	// A daemon with no live view, or one whose app isn't running, refuses it.
	if _, err := dialMac(fakeMac{}); err == nil {
		t.Error("a Mac with no live view opened one")
	}
	if _, err := dialMac(viewingMac{addr: "127.0.0.1:1"}); err == nil || !strings.Contains(err.Error(), "Azaris isn't running") {
		t.Errorf("nothing listening: %v", err)
	}
}

// shellMac is a fakeMac whose app serves the Terminal tab's shell at
// addr and has registered key.
type shellMac struct {
	fakeMac
	addr, key string
}

func (m shellMac) MacShell() (string, string, string) { return "tcp", m.addr, m.key }

var testShellKey = strings.Repeat("k", 43)

// appServer is a fake of the app's server: it answers only requests that
// carry exactly one such header, equal to key.
func appServer(t *testing.T, header, key string) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Values(header); len(got) != 1 || got[0] != key {
			http.Error(w, "no", http.StatusForbidden)
			return
		}
		fmt.Fprint(w, "mac shell")
	})}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return ln.Addr().String()
}

func TestTheMacShellIsItsOwnTarget(t *testing.T) {
	sh := appServer(t, MacShellKeyHeader, testShellKey)
	dialMac := func(h Handler) (net.Conn, error) {
		a, b := net.Pipe()
		cloud, _ := yamux.Client(a, Config())
		mac, _ := yamux.Server(b, Config())
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(func() { cancel(); cloud.Close(); mac.Close() })
		go Serve(ctx, mac, h)
		return open(t.Context(), cloud, Header{AgentID: "00000000-0000-0000-0000-000000000000", Target: TargetMacShell})
	}
	get := func(conn net.Conn, forged string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, "http://shell/", nil)
		if forged != "" {
			req.Header.Set(MacShellKeyHeader, forged)
		}
		resp, err := client(conn).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		return resp.StatusCode, string(body)
	}
	// The Mac adds the app's key, in place of any the request brought.
	for _, forged := range []string{"", "forged", testShellKey + "x"} {
		conn, err := dialMac(shellMac{addr: sh, key: testShellKey})
		if err != nil {
			t.Fatal(err)
		}
		if code, body := get(conn, forged); code != 200 || body != "mac shell" {
			t.Fatalf("forged %q: shell answered %d %q", forged, code, body)
		}
	}
	// Without the key (what an agent dialing the port itself has), the app refuses.
	bare, err := net.Dial("tcp", sh)
	if err != nil {
		t.Fatal(err)
	}
	if code, _ := get(bare, ""); code != http.StatusForbidden {
		t.Fatalf("a request without the key got %d", code)
	}
	// A head the Mac can't vouch for goes no further.
	conn, err := dialMac(shellMac{addr: sh, key: testShellKey})
	if err != nil {
		t.Fatal(err)
	}
	_, _ = conn.Write([]byte("GET / HTTP/1.1\r\nHost: shell\r\nX-Pad: " + strings.Repeat("a", maxHead) + "\r\n\r\n"))
	if line, _ := bufio.NewReader(conn).ReadString('\n'); !strings.HasPrefix(line, "HTTP/1.1 400") {
		t.Fatalf("an oversized head answered %q", line)
	}
	if _, err := dialMac(viewingMac{addr: sh}); err == nil {
		t.Error("a daemon without the shell target opened one")
	}
	if _, err := dialMac(shellMac{addr: sh}); err == nil || !strings.Contains(err.Error(), "Azaris isn't running") {
		t.Errorf("no key registered: %v", err)
	}
	if _, err := dialMac(shellMac{addr: "127.0.0.1:1", key: testShellKey}); err == nil || !strings.Contains(err.Error(), "Azaris isn't running") {
		t.Errorf("nothing listening: %v", err)
	}
}

func TestMacShellHeadCarriesOnlyTheAppsKey(t *testing.T) {
	head := func(raw string) (string, string, error) {
		br := bufio.NewReaderSize(strings.NewReader(raw), maxLine)
		out, err := keyedHead(br, MacShellKeyHeader, testShellKey)
		rest, _ := io.ReadAll(br)
		return string(out), string(rest), err
	}
	got, rest, err := head("GET / HTTP/1.1\r\nHost: 127.0.0.1:39224\r\nX-Azaris-Mac-Shell: 1\r\n\r\nframes")
	if err != nil || got != "GET / HTTP/1.1\r\nHost: 127.0.0.1:39224\r\nX-Azaris-Mac-Shell: 1\r\nX-Azaris-Mac-Shell-Key: "+testShellKey+"\r\n\r\n" || rest != "frames" {
		t.Fatalf("got %q rest %q err %v", got, rest, err)
	}
	// Forged keys, however spelled, are dropped.
	got, _, err = head("GET / HTTP/1.1\r\nx-azaris-mac-shell-key: forged\r\nHost: a\r\nX-AZARIS-MAC-SHELL-KEY:" + testShellKey + "\r\n\r\n")
	if err != nil || strings.Contains(strings.ToLower(got), "forged") || strings.Count(strings.ToLower(got), "x-azaris-mac-shell-key") != 1 {
		t.Fatalf("forged key: %q %v", got, err)
	}
	// A line longer than the reader's buffer is fine within maxHead.
	if _, _, err := head("GET / HTTP/1.1\r\nX-Long: " + strings.Repeat("v", 3*maxLine) + "\r\n\r\n"); err != nil {
		t.Errorf("long header: %v", err)
	}
	for name, raw := range map[string]string{
		"oversized":     "GET / HTTP/1.1\r\nX-Pad: " + strings.Repeat("a", maxHead) + "\r\n\r\n",
		"endless":       "GET / HTTP/1.1\r\n" + strings.Repeat("X-A: b\r\n", maxHead/8),
		"bare LF":       "GET / HTTP/1.1\nHost: a\n\n",
		"bare CR":       "GET / HTTP/1.1\r\nHost: a\rX-Azaris-Mac-Shell-Key: forged\r\n\r\n",
		"space in name": "GET / HTTP/1.1\r\nX-Azaris-Mac-Shell-Key : forged\r\n\r\n",
		"folded":        "GET / HTTP/1.1\r\nHost: a\r\n X-Azaris-Mac-Shell-Key: forged\r\n\r\n",
		"no colon":      "GET / HTTP/1.1\r\nHost\r\n\r\n",
		"not HTTP/1.1":  "GET / HTTP/1.0\r\n\r\n",
		"no request":    "\r\nHost: a\r\n\r\n",
		"truncated":     "GET / HTTP/1.1\r\nHost: a\r\n",
	} {
		if out, _, err := head(raw); err == nil {
			t.Errorf("%s: accepted as %q", name, out)
		}
	}
	// No key registered: nothing to vouch with.
	if _, err := keyedHead(bufio.NewReader(strings.NewReader("GET / HTTP/1.1\r\n\r\n")), MacShellKeyHeader, ""); err == nil {
		t.Error("a head was passed on without a key")
	}
}

func TestMacShellKeysCantBreakTheHeader(t *testing.T) {
	if !ValidMacShellKey(testShellKey) || !ValidMacShellKey(strings.Repeat("A", 43)) {
		t.Error("a base64url key refused")
	}
	for _, k := range []string{"", "short", strings.Repeat("a", 129), strings.Repeat("a", 40) + "\r\nX-Evil: 1", strings.Repeat("a", 40) + " b", strings.Repeat("a", 40) + "+/="} {
		if ValidMacShellKey(k) {
			t.Errorf("%q accepted", k)
		}
	}
}

func httptestServer(t *testing.T, answer string) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, answer) })}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return ln.Addr().String()
}

// muxServer is a fake port mux on a Unix socket: it answers MuxOK for a
// port in ports and joins the stream to that port's socket, and closes on
// any other.
func muxServer(t *testing.T, ports map[int]string) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "hm")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "m.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				var req []byte
				b := make([]byte, 1)
				for len(req) < 64 {
					if _, err := c.Read(b); err != nil || b[0] == '\n' {
						break
					}
					req = append(req, b[0])
				}
				port, _ := strconv.Atoi(strings.TrimPrefix(string(req), "AZARIS-PORT "))
				target, ok := ports[port]
				if !ok {
					return
				}
				up, err := net.Dial("unix", target)
				if err != nil {
					return
				}
				defer up.Close()
				_, _ = io.WriteString(c, MuxOK+"\n")
				join(c, up)
			}()
		}
	}()
	return sock
}

// A hosted profile's port goes through its main agent's port mux: the
// stream reaches that profile, and a port the mux doesn't serve is refused.
func TestAProfilePortGoesThroughTheMux(t *testing.T) {
	main := agentServer(t, "main")
	mux := muxServer(t, map[int]string{8643: agentServer(t, "batgirl"), 8644: agentServer(t, "robin")})
	s := tunnelPairFor(t, fakeMac{agents: map[string]string{"m1": main}, muxes: map[string]string{"m1": mux}})
	for port, want := range map[int]string{8642: "main", 8643: "batgirl", 8644: "robin"} {
		conn, err := open(t.Context(), s, Header{AgentID: "m1", Target: TargetPort, Port: port})
		if err != nil {
			t.Fatalf("port %d: %v", port, err)
		}
		resp, err := client(conn).Get("http://agent/health")
		if err != nil {
			t.Fatalf("port %d: %v", port, err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if string(body) != want {
			t.Errorf("port %d answered %q, want %q", port, body, want)
		}
	}
	if _, err := open(t.Context(), s, Header{AgentID: "m1", Target: TargetPort, Port: 8650}); err == nil {
		t.Fatal("opened a port the mux doesn't serve")
	}
	if _, err := open(t.Context(), s, Header{AgentID: "m1", Target: TargetPort, Port: 22}); err == nil {
		t.Fatal("opened a port that's neither published nor a profile's")
	}
}
