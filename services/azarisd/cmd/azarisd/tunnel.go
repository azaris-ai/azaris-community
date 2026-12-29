package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostbundle"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostipc"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostruntime"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hosttunnel"
	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/hashicorp/yamux"
)

// The daemon's own identity with the platform: a P-256 key generated on this
// Mac (host.key, never leaves it), registered by the owner from the app's
// setup, and the host id + tunnel URL that setup hands back
// (host.json). With them it holds the tunnel through which our servers reach
// the agents here, whether or not anyone is logged in.

// releaseTunnelURLs are the only tunnels a release daemon dials: Azaris Cloud's
// and its beta's.
var releaseTunnelURLs = []string{
	"wss://devices.azaris.ai/v1/host-tunnel",
	"wss://azaris-devgw-beta.fly.dev/v1/host-tunnel",
}

type pairing struct {
	HostID    string `json:"host_id"`
	TunnelURL string `json:"tunnel_url"`
}

type tunnelState struct {
	mu        sync.Mutex
	State     string    `json:"state"` // unpaired | connecting | connected | offline | revoked
	Error     string    `json:"error,omitempty"`
	Since     time.Time `json:"since,omitzero"`
	HostID    string    `json:"host_id,omitempty"`
	TunnelURL string    `json:"tunnel_url,omitempty"`
}

type tunnelSnapshot struct {
	State     string    `json:"state"`
	Error     string    `json:"error,omitempty"`
	Since     time.Time `json:"since,omitzero"`
	HostID    string    `json:"host_id,omitempty"`
	TunnelURL string    `json:"tunnel_url,omitempty"`
}

func (t *tunnelState) set(state, errMsg string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.State != state {
		t.Since = time.Now().UTC()
	}
	t.State, t.Error = state, errMsg
}

func (t *tunnelState) snapshot() tunnelSnapshot {
	t.mu.Lock()
	defer t.mu.Unlock()
	s := tunnelSnapshot{State: t.State, Error: t.Error, Since: t.Since, HostID: t.HostID, TunnelURL: t.TunnelURL}
	if s.State == "" {
		s.State = "unpaired"
	}
	return s
}

func (r *hostRuntime) keyPath() string     { return filepath.Join(r.layout.VMHome(), "host.key") }
func (r *hostRuntime) pairingPath() string { return filepath.Join(r.layout.VMHome(), "host.json") }

// hostKey loads the daemon's key, creating it on first use.
func (r *hostRuntime) hostKey() (*ecdsa.PrivateKey, error) {
	r.keyMu.Lock()
	defer r.keyMu.Unlock()
	if b, err := os.ReadFile(r.keyPath()); err == nil {
		blk, _ := pem.Decode(b)
		if blk == nil {
			return nil, errors.New("host.key: not PEM")
		}
		k, err := x509.ParsePKCS8PrivateKey(blk.Bytes)
		if err != nil {
			return nil, err
		}
		ek, ok := k.(*ecdsa.PrivateKey)
		if !ok || ek.Curve != elliptic.P256() {
			return nil, errors.New("host.key: not a P-256 key")
		}
		return ek, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(r.layout.VMHome(), 0o700); err != nil {
		return nil, err
	}
	tmp := r.keyPath() + ".new"
	if err := os.WriteFile(tmp, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		return nil, err
	}
	return k, os.Rename(tmp, r.keyPath())
}

func publicKeyB64(k *ecdsa.PrivateKey) (string, error) {
	der, err := x509.MarshalPKIXPublicKey(&k.PublicKey)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(der), nil
}

func (r *hostRuntime) loadPairing() (pairing, bool) {
	b, err := os.ReadFile(r.pairingPath())
	if err != nil {
		return pairing{}, false
	}
	var p pairing
	if json.Unmarshal(b, &p) != nil || p.HostID == "" || p.TunnelURL == "" {
		return pairing{}, false
	}
	return p, true
}

func (r *hostRuntime) savePairing(p pairing) error {
	b, _ := json.MarshalIndent(p, "", "  ")
	if err := os.MkdirAll(filepath.Dir(r.pairingPath()), 0o700); err != nil {
		return err
	}
	tmp := r.pairingPath() + ".new"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, r.pairingPath())
}

func (r *hostRuntime) tunnelAllowed(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	if r.anyTunnel {
		return u.Scheme == "wss" || u.Scheme == "ws"
	}
	for _, ok := range releaseTunnelURLs {
		if raw == ok {
			return true
		}
	}
	return false
}

