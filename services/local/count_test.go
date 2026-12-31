package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func testCounter(t *testing.T, status *int) (*counter, *[]string, *time.Time) {
	t.Helper()
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		got = append(got, string(raw))
		w.WriteHeader(*status)
	}))
	t.Cleanup(srv.Close)
	now := time.Date(2026, 12, 30, 9, 0, 0, 0, time.UTC) // a Wednesday
	c := &counter{url: srv.URL, client: srv.Client(), now: func() time.Time { return now }, system: "mac", app: true, path: filepath.Join(tempDir(t), countFile)}
	return c, &got, &now
}

func TestCountSaysOnceADayThatAWorkspaceIsInUse(t *testing.T) {
	status := http.StatusNoContent
	c, got, now := testCounter(t, &status)
	send := func() { t.Helper(); _ = c.send(context.Background()) }
	send()
	if len(*got) != 0 {
		t.Fatalf("sent before the owner saw that it exists: %v", *got)
	}
	if err := c.change(func(s *countState) { s.Shown = true }); err != nil {
		t.Fatal(err)
	}
	status = http.StatusBadGateway
	send() // failed, so it is still due
	status = http.StatusNoContent
	send()
	send() // the same day
	*now = now.AddDate(0, 0, 1)
	send() // the same week and month
	*now = now.AddDate(0, 0, 1)
	send() // the same week, another month and year
	*now = now.AddDate(0, 0, 3)
	send() // Monday
	*now = now.AddDate(0, 0, -2)
	send() // the clock was set back
	first := `{"version":"` + version + `","system":"mac","app":true,"week":true,"month":true,"new":true}`
	then := func(week, month string) string {
		return `{"version":"` + version + `","system":"mac","app":true,"week":` + week + `,"month":` + month + `,"new":false}`
	}
	if want := []string{first, first, then("false", "false"), then("false", "true"), then("true", "false")}; !slices.Equal(*got, want) {
		t.Fatalf("sent %v\nwant %v", *got, want)
	}
	raw, _ := os.ReadFile(c.path)
	if string(raw) != `{"shown":true,"last":"2027-01-04"}` {
		t.Fatalf("saved %s", raw)
	}
}

func TestCountStaysOff(t *testing.T) {
	status := http.StatusNoContent
	c, got, _ := testCounter(t, &status)
	s := &server{agents: &agentRegistry{}}
	post := func(body string) countView {
		t.Helper()
		w := httptest.NewRecorder()
		s.handleCount(w, httptest.NewRequest(http.MethodPost, "/api/count", strings.NewReader(body)))
		var v countView
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &v) != nil {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		return v
	}
	if v := post(`{"shown":true}`); v.Available || v.On {
		t.Fatalf("a workspace that isn't counted: %+v", v)
	}
	s.agents.count.path, s.agents.count.now = c.path, c.now
	s.agents.count.url, s.agents.count.client = c.url, c.client
	send := func() { t.Helper(); _ = s.agents.count.send(context.Background()) }
	if v := post(`{"shown":true,"on":false}`); !v.Available || v.On || !v.Shown {
		t.Fatalf("off: %+v", v)
	}
	send()
	if v := post(`{"on":true}`); !v.On {
		t.Fatalf("on: %+v", v)
	}
	s.agents.count.never = true
	if v := post(`{}`); v.On || !v.Never {
		t.Fatalf("DO_NOT_TRACK: %+v", v)
	}
	send()
	if len(*got) != 0 {
		t.Fatalf("sent while off: %v", *got)
	}
	s.agents.count.never = false
	send()
	if len(*got) != 1 {
		t.Fatalf("back on: %v", *got)
	}
}

func TestCountSystem(t *testing.T) {
	for host, want := range map[string]string{"app-darwin": "mac app", "Darwin": "mac", "app-win32": "windows app", "MINGW64_NT-10.0": "windows", "app-linux": "linux app", "Linux": "linux", "": "other", "someone's laptop": "other"} {
		system, app := countSystem(host)
		if app {
			system += " app"
		}
		if system != want {
			t.Errorf("%q = %q, want %q", host, system, want)
		}
	}
}

func TestCountGivesTheReleaseForANightly(t *testing.T) {
	for version, want := range map[string]string{"0.9.0": "0.9.0", "0.9.0-nightly.41": "0.9.0"} {
		if got := countedVersion(version); got != want {
			t.Errorf("%s counts as %s, want %s", version, got, want)
		}
	}
}
