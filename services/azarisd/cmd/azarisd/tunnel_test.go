package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostipc"
	"github.com/google/uuid"
)

func TestReleaseDaemonsOnlyDialOurTunnels(t *testing.T) {
	rt, _ := newTestRuntime(t)
	for _, u := range []string{"wss://devices.azaris.ai/v1/host-tunnel", "wss://azaris-devgw-beta.fly.dev/v1/host-tunnel"} {
		if !rt.tunnelAllowed(u) {
			t.Errorf("%s refused", u)
		}
	}
	for _, u := range []string{"wss://evil.example/v1/host-tunnel", "ws://devices.azaris.ai/v1/host-tunnel", "wss://devices.azaris.ai/v1/host-tunnel?x=1", "wss://u:p@devices.azaris.ai/v1/host-tunnel"} {
		if rt.tunnelAllowed(u) {
			t.Errorf("%s allowed", u)
		}
	}
	if err := rt.pair(pairing{HostID: uuid.NewString(), TunnelURL: "wss://evil.example/x"}, true); err == nil {
		t.Error("paired with a foreign tunnel")
	}
	// A pairing already on disk naming a foreign tunnel is never dialed.
	if err := rt.savePairing(pairing{HostID: uuid.NewString(), TunnelURL: "ws://127.0.0.1:8099/v1/host-tunnel"}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go rt.runTunnel(ctx)
	waitFor(t, func() bool { return rt.tunnel.snapshot().State == "unpaired" })
	cancel()
}

func TestHostKeyIsCreatedOnceAndKeptPrivate(t *testing.T) {
	rt, _ := newTestRuntime(t)
	k1, err := rt.hostKey()
	if err != nil {
		t.Fatal(err)
	}
	k2, _ := rt.hostKey()
	if !k1.Equal(k2) {
		t.Fatal("key changed between calls")
	}
	fi, err := os.Stat(rt.keyPath())
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("host.key: %v %v", fi, err)
	}
}

// roleVerifier gives every caller one role.
type roleVerifier hostipc.Role

func (v roleVerifier) Verify(*net.UnixConn) (hostipc.Peer, error) {
	return hostipc.Peer{Role: hostipc.Role(v)}, nil
}

// serveVerbs serves rt's verbs over a real socket to callers of role.
func serveVerbs(t *testing.T, rt *hostRuntime, dir string, role hostipc.Role) string {
	t.Helper()
	path := filepath.Join(dir, role.String()+".sock")
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = (&hostipc.Server{Verifier: roleVerifier(role), Verbs: verbs(rt), Build: "test"}).Serve(ctx, ln)
	}()
	t.Cleanup(func() { cancel(); <-done })
	return path
}

func dialDaemon(t *testing.T, path string) *hostipc.Client {
	t.Helper()
	c, err := hostipc.Dial(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

func TestTheAppsShellKeyLastsAsLongAsItsConnection(t *testing.T) {
	rt, dir := newTestRuntime(t)
	shellKey := func() string { _, _, k := (tunnelHandler{rt}).MacShell(); return k }
	k1, k2 := strings.Repeat("a", 43), strings.Repeat("b", 43)
	code := func(err error) string {
		var e *hostipc.Error
		if errors.As(err, &e) {
			return e.Code
		}
		return ""
	}

	// Only our app run by an admin of this Mac may set it.
	status := dialDaemon(t, serveVerbs(t, rt, dir, hostipc.RoleStatus))
	if err := status.Call(t.Context(), "shell.key", map[string]string{"key": k1}, nil); code(err) != hostipc.CodeForbidden {
		t.Fatalf("status role: %v", err)
	}
	if shellKey() != "" {
		t.Fatal("a status caller set the key")
	}
	consolePath := serveVerbs(t, rt, dir, hostipc.RoleConsole)
	first := dialDaemon(t, consolePath)
	for _, bad := range []string{"", "short", strings.Repeat("a", 40) + "\r\nX: 1"} {
		if err := first.Call(t.Context(), "shell.key", map[string]string{"key": bad}, nil); code(err) != hostipc.CodeInvalid {
			t.Errorf("key %q: %v", bad, err)
		}
	}
	if err := first.Call(t.Context(), "shell.key", map[string]string{"key": k1}, nil); err != nil {
		t.Fatal(err)
	}
	if shellKey() != k1 {
		t.Fatalf("held %q", shellKey())
	}

	// A newer connection's key replaces it; the old connection closing
	// doesn't take the new key with it.
	second := dialDaemon(t, consolePath)
	if err := second.Call(t.Context(), "shell.key", map[string]string{"key": k2}, nil); err != nil {
		t.Fatal(err)
	}
	first.Close()
	time.Sleep(100 * time.Millisecond)
	if shellKey() != k2 {
		t.Fatalf("after the old connection closed: %q", shellKey())
	}
	// The app is gone: the tunnel refuses the shell instead of passing the key on.
	second.Close()
	waitFor(t, func() bool { return shellKey() == "" })
}

func TestTheAppsLiveViewKeyIsItsOwn(t *testing.T) {
	rt, dir := newTestRuntime(t)
	viewKey := func() string { _, _, k := (tunnelHandler{rt}).BrowserView(); return k }
	key := strings.Repeat("v", 43)
	status := dialDaemon(t, serveVerbs(t, rt, dir, hostipc.RoleStatus))
	if err := status.Call(t.Context(), "view.key", map[string]string{"key": key}, nil); err == nil {
		t.Fatal("a status caller set the key")
	}
	app := dialDaemon(t, serveVerbs(t, rt, dir, hostipc.RoleConsole))
	if err := app.Call(t.Context(), "view.key", map[string]string{"key": key}, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, shell := (tunnelHandler{rt}).MacShell(); viewKey() != key || shell != "" {
		t.Fatalf("view key %q, shell key %q", viewKey(), shell)
	}
	app.Close()
	waitFor(t, func() bool { return viewKey() == "" })
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// The web page alone can't hand a hosting Mac to another account: a live
// pairing is only replaced once the app says the owner agreed.
func TestALivePairingIsReplacedOnlyWhenTheOwnerAgreed(t *testing.T) {
	rt, _ := newTestRuntime(t)
	const url = "wss://devices.azaris.ai/v1/host-tunnel"
	first, second := uuid.NewString(), uuid.NewString()
	pair := func(id string, extra string) error {
		_, err := verbs(rt)["host.pair"].Handle(t.Context(), hostipc.Peer{Role: hostipc.RoleConsole}, json.RawMessage(`{"host_id":"`+id+`","tunnel_url":"`+url+`"`+extra+`}`))
		return err
	}
	paired := func() string { p, _ := rt.loadPairing(); return p.HostID }

	if err := pair(first, ""); err != nil {
		t.Fatal(err)
	}
	if err := pair(first, ""); err != nil {
		t.Errorf("the same host again: %v", err)
	}
	if err := pair(second, ""); err == nil || paired() != first {
		t.Errorf("another host took the Mac: %v, paired to %s", err, paired())
	}
	if err := pair(second, `,"replace":true`); err != nil || paired() != second {
		t.Errorf("the owner's yes: %v, paired to %s", err, paired())
	}
	// Disconnected from the account: setting up again needs no extra yes.
	rt.tunnel.set("revoked", "")
	if err := pair(first, ""); err != nil || paired() != first {
		t.Errorf("after a disconnect: %v, paired to %s", err, paired())
	}
}