// pair records the host id and tunnel URL the wizard registered this Mac
// under, and (re)starts the tunnel with them. A Mac that already answers to
// another host id keeps it unless replace is set: the app sets it once
// the owner said yes in a dialog on this Mac, which the web page can't do.
func (r *hostRuntime) pair(p pairing, replace bool) error {
	if _, err := uuid.Parse(p.HostID); err != nil {
		return hostipc.Errorf(hostipc.CodeInvalid, "Bad host id.")
	}
	if !r.tunnelAllowed(p.TunnelURL) {
		return hostipc.Errorf(hostipc.CodeInvalid, "That isn't an Azaris tunnel address.")
	}
	if cur, ok := r.loadPairing(); ok && !replace && cur.HostID != p.HostID && r.tunnelAllowed(cur.TunnelURL) && r.tunnel.snapshot().State != "revoked" {
		return hostipc.Errorf(hostipc.CodeInvalid, "This Mac already runs agents for an Azaris account. Connect it again from the Azaris app on this Mac, and say yes when it asks.")
	}
	if err := r.savePairing(p); err != nil {
		return err
	}
	r.kickTunnel()
	return nil
}

// kickTunnel makes the tunnel loop drop its connection (if any) and redial
// with the current pairing.
func (r *hostRuntime) kickTunnel() {
	select {
	case r.tunnelKick <- struct{}{}:
	default:
	}
}

// runTunnel keeps the tunnel up while the Mac is paired. It never stops an
// agent: a lost tunnel only means our servers can't reach them for a while.
func (r *hostRuntime) runTunnel(ctx context.Context) {
	backoff := time.Second
	for ctx.Err() == nil {
		p, ok := r.loadPairing()
		// A pairing saved by another build (a dev daemon's local tunnel) is
		// held to this build's allowlist too, not only when it was made.
		if ok && !r.tunnelAllowed(p.TunnelURL) {
			ok = false
		}
		if !ok {
			r.tunnel.set("unpaired", "")
			if !r.waitKick(ctx, time.Hour) {
				return
			}
			continue
		}
		r.tunnel.mu.Lock()
		r.tunnel.HostID, r.tunnel.TunnelURL = p.HostID, p.TunnelURL
		r.tunnel.mu.Unlock()
		r.tunnel.set("connecting", "")
		started := time.Now()
		err := r.connectOnce(ctx, p)
		if ctx.Err() != nil {
			return
		}
		var revoked *revokedError
		if errors.As(err, &revoked) {
			r.tunnel.set("revoked", "This Mac was disconnected from your Azaris account.")
			log.Printf("azarisd: tunnel: %v; waiting to be set up again", err)
			if !r.waitKick(ctx, time.Hour) {
				return
			}
			continue
		}
		if time.Since(started) > time.Minute {
			backoff = time.Second
		}
		r.tunnel.set("offline", errString(err))
		log.Printf("azarisd: tunnel: %v; redialing in %s", err, backoff)
		if !r.waitKick(ctx, backoff) {
			return
		}
		backoff = min(backoff*2, time.Minute)
	}
}

// waitKick waits d or until kicked; false when ctx ended.
func (r *hostRuntime) waitKick(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-r.tunnelKick:
		return true
	case <-time.After(d):
		return true
	}
}

type revokedError struct{ msg string }

func (e *revokedError) Error() string { return e.msg }

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// connectOnce dials, serves streams until the tunnel drops or a kick asks
// for a redial, and returns why it ended.
func (r *hostRuntime) connectOnce(ctx context.Context, p pairing) error {
	key, err := r.hostKey()
	if err != nil {
		return err
	}
	hdr, err := handshakeHeaders(key, p.HostID, time.Now())
	if err != nil {
		return err
	}
	dctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	ws, resp, err := websocket.Dial(dctx, p.TunnelURL, &websocket.DialOptions{HTTPHeader: hdr})
	cancel()
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusUnauthorized {
			return &revokedError{msg: "Azaris refused this Mac's key (401)"}
		}
		return err
	}
	ws.SetReadLimit(2 << 20)
	sctx, scancel := context.WithCancel(ctx)
	defer scancel()
	conn := websocket.NetConn(sctx, ws, websocket.MessageBinary)
	session, err := yamux.Server(conn, hosttunnel.Config())
	if err != nil {
		ws.Close(websocket.StatusInternalError, "mux")
		return err
	}
	defer session.Close()
	r.tunnel.set("connected", "")
	log.Printf("azarisd: tunnel up (host %s)", p.HostID)
	served := make(chan error, 1)
	go func() { served <- hosttunnel.Serve(sctx, session, tunnelHandler{r}) }()
	select {
	case err := <-served:
		if websocket.CloseStatus(err) == 4401 {
			return &revokedError{msg: "Azaris closed the tunnel: revoked"}
		}
		return fmt.Errorf("tunnel closed: %w", err)
	case <-r.tunnelKick:
		ws.Close(websocket.StatusNormalClosure, "re-pairing")
		return errors.New("re-pairing")
	case <-ctx.Done():
		ws.Close(websocket.StatusGoingAway, "daemon stopping")
		return ctx.Err()
	}
}

