package main

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestPlanCallsAreAddedUpFromAnAgentsRecords(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("no python3")
	}
	db, now := filepath.Join(t.TempDir(), "state.db"), time.Now().Unix()
	read := func() (calls []planCalls) {
		t.Helper()
		out, err := exec.Command(python, "-I", "-c", planCallsScript, db, fmt.Sprint(now-1000), "azaris-chatgpt=chatgpt,openai-codex=chatgpt,xai-oauth=supergrok").Output()
		if err != nil || json.Unmarshal(out, &calls) != nil {
			t.Fatal(err, string(out))
		}
		return calls
	}
	sql := func(script string) {
		t.Helper()
		if out, err := exec.Command(python, "-I", "-c", "import sqlite3,sys; d=sqlite3.connect(sys.argv[1]); d.executescript(sys.argv[2]); d.commit()", db, script).CombinedOutput(); err != nil {
			t.Fatal(string(out))
		}
	}
	if got := read(); len(got) != 0 {
		t.Fatal("an agent that never ran", got)
	}
	sql("PRAGMA journal_mode = WAL; CREATE TABLE sessions (id TEXT)")
	if got := read(); len(got) != 0 {
		t.Fatal("no such table yet", got)
	}
	sql(`CREATE TABLE session_model_usage (session_id TEXT, model TEXT, billing_provider TEXT, task TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, last_seen REAL);` +
		fmt.Sprintf(`INSERT INTO session_model_usage VALUES
('a', 'sol', 'azaris-chatgpt', '', 100, 10, 1000, 0, %[1]d),
('a', 'luna', 'azaris-chatgpt', 'title', 50, 0, 0, 0, %[1]d),
('b', 'sol', 'openai-codex', '', 0, 2, 0, 0, %[1]d),
('c', 'grok', 'xai-oauth', '', 0, 0, 0, 80, %[1]d),
('d', 'sol', 'azaris-chatgpt', '', 9999, 0, 0, 0, %[2]d),
('e', 'other', 'openrouter', '', 9999, 0, 0, 0, %[1]d)`, now, now-5000))
	got := read()
	if len(got) != 2 || got[0] != (planCalls{Plan: "chatgpt", Tokens: 162, Weight: 310, Chats: 2}) || got[1] != (planCalls{Plan: "supergrok", Weight: 100, Chats: 1}) {
		t.Fatalf("%+v", got)
	}
}
