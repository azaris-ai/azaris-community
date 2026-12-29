package main

import (
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFirewallExceptions(t *testing.T) {
	app := []netip.Prefix{netip.MustParsePrefix("172.18.0.0/16")}
	rules, err := computerRules("192.168.1.20:5432, 10.1.1.1:80", app)
	if err != nil || !strings.Contains(rules, "    ip daddr 192.168.1.20 tcp dport 5432 accept\n    ip daddr 10.1.1.1 tcp dport 80 accept\n") {
		t.Fatal(rules, err)
	}
	if strings.Index(rules, "192.168.1.20") > strings.Index(rules, "@private4 reject") {
		t.Fatal("the exception comes after the rule it is an exception to")
	}
	for _, bad := range []string{"192.168.1.20", "nas:80", "192.168.1.0/24:80", "127.0.0.1:80", "169.254.169.254:80", "172.18.0.2:3210", "[::ffff:172.18.0.2]:3210", "[::1]:80", "[fe80::1%eth0]:80", "1.1.1.1:0", "1.1.1.1:80 accept; flush ruleset"} {
		if _, err := computerRules(bad, app); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	if err := controlComputer("wipe a01; id", os.Stdout); err == nil {
		t.Error("an order with something added was accepted")
	}
}

// Needs root, so it runs in the Live image and not on a laptop.
func TestAnotherUsersFiles(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root")
	}
	dir := t.TempDir()
	for d := dir; d != "/" && d != os.TempDir(); d = filepath.Dir(d) {
		os.Chmod(d, 0o711)
	}
	u, home := &agentUser{1}, filepath.Join(dir, "home")
	secret := filepath.Join(dir, "secret")
	os.WriteFile(secret, []byte("server only"), 0o600)
	os.MkdirAll(filepath.Join(home, "deep"), 0o700)
	os.WriteFile(filepath.Join(home, "deep", "file"), []byte("x"), 0o600)
	os.Symlink(secret, filepath.Join(home, "link"))
	if err := ownTree(home, u.id(), 0o700); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(secret); fileOwner(info) != 0 {
		t.Fatal("a link gave a server file away")
	}
	if err := as(u, func() error { _, err := os.ReadFile(filepath.Join(home, "deep", "file")); return err }); err != nil {
		t.Fatal(err)
	}
	if as(u, func() error { _, err := os.ReadFile(filepath.Join(home, "link")); return err }) == nil {
		t.Fatal("read a server file through a link")
	}
	if err := as(u, func() error { return writePrivateFile(filepath.Join(home, "new"), nil) }); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(filepath.Join(home, "new")); fileOwner(info) != u.id() {
		t.Fatal("a file made as the agent isn't the agent's")
	}
	if _, err := os.ReadFile(secret); err != nil {
		t.Fatal("the server lost its own rights", err)
	}
}
