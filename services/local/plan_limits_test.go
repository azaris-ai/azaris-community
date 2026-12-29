//go:build unix

package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPlanWindowsGetOurNames(t *testing.T) {
	out, err := readUsage(strings.NewReader(`{"provider":"p","windows":[{"label":"Current session","used_percent":12},{"label":"Current week","used_percent":18},
		{"label":"Fable week","used_percent":0},{"label":"Monthly allowance","used_percent":5,"resets_at":"2026-03-01T00:00:00Z"},{"label":"a <b> week","used_percent":1}]}`), "p")
	if err != nil {
		t.Fatal(err)
	}
	want := []usageWindow{{Label: "Session", Used: 12, Minutes: 300}, {Label: "Weekly", Used: 18, Minutes: 10080}, {Label: "Weekly", Model: "Fable", Minutes: 10080},
		{Label: "Monthly", Used: 5, Reset: "2026-03-01T00:00:00Z", Minutes: 28 * 24 * 60}, {Label: "Plan usage", Used: 1}}
	for i, w := range want {
		if out.Windows[i] != w {
			t.Errorf("got %+v, want %+v", out.Windows[i], w)
		}
	}
}

func TestLimitsOfEveryPlanOfAnAgent(t *testing.T) {
	m := newTestManaged(t, t.TempDir(), nil)
	login := m.plans.grok
	bin := t.TempDir()
	write := func(name, body string) string {
		path := filepath.Join(bin, name)
		os.WriteFile(path, []byte("#!/bin/sh\n"+body), 0o700)
		return path
	}
	log := filepath.Join(bin, "log")
	login.hermesBin = write("hermes", `echo "$3 $CLAUDE_CONFIG_DIR" >> `+log+`
case "$3" in
  claude-*) echo '{"provider":"'$3'","windows":[{"label":"Current week","used_percent":18},{"label":"Fable week","used_percent":0}],"details":["private"]}' ;;
  *) echo '{"provider":"'$3'","windows":[],"unavailable_reason":"private"}' ;;
esac`)
	claude := &nativeSession{cli: write("claude", "echo asked >> "+log+"; echo 0 0123456789abcdef max"), provider: "claude-plan"}
	m.plans.native = map[string]*nativeSession{"claude-plan": claude}
	ask := func(method, query string, out any) int {
		w := httptest.NewRecorder()
		m.servePlan(w, httptest.NewRequest(method, "/api/subscriptions/limits"+query, nil))
		if strings.Contains(w.Body.String(), "private") {
			t.Fatal(w.Body)
		}
		json.Unmarshal(w.Body.Bytes(), out)
		return w.Code
	}
	list := func() (plans []planLimits) {
		var got struct{ Plans []planLimits }
		if code := ask("GET", "", &got); code != 200 {
			t.Fatal(code)
		}
		return got.Plans
	}
	if got := list(); len(got) != 1 || got[0].Provider != "claude-plan" || got[0].Mark != "0123456789abcdef" || got[0].Plan != "Max" || !got[0].Usage.Stale || got[0].Usage.Checked != 0 {
		t.Fatalf("%+v", got)
	}
	signedIn(t, m.plans)
	if got := list(); len(got) != 2 || got[0].Provider != "chatgpt" || !got[0].Unknown || got[0].Manage != chatgptUsage || got[0].Account != "dana@example.com" {
		t.Fatalf("%+v", got)
	}
	var one planLimits
	if code := ask("GET", "?read=claude-plan", &one); code != 200 || one.Usage.Stale || len(one.Usage.Windows) != 2 || one.Usage.Windows[1].Model != "Fable" {
		t.Fatalf("%d %+v", code, one)
	}
	ask("GET", "?read=claude-plan", &one) // young enough
	raw, _ := os.ReadFile(log)
	if said := string(raw); strings.Count(said, "asked") != 1 || strings.Count(said, claudePlugin+" "+m.plans.claudeHome()) != 1 {
		t.Fatal(said)
	}
	if got := list(); got[1].Usage.Windows[0].Used != 18 || !got[1].Usage.Stale {
		t.Fatalf("%+v", got)
	}
	// A later failure keeps what was read.
	claude.usage.last.Checked = time.Now().Add(-time.Hour).UnixMilli()
	login.hermesBin = write("broken", "exit 1")
	if ask("GET", "?read=claude-plan", &one); !one.Usage.Stale || len(one.Usage.Windows) != 2 {
		t.Fatalf("%+v", one)
	}
	for _, query := range []string{"?read=supergrok", "?read=chatgpt", "?read=openai", "?read=../x"} {
		if code := ask("GET", query, &one); code != 404 {
			t.Fatal(query, code)
		}
	}
	if code := ask("POST", "", &one); code != 405 {
		t.Fatal(code)
	}
	// Signing out forgets the numbers.
	claude.cli = write("claude", "echo offline")
	w := httptest.NewRecorder()
	m.servePlan(w, httptest.NewRequest("POST", "/api/subscriptions/claude-plan", strings.NewReader(`{"action":"disconnect"}`)))
	if w.Code != 200 || claude.usage.last.Checked != 0 || len(list()) != 1 {
		t.Fatal(w.Code, claude.usage.last)
	}
}

func TestZoneSettingTakesOnlyTimeZones(t *testing.T) {
	if got := zoneSetting("America/Argentina/Buenos_Aires"); got != "SetEnv TZ=America/Argentina/Buenos_Aires\n" {
		t.Fatal(got)
	}
	for _, bad := range []string{"", "Local", "Nowhere/City", "../../etc/passwd", "UTC\nPermitRootLogin yes", "UTC LD_PRELOAD=/x"} {
		if got := zoneSetting(bad); got != "" {
			t.Fatalf("%q gave %q", bad, got)
		}
	}
}
