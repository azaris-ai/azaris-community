package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The supervisor exits once an app update replaces its binary, so launchd
// starts the new one (whose Setup then applies).
func TestSupervisorNoticesItsBinaryReplaced(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "azarisd")
	if err := os.WriteFile(bin, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	born, _ := os.Stat(bin)
	if replaced(bin, born) {
		t.Fatal("unchanged binary read as replaced")
	}
	// ditto writes a new file over it.
	tmp := bin + ".new"
	_ = os.WriteFile(tmp, []byte("new"), 0o755)
	_ = os.Chtimes(tmp, time.Now().Add(time.Minute), time.Now().Add(time.Minute))
	if err := os.Rename(tmp, bin); err != nil {
		t.Fatal(err)
	}
	if !replaced(bin, born) {
		t.Fatal("replaced binary not noticed")
	}
	_ = os.Remove(bin)
	if replaced(bin, born) {
		t.Fatal("a missing binary must not make the supervisor exit")
	}
}