// tunnelHandler is the Mac's side of the platform tunnel: only agents
// placed here, only the ports their containers publish.
type tunnelHandler struct{ r *hostRuntime }

func (h tunnelHandler) placed(agentID string) (placedAgent, error) {
	if hostruntime.CheckAgentID(agentID) != nil {
		return placedAgent{}, hosttunnel.ErrAgentNotHere
	}
	st, err := h.r.loadState()
	if err != nil {
		return placedAgent{}, err
	}
	a, ok := st.Agents[agentID]
	if !ok {
		return placedAgent{}, hosttunnel.ErrAgentNotHere
	}
	return a, nil
}

// BrowserView is the app's live view of Agent Chrome, on this Mac's loopback
// (it runs in the owner's session, not here), and the key the app gave us
// for it.
func (h tunnelHandler) BrowserView() (string, string, string) {
	return "tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(hosttunnel.BrowserViewPort)), h.r.viewKey.get()
}

// MacShell is the app's shell for the web Terminal tab, on this Mac's
// loopback, and the key the app gave us for it; it refuses unless the owner
// has Terminal on.
func (h tunnelHandler) MacShell() (string, string, string) {
	return "tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(hosttunnel.MacShellPort)), h.r.shellKey.get()
}

// macShellKey holds the key the app requires on the Terminal tab's shell
// requests (or the live view's), in memory only, while the app's connection
// that sent it (shell.key, view.key) stays open. Agents in the VM can reach
// the app's port but not this daemon's socket, so they never see it. The app
// sends it again when it reconnects (this daemon restarted) and makes a new
// one each launch.
type macShellKey struct {
	mu  sync.Mutex
	key string
	gen int
}

// set holds key until conn (a hostipc verb's context) ends or another key
// replaces it.
func (k *macShellKey) set(conn context.Context, key string) {
	k.mu.Lock()
	k.gen++
	gen := k.gen
	k.key = key
	k.mu.Unlock()
	context.AfterFunc(conn, func() {
		k.mu.Lock()
		defer k.mu.Unlock()
		if k.gen == gen {
			k.key = ""
		}
	})
}

// holdKey is the verb that sets k from {"key": …}.
func holdKey(k *macShellKey) func(context.Context, hostipc.Peer, json.RawMessage) (any, error) {
	return func(ctx context.Context, _ hostipc.Peer, raw json.RawMessage) (any, error) {
		var args struct {
			Key string `json:"key"`
		}
		if err := decodeArgs(raw, &args); err != nil {
			return nil, err
		}
		if !hosttunnel.ValidMacShellKey(args.Key) {
			return nil, hostipc.Errorf(hostipc.CodeInvalid, "Bad key.")
		}
		k.set(ctx, args.Key)
		return map[string]bool{"ok": true}, nil
	}
}

func (k *macShellKey) get() string {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.key
}

func (h tunnelHandler) Socket(agentID string, port int) (string, int, error) {
	a, err := h.placed(agentID)
	if err != nil {
		return "", 0, err
	}
	if hostruntime.GuestPort(a.Slot, port) != 0 {
		return h.r.lima.AgentSocket(a.Slot, port), 0, nil
	}
	// A hosted profile's API, in the container of the main agent that runs
	// it, as in the cloud: through that container's port mux.
	if hosttunnel.ProfilePort(port) {
		return h.r.lima.AgentSocket(a.Slot, hosttunnel.MuxPort), port, nil
	}
	return "", 0, hosttunnel.ErrAgentNotHere
}

