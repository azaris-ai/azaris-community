package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLiveViewLeavesOutSecrets(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{
		"notes/plan.md", "site/index.html", ".hermes/skills/a/SKILL.md", "photo.png",
		".ssh/id_ed25519", ".env", "site/.env.local", "keys/server.pem", ".config/app/credentials.json", "site/node_modules/x/index.js", ".git-credentials",
	} {
		path := filepath.Join(home, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(home, ".env"), filepath.Join(home, "link.txt")); err != nil {
		t.Fatal(err)
	}
	reply, _, err := treeFS(home)
	got := ""
	for _, e := range reply.Entries {
		got += e.Path + " "
	}
	if err != nil || got != ".hermes/skills/a/SKILL.md notes/plan.md photo.png site/index.html " {
		t.Fatal(got, err)
	}
	for path, want := range map[string]bool{"notes/plan.md": true, "../a/b.md": false, "/etc/passwd": false, ".ssh/config": false, "site/.env": false, ".": false, "": false} {
		if machinePath(path) != want {
			t.Error(path)
		}
	}
	s := newServer(config{Port: 3210}, replayBackend{})
	if got := into[map[string]any](t, request(s, "", "machine", nil), 200); got["available"] != false {
		t.Fatal(got)
	}
}
