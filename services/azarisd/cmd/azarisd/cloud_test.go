package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostinstall"
	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/hashicorp/yamux"
)

// fakeCloud is Azaris Cloud's end of the tunnel. It spells out headers, lines
// and codes instead of using this module's own constants, so a change to the
// format fails here.
type fakeCloud struct {
	hostID string
	key    *ecdsa.PublicKey

	mu      sync.Mutex
	revoked bool
	ws      *websocket.Conn
	session *yamux.Session
	version string
	nonces  map[string]bool
	refused []string
}

func (c *fakeCloud) check(h http.Header) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	id, ts, nonce := h.Get("X-Azaris-Device"), h.Get("X-Azaris-Ts"), h.Get("X-Azaris-Nonce")
	if c.revoked || id != c.hostID {
		return fmt.Errorf("unknown host %q", id)
	}
	if secs, err := strconv.ParseInt(ts, 10, 64); err != nil || time.Since(time.Unix(secs, 0)).Abs() > time.Minute {
		return fmt.Errorf("timestamp %q", ts)
	}
	if b, err := base64.RawURLEncoding.DecodeString(nonce); err != nil || len(b) != 16 || c.nonces[nonce] {
		return fmt.Errorf("nonce %q", nonce)
	}
	c.nonces[nonce] = true
	sig, err := base64.StdEncoding.DecodeString(h.Get("X-Azaris-Sig"))
	digest := sha256.Sum256([]byte("azaris-host-v1\n" + id + "\n" + ts + "\n" + nonce))
	if err != nil || !ecdsa.VerifyASN1(c.key, digest[:], sig) {
		return fmt.Errorf("signature %v", err)
	}
	c.version = h.Get("X-Azaris-App-Version")
	return nil
}

func (c *fakeCloud) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if err := c.check(r.Header); err != nil || r.URL.Path != "/v1/host-tunnel" {
		c.mu.Lock()
		c.refused = append(c.refused, fmt.Sprint(r.URL.Path, " ", err))
		c.mu.Unlock()
		http.Error(w, "no", http.StatusUnauthorized)
		return
	}
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	ws.SetReadLimit(2 << 20)
	cfg := yamux.DefaultConfig()
	cfg.LogOutput = io.Discard
	session, err := yamux.Client(websocket.NetConn(context.Background(), ws, websocket.MessageBinary), cfg)
	if err != nil {
		return
	}
	c.mu.Lock()
	c.ws, c.session = ws, session
	c.mu.Unlock()
	<-session.CloseChan()
}

// open sends header on a new stream and returns the Mac's answer line and the
// stream after it.
func (c *fakeCloud) open(t *testing.T, header string) (string, net.Conn, *bufio.Reader) {
	t.Helper()
	c.mu.Lock()
	session := c.session
	c.mu.Unlock()
	st, err := session.OpenStream()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	_ = st.SetDeadline(time.Now().Add(10 * time.Second))
	if _, err := io.WriteString(st, header+"\n"); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(st)
	line, err := br.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(line), st, br
}

// ask opens a control or exec stream, sends one request and returns the answer.
func (c *fakeCloud) ask(t *testing.T, agent, target, req string) string {
	t.Helper()
	ok, st, br := c.open(t, `{"agent_id":"`+agent+`","target":"`+target+`"}`)
	if ok != `{"ok":true}` {
		t.Fatalf("%s: %s", target, ok)
	}
	if _, err := io.WriteString(st, req+"\n"); err != nil {
		t.Fatal(err)
	}
	line, err := br.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(line)
}

