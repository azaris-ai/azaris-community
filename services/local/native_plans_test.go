//go:build unix

package main

import (
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNativePlans(t *testing.T) {
	for _, p := range nativeProviders {
		t.Run(p.ID, func(t *testing.T) {
			m := newTestManaged(t, t.TempDir(), nil)
			cli := filepath.Join(t.TempDir(), "test-plan")
			n := &nativeSession{cli: cli, provider: p.ID}
			m.plans.native = map[string]*nativeSession{p.ID: n}
			reply := func(val string) {
				t.Helper()
				if err := os.WriteFile(cli, []byte(fmt.Sprintf(`#!/bin/sh
[ "$2" = '%s' ] && [ -z "$3" ] || exit 1
if [ "$1" = disconnect ]; then echo offline; else echo '%s'; fi
`, p.ID, val)), 0700); err != nil {
					t.Fatal(err)
				}
			}
			request := func(method, body string, code int) string {
				t.Helper()
				req := httptest.NewRequest(method, "/api/subscriptions/"+p.ID, strings.NewReader(body))
				w := httptest.NewRecorder()
				m.servePlan(w, req)
				if w.Code != code || strings.Contains(w.Body.String(), "private-output") {
					t.Fatalf("unexpected subscription response %d", w.Code)
				}
				return w.Body.String()
			}
			activate := fmt.Sprintf(`{"provider":%q}`, p.ID)
			reply("private-output")
			request("GET", "", 503)
			reply("0 private-output")
			request("GET", "", 503)
			request("POST", `{"action":"start"}`, 400)
			reply("1")
			connectionChange(t, m, activate, 409)
			reply("0")
			if !strings.Contains(request("GET", "", 200), `"connected":true`) {
				t.Fatal("missing session")
			}
			connectionChange(t, m, fmt.Sprintf(`{"provider":%q,"apiKey":"fixture-key-wrong"}`, p.ID), 400)
			connectionChange(t, m, fmt.Sprintf(`{"provider":%q,"model":"other"}`, p.ID), 400)
			connectionChange(t, m, activate, 200)
			waitConnected(t, m)
			cfg := readConfig(t, m)
			model := cfg["model"].(map[string]any)
			_, env := fakeRun(t, m)
			if model["provider"] != p.Hermes || model["default"] != p.Model || model["base_url"] != p.BaseURL || env["ANTHROPIC_API_KEY"] != "" {
				t.Fatal("invalid provider route")
			}
			if p.ID == "claude-plan" {
				entries := cfg["plugins"].(map[string]any)["entries"].(map[string]any)
				settings := entries[claudePlugin].(map[string]any)["settings"].(map[string]any)
				if settings["extra_usage"] != "stop" || settings["claude_config_dir"] != filepath.Join(m.stateDir, "claude") || env["CLAUDE_CONFIG_DIR"] != settings["claude_config_dir"] {
					t.Fatal("wrong CLI profile or billing setting")
				}
			}
			request("POST", `{"action":"disconnect"}`, 200)
			if n.connected() || m.configured() {
				t.Fatal("unexpected fallback")
			}
		})
	}
}
