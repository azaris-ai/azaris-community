//go:build unix

package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClaudeLogin(t *testing.T) {
	m := newTestManaged(t, t.TempDir(), nil)
	cli := filepath.Join(t.TempDir(), "claude-fixture")
	if err := os.WriteFile(cli, []byte(`#!/bin/sh
[ "$2" = claude-plan ] && [ -z "$3" ] || exit 2
case "$1" in
web-login)
  echo 'https://claude.ai/oauth/authorize?demo'
  read -r code || exit 1
  echo 'private-output' >&2
  [ "$code" = "demo#state" ] || exit 1 ;;
status) echo 0 ;;
*) exit 1 ;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	m.plans.native = map[string]*nativeSession{"claude-plan": {cli: cli, provider: "claude-plan"}}
	const a = "9e956057-cbb4-4592-8422-6585508143fb"
	const b = "2e5659d7-05bb-4605-b7dc-2a41e4cdeb95"
	call := func(action, id, code string, want int) {
		t.Helper()
		payload, _ := json.Marshal(map[string]string{"action": action, "attempt": id, "code": code})
		r := httptest.NewRequest("POST", "/api/subscriptions/claude-plan/sign-in", strings.NewReader(string(payload)))
		w := httptest.NewRecorder()
		m.servePlanLogin(w, r, "claude-plan")
		body := w.Body.String()
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(body, "private-output") || (code != "" && strings.Contains(body, code)) {
			t.Fatalf("unexpected %s result (%d, want %d) or private output", action, w.Code, want)
		}
		if action == "start" && want == 200 && strings.TrimSpace(body) != `{"url":"https://claude.ai/oauth/authorize?demo"}` {
			t.Fatal("expected only the sign-in link")
		}
	}
	call("start", "invalid", "", 400)
	call("start", a, "demo#state", 400)
	call("start", a, "", 200)
	call("cancel", a, "", 200)
	call("code", a, "demo#state", 409)
	call("start", a, "", 200)
	call("start", b, "", 200)
	call("cancel", a, "", 200)
	call("code", a, "demo#state", 409)
	call("code", b, "bad\ncode", 400)
	call("code", b, "rejected-code", 400)
	if m.settings != nil {
		t.Fatal("failed sign-in activated a previous session")
	}
	call("start", a, "", 200)
	call("code", a, "demo#state", 200)
	call("code", a, "demo#state", 409)
	waitConnected(t, m)
	if readConfig(t, m)["model"].(map[string]any)["provider"] != claudePlugin {
		t.Fatal("did not activate Claude")
	}
	call("start", b, "", 200)
	m.Shutdown()
	if m.plans.login != nil {
		t.Fatal("unfinished Claude login after shutdown")
	}
}

func TestClaudeURL(t *testing.T) {
	for _, u := range []string{
		"http://claude.ai/oauth/authorize?demo", "https://claude.ai.invalid/oauth/authorize?demo",
		"https://user@claude.ai/oauth/authorize?demo", "https://claude.ai/oauth/authorize",
		"https://claude.ai/oauth/authorize?demo#fragment", "https://claude.ai/other?demo",
		"https://claude.ai/oauth/authorize?demo\nmore",
	} {
		if claudeURL(u) {
			t.Fatal("accepted invalid login destination")
		}
	}
}