// TestCloudReachesAnAgentThroughTheTunnel runs the whole path in one process:
// the daemon's tunnel (websocket, yamux, signed handshake), a stream for one
// agent, then that agent's socket.
func TestCloudReachesAnAgentThroughTheTunnel(t *testing.T) {
	rt, _ := newTestRuntime(t)
	rt.anyTunnel = true
	fakeAgent(t, rt, 1, "key-0b6f")
	if err := rt.saveState(hostState{Agents: map[string]placedAgent{agentA: {Slot: 1, Rev: "r", Name: "Ava"}}}); err != nil {
		t.Fatal(err)
	}

	// The app registers this Mac's key with Azaris Cloud during setup.
	res, err := call(t, rt, "host.identity", nil)
	if err != nil {
		t.Fatal(err)
	}
	der, err := base64.StdEncoding.DecodeString(res.(map[string]any)["public_key"].(string))
	if err != nil {
		t.Fatal(err)
	}
	pub, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		t.Fatal(err)
	}
	cloud := &fakeCloud{hostID: uuid.NewString(), key: pub.(*ecdsa.PublicKey), nonces: map[string]bool{}}
	srv := httptest.NewServer(cloud)
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { rt.runTunnel(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/v1/host-tunnel"
	if _, err := call(t, rt, "host.pair", map[string]string{"host_id": cloud.hostID, "tunnel_url": url}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		cloud.mu.Lock()
		defer cloud.mu.Unlock()
		return rt.tunnel.snapshot().State == "connected" && cloud.session != nil
	})
	if cloud.version != build {
		t.Errorf("version %q", cloud.version)
	}
	if s := rt.status(t.Context()); s.Mode != "connected" || s.Tunnel.HostID != cloud.hostID {
		t.Errorf("status %+v", s.Tunnel)
	}

	ok, st, br := cloud.open(t, `{"agent_id":"`+agentA+`","target":"port","port":8642}`)
	if ok != `{"ok":true}` {
		t.Fatalf("agent's port: %s", ok)
	}
	_, _ = io.WriteString(st, "GET /health HTTP/1.1\r\nHost: a\r\nAuthorization: Bearer key-0b6f\r\n\r\n")
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("health through the tunnel: %v %v", resp, err)
	}
	for _, header := range []string{
		`{"agent_id":"` + agentB + `","target":"port","port":8642}`, // not on this Mac
		`{"agent_id":"` + agentA + `","target":"port","port":22}`,   // not published
	} {
		if got, _, _ := cloud.open(t, header); got != `{"ok":false,"error":"that agent isn't on this Mac"}` {
			t.Errorf("%s: %s", header, got)
		}
	}
	if got, _, _ := cloud.open(t, `{"agent_id":"`+uuid.Nil.String()+`","target":"mac-shell"}`); !strings.HasPrefix(got, `{"ok":false,`) {
		t.Errorf("a shell with no key from the app: %s", got)
	}

	var ran struct {
		ExitCode int    `json:"exit_code"`
		Out      string `json:"stdout"`
	}
	got := cloud.ask(t, agentA, "exec", `{"command":["sh","-c","echo hi"],"timeout":5}`)
	if err := json.Unmarshal([]byte(got), &ran); err != nil || ran.ExitCode != 0 || !strings.Contains(ran.Out, "nerdctl exec -i -u 0 azaris-"+agentA+" sh -c echo hi") {
		t.Errorf("exec: %s %v", got, err)
	}
	for _, c := range [][3]string{
		{agentA, `{"op":"state"}`, `{"ok":true,"state":"started"}`},
		{agentA, `{"op":"stop"}`, `{"ok":true,"state":"stopped"}`},
		{agentB, `{"op":"state"}`, `{"ok":true,"state":"missing"}`},
		{agentA, `{"op":"dance"}`, `{"ok":false,"error":"unknown op \"dance\""}`},
		{agentA, `{"op":"install","bundle":{"env":{"HERMES_AGENT_ID":"` + agentB + `"}}}`, `{"ok":false,"error":"the bundle is for another agent"}`},
	} {
		if got := cloud.ask(t, c[0], "control", c[1]); got != c[2] {
			t.Errorf("%s: %s, want %s", c[1], got, c[2])
		}
	}
	if got := cloud.ask(t, uuid.Nil.String(), "control", `{"op":"health"}`); !strings.HasPrefix(got, `{"ok":true,"health":{"mac_disk_free":`) {
		t.Errorf("health: %s", got)
	}

	// Disconnecting the Mac from the account closes the tunnel with 4401. The
	// daemon then stops redialing until it is set up again.
	cloud.mu.Lock()
	cloud.revoked = true
	ws, session := cloud.ws, cloud.session
	cloud.mu.Unlock()
	session.Close()
	ws.Close(4401, "revoked")
	waitFor(t, func() bool { return rt.tunnel.snapshot().State == "revoked" })
}

// What the daemon keeps on disk and tells the app. Both outlive an update.
func TestStateFormatsAreUnchanged(t *testing.T) {
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	for want, v := range map[string]any{
		`{"agents":{"a":{"slot":1,"rev":"r","name":"n","updated_at":"2026-01-02T03:04:05Z"}}}`: hostState{Agents: map[string]placedAgent{"a": {Slot: 1, Rev: "r", Name: "n", UpdatedAt: at}}},
		`{"host_id":"h","tunnel_url":"u"}`: pairing{HostID: "h", TunnelURL: "u"},
		`{"build":"b","mode":"connected","tunnel":{"state":"connected","since":"2026-01-02T03:04:05Z","host_id":"h","tunnel_url":"u"},"setup":{"step":"done","at":"2026-01-02T03:04:05Z"},"vm":"running","vm_log":"l","prepare":{"state":"running","step":"vm","image":"i"},"agents":[{"id":"a","name":"n","slot":1,"rev":"r","health":"healthy"}]}`: statusResult{
			Build: "b", Mode: "connected", Tunnel: tunnelSnapshot{State: "connected", Since: at, HostID: "h", TunnelURL: "u"},
			Setup: hostinstall.Status{Step: "done", At: at}, VM: "running", VMLog: "l",
			Prepare: prepareState{State: "running", Step: "vm", Image: "i"},
			Agents:  []agentStatus{{ID: "a", Name: "n", Slot: 1, Rev: "r", Health: "healthy"}},
		},
	} {
		if got, _ := json.Marshal(v); string(got) != want {
			t.Errorf("got  %s\nwant %s", got, want)
		}
	}
	rt := &hostRuntime{layout: hostinstall.DefaultLayout()}
	const home = "/Library/Application Support/Azaris Host/vm"
	if rt.keyPath() != home+"/host.key" || rt.pairingPath() != home+"/host.json" {
		t.Errorf("key %s, pairing %s", rt.keyPath(), rt.pairingPath())
	}
	names := slices.Sorted(maps.Keys(verbs(rt)))
	if got := strings.Join(names, " "); got != "agent.logs agents.list chat.approve chat.send chat.stop daemon.restart host.identity host.pair host.prepare runtime.install runtime.remove shell.key status view.key" {
		t.Errorf("verbs %s", got)
	}
}