// Control runs the platform's lifecycle operations. install is the only one
// for an agent not yet here.
func (h tunnelHandler) Control(ctx context.Context, agentID string, req hosttunnel.ControlRequest) hosttunnel.ControlResponse {
	fail := func(err error) hosttunnel.ControlResponse {
		return hosttunnel.ControlResponse{Error: hostipc.AsError(asUserError(err)).Message}
	}
	if req.Op == "health" {
		// The Mac as a whole, not an agent: the platform's health watch.
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		h := h.r.lima.Health(ctx, h.r.lima.Home)
		return hosttunnel.ControlResponse{OK: true, Health: &h}
	}
	if req.Op == "import" {
		if err := h.r.importHome(ctx, agentID, req.URL, req.SHA256); err != nil {
			return fail(err)
		}
		return hosttunnel.ControlResponse{OK: true, State: "stopped"}
	}
	if req.Op == "install" {
		var b hostbundle.Bundle
		if err := json.Unmarshal(req.Bundle, &b); err != nil {
			return fail(hostipc.Errorf(hostipc.CodeInvalid, "bad bundle"))
		}
		if b.Env["HERMES_AGENT_ID"] != agentID {
			return fail(hostipc.Errorf(hostipc.CodeInvalid, "the bundle is for another agent"))
		}
		res, err := h.r.install(ctx, b)
		if err != nil {
			return fail(err)
		}
		rev, _ := res["rev"].(string)
		return hosttunnel.ControlResponse{OK: true, Rev: rev, State: "started"}
	}
	if _, err := h.placed(agentID); err != nil {
		if req.Op == "state" || req.Op == "remove" {
			return hosttunnel.ControlResponse{OK: true, State: "missing"}
		}
		return fail(err)
	}
	switch req.Op {
	case "stage":
		var b hostbundle.Bundle
		if err := json.Unmarshal(req.Bundle, &b); err != nil {
			return fail(hostipc.Errorf(hostipc.CodeInvalid, "bad bundle"))
		}
		if b.Env["HERMES_AGENT_ID"] != agentID {
			return fail(hostipc.Errorf(hostipc.CodeInvalid, "the bundle is for another agent"))
		}
		rev, err := h.r.stage(ctx, b)
		if err != nil {
			return fail(err)
		}
		return hosttunnel.ControlResponse{OK: true, Rev: rev}
	case "start", "stop":
		if err := h.r.lima.SetRunning(ctx, agentID, req.Op == "start"); err != nil {
			return fail(err)
		}
		return hosttunnel.ControlResponse{OK: true, State: map[string]string{"start": "started", "stop": "stopped"}[req.Op]}
	case "state":
		us, err := h.r.lima.UnitState(ctx, agentID)
		if err != nil {
			return fail(err)
		}
		state := "stopped"
		if us == "active" || us == "activating" || us == "reloading" {
			state = "started"
		}
		return hosttunnel.ControlResponse{OK: true, State: state}
	case "remove":
		if err := h.r.remove(ctx, agentID, req.Erase); err != nil {
			return fail(err)
		}
		return hosttunnel.ControlResponse{OK: true, State: "missing"}
	default:
		return fail(hostipc.Errorf(hostipc.CodeInvalid, "unknown op %q", req.Op))
	}
}

// Exec runs a command in a placed agent's container.
func (h tunnelHandler) Exec(ctx context.Context, agentID string, req hosttunnel.ExecRequest) (hosttunnel.ExecResponse, error) {
	if _, err := h.placed(agentID); err != nil {
		return hosttunnel.ExecResponse{}, err
	}
	timeout := time.Duration(req.Timeout) * time.Second
	if timeout <= 0 || timeout > 10*time.Minute {
		timeout = 30 * time.Second
	}
	res, err := h.r.lima.Exec(ctx, agentID, req.Command, timeout)
	if err != nil {
		return hosttunnel.ExecResponse{}, err
	}
	return hosttunnel.ExecResponse{ExitCode: res.ExitCode, StdOut: res.Stdout, StdErr: res.Stderr}, nil
}

// handshakeHeaders signs the tunnel handshake.
func handshakeHeaders(key *ecdsa.PrivateKey, hostID string, now time.Time) (http.Header, error) {
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	ts := strconv.FormatInt(now.Unix(), 10)
	n := base64.RawURLEncoding.EncodeToString(nonce)
	digest := sha256.Sum256(hosttunnel.HandshakeMessage(hostID, ts, n))
	sig, err := ecdsa.SignASN1(rand.Reader, key, digest[:])
	if err != nil {
		return nil, err
	}
	h := http.Header{}
	h.Set("X-Azaris-Device", hostID)
	h.Set("X-Azaris-Ts", ts)
	h.Set("X-Azaris-Nonce", n)
	h.Set("X-Azaris-Sig", base64.StdEncoding.EncodeToString(sig))
	h.Set("X-Azaris-App-Version", build)
	return h, nil
}
