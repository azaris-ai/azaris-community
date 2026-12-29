//go:build darwin

package hostipc

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// TestHelperPeer is the "other process" in the code-signing tests: a copy of
// this test binary, re-signed with a chosen identifier, that dials the socket
// and prints what hello answered. It does nothing in a normal run.
func TestHelperPeer(t *testing.T) {
	path := os.Getenv("HOSTIPC_HELPER_SOCKET")
	if path == "" {
		t.Skip("helper process only")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, err := Dial(ctx, path)
	if err != nil {
		fmt.Println("HELPER dial:", err)
		return
	}
	defer c.Close()
	var h HelloResult
	if err := c.Call(ctx, "hello", nil, &h); err != nil {
		fmt.Println("HELPER error:", codeOf(err))
		return
	}
	fmt.Println("HELPER role:", h.Role)
}

// signedCopy copies this test binary and ad-hoc signs it as identifier.
func signedCopy(t *testing.T, identifier string) string {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(t.TempDir(), "peer")
	in, err := os.Open(self)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY, 0o755)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		t.Fatal(err)
	}
	out.Close()
	if b, err := exec.Command("/usr/bin/codesign", "--force", "--sign", "-", "--identifier", identifier, dst).CombinedOutput(); err != nil {
		t.Fatalf("codesign: %v: %s", err, b)
	}
	return dst
}

func runHelper(t *testing.T, bin, socket string) string {
	t.Helper()
	cmd := exec.Command(bin, "-test.run=^TestHelperPeer$", "-test.v")
	cmd.Env = append(os.Environ(), "HOSTIPC_HELPER_SOCKET="+socket)
	b, _ := cmd.CombinedOutput()
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "HELPER ") {
			return strings.TrimPrefix(line, "HELPER ")
		}
	}
	t.Fatalf("helper printed nothing:\n%s", b)
	return ""
}

func TestCodeVerifierChecksTheConnectingProcess(t *testing.T) {
	const id = "ai.azaris.test.hostipc-peer"
	good := signedCopy(t, id)
	other := signedCopy(t, "ai.azaris.test.someone-else")

	admin := func(uint32) bool { return true }
	notAdmin := func(uint32) bool { return false }
	v := CodeVerifier{Requirement: fmt.Sprintf("identifier %q", id), SkipFuseCheck: true, IsAdmin: admin}

	path := serve(t, v, map[string]Verb{})
	if got := runHelper(t, good, path); got != "role: console" {
		t.Errorf("signed peer, admin: %q", got)
	}
	if got := runHelper(t, other, path); got != "error: forbidden" {
		t.Errorf("wrong identifier: %q, want forbidden", got)
	}

	v.IsAdmin = notAdmin
	path2 := serve(t, v, map[string]Verb{})
	if got := runHelper(t, good, path2); got != "role: status" {
		t.Errorf("signed peer, not admin: %q", got)
	}

	// The real fuse check refuses a non-Electron peer.
	v.SkipFuseCheck = false
	path3 := serve(t, v, map[string]Verb{})
	if got := runHelper(t, good, path3); got != "error: forbidden" {
		t.Errorf("non-Electron peer with the fuse check on: %q", got)
	}
}

func TestCodeVerifierFillsPeerFromTheKernel(t *testing.T) {
	if runtime.GOARCH != "arm64" {
		t.Skip("Go signs a test program only on Apple silicon, and an unsigned one is refused")
	}
	// This process dials itself; its own identity is what the server sees.
	var seen Peer
	inner := CodeVerifier{Requirement: "always", SkipFuseCheck: true, IsAdmin: func(uint32) bool { return false }}
	rec := verifierFunc(func(c *net.UnixConn) (Peer, error) {
		p, err := inner.Verify(c)
		seen = p
		return p, err
	})
	path := serve(t, rec, map[string]Verb{})
	c := dial(t, path)
	if err := c.Call(ctx5(t), "hello", nil, &json.RawMessage{}); err != nil {
		t.Fatal(err)
	}
	if seen.PID != os.Getpid() || seen.UID != uint32(os.Geteuid()) || seen.Identifier == "" {
		t.Fatalf("peer = %+v, want pid %d uid %d and an identifier", seen, os.Getpid(), os.Geteuid())
	}
}

func TestReleaseRequirementRefusesAdHocCode(t *testing.T) {
	path := serve(t, CodeVerifier{Requirement: ReleaseRequirement, SkipFuseCheck: true}, map[string]Verb{})
	// Signed with the right identifier but ad hoc, not our Developer ID.
	if got := runHelper(t, signedCopy(t, "ai.azaris.desktop"), path); got != "error: forbidden" {
		t.Fatalf("ad-hoc ai.azaris.desktop: %q, want forbidden", got)
	}
}

type verifierFunc func(*net.UnixConn) (Peer, error)

func (f verifierFunc) Verify(c *net.UnixConn) (Peer, error) { return f(c) }
