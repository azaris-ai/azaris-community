package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *fakeClock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// Wednesday 2026-12-16 08:00:00 UTC
var schedT0 = time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)

type runRecorder struct {
	mu      sync.Mutex
	prompts []string
	block   chan struct{} // when non-nil, runs wait on it (or ctx)
	err     error
	calls   atomic.Int32
}

func (r *runRecorder) run(ctx context.Context, prompt string) (string, error) {
	r.calls.Add(1)
	r.mu.Lock()
	r.prompts = append(r.prompts, prompt)
	block, err := r.block, r.err
	r.mu.Unlock()
	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	if err != nil {
		return "", err
	}
	return "done: " + prompt, nil
}

func newTestScheduler(t *testing.T, dir, mode string, rec *runRecorder, clk *fakeClock) *scheduler {
	t.Helper()
	s, err := newSchedulerClock(context.Background(), dir, mode, rec.run, clk.now)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func schedPost(t *testing.T, s *scheduler, body any) (int, scheduleResponse, string) {
	t.Helper()
	var raw []byte
	switch b := body.(type) {
	case string:
		raw = []byte(b)
	default:
		raw, _ = json.Marshal(b)
	}
	rr := httptest.NewRecorder()
	s.ServeHTTP(rr, httptest.NewRequest(http.MethodPost, "/api/schedules", strings.NewReader(string(raw))))
	var resp scheduleResponse
	var e struct{ Error string }
	if rr.Code == 200 {
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
	} else {
		_ = json.Unmarshal(rr.Body.Bytes(), &e)
		if e.Error == "" {
			t.Fatalf("non-200 without {error}: %s", rr.Body)
		}
	}
	return rr.Code, resp, e.Error
}

func schedGet(t *testing.T, s *scheduler) scheduleResponse {
	t.Helper()
	rr := httptest.NewRecorder()
	s.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/api/schedules", nil))
	if rr.Code != 200 {
		t.Fatalf("GET %d %s", rr.Code, rr.Body)
	}
	var resp scheduleResponse
	if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	return resp
}

func schedWaitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func schedCreate(name, freq, at string) map[string]any {
	return map[string]any{"action": "create", "name": name, "prompt": "p-" + name, "frequency": freq, "at": at, "confirmLive": true}
}

func TestScheduleModesAndConstructor(t *testing.T) {
	rec := &runRecorder{}
	for _, c := range []struct{ dir, mode string }{{"", "managed"}, {"x", "replay"}, {"x", "external"}, {"", "bogus"}} {
		if _, err := newScheduler(context.Background(), c.dir, c.mode, rec.run); err == nil {
			t.Errorf("%+v: want error", c)
		}
	}
	clk := &fakeClock{t: schedT0}
	ext := newTestScheduler(t, "", "external", rec, clk)
	if got := schedGet(t, ext); got.Mode != "external" || len(got.Tasks) != 0 {
		t.Fatalf("external GET = %+v", got)
	}
	if code, _, _ := schedPost(t, ext, schedCreate("a", "daily", "2026-12-16T09:00:00Z")); code != 409 {
		t.Fatalf("external create = %d", code)
	}
}

func TestScheduleValidation(t *testing.T) {
	clk := &fakeClock{t: schedT0}
	s := newTestScheduler(t, t.TempDir(), "managed", &runRecorder{}, clk)
	cases := []struct {
		body any
		code int
	}{
		{`{"action":"create"`, 400},
		{`{"action":"create","bogus":1}`, 400},
		{`{"action":"pause","id":"x"} {}`, 400},
		{map[string]any{"action": "nope"}, 400},
		{schedCreate("a", "hourly", "2026-12-16T09:00:00Z"), 400},
		{schedCreate("a", "daily", "2026-12-16T09:00:00+01:00"), 400},
		{schedCreate("a", "daily", "tomorrow"), 400},
		{schedCreate("a", "once", "2026-12-16T07:00:00Z"), 400}, // past once
		{schedCreate("", "daily", "2026-12-16T09:00:00Z"), 400},
		{map[string]any{"action": "create", "name": "a\x00", "prompt": "p", "frequency": "daily", "at": "2026-12-16T09:00:00Z", "confirmLive": true}, 400},
		{map[string]any{"action": "create", "id": "x", "name": "a", "prompt": "p", "frequency": "daily", "at": "2026-12-16T09:00:00Z", "confirmLive": true}, 400},
		{map[string]any{"action": "pause", "id": "x", "name": "a"}, 400},
		{map[string]any{"action": "pause"}, 400},
		{map[string]any{"action": "pause", "id": "missing"}, 404},
		{map[string]any{"action": "update", "id": "missing", "confirmLive": true}, 400},
		{map[string]any{"action": "run", "id": "missing", "confirmLive": true}, 404},
	}
	for i, c := range cases {
		if code, _, msg := schedPost(t, s, c.body); code != c.code {
			t.Errorf("case %d: got %d (%s), want %d", i, code, msg, c.code)
		}
	}
	rr := httptest.NewRecorder()
	s.ServeHTTP(rr, httptest.NewRequest(http.MethodDelete, "/api/schedules", nil))
	if rr.Code != 405 {
		t.Fatalf("DELETE = %d", rr.Code)
	}
	if len(schedGet(t, s).Tasks) != 0 {
		t.Fatal("invalid requests created tasks")
	}
}

func TestScheduleCreateNextRunAndShape(t *testing.T) {
	clk := &fakeClock{t: schedT0}
	s := newTestScheduler(t, "", "replay", &runRecorder{}, clk)
	// daily at a past time today -> tomorrow at the same time
	code, resp, msg := schedPost(t, s, map[string]any{"action": "create", "name": "a", "prompt": "p", "frequency": "daily", "at": "2026-12-10T07:30:00Z"})
	if code != 200 {
		t.Fatal(code, msg)
	}
	task := resp.Tasks[0]
	if resp.Mode != "replay" || !task.Enabled || task.Running || task.NextRun == nil || *task.NextRun != "2026-12-17T07:30:00Z" || task.At != "2026-12-10T07:30:00Z" || task.Runs == nil {
		t.Fatalf("task = %+v", task)
	}
	// weekdays first slot on Saturday -> Monday
	_, resp, _ = schedPost(t, s, map[string]any{"action": "create", "name": "b", "prompt": "p", "frequency": "weekdays", "at": "2026-12-19T09:00:00Z"})
	if got := *resp.Tasks[1].NextRun; got != "2026-12-21T09:00:00Z" {
		t.Fatalf("weekdays next = %s", got)
	}
}

func TestNextScheduleSlot(t *testing.T) {
	at := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	fri := time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC) // Friday at the slot
	if got := (&scheduleTask{Frequency: "daily", At: at}).nextSlot(fri); !got.Equal(fri.AddDate(0, 0, 1)) {
		t.Fatalf("daily = %v", got)
	}
	if got := (&scheduleTask{Frequency: "weekdays", At: at}).nextSlot(fri); !got.Equal(fri.AddDate(0, 0, 3)) {
		t.Fatalf("weekdays = %v", got)
	}
	if got := (&scheduleTask{Frequency: "daily", At: at}).nextSlot(at.Add(-time.Hour)); !got.Equal(at) {
		t.Fatalf("before anchor = %v", got)
	}
}

func TestScheduleFiresOnceAndRecurringWithoutCatchUp(t *testing.T) {
	clk := &fakeClock{t: schedT0}
	rec := &runRecorder{}
	s := newTestScheduler(t, t.TempDir(), "managed", rec, clk)
	schedPost(t, s, schedCreate("once", "once", "2026-12-16T08:00:10Z"))
	schedPost(t, s, schedCreate("daily", "daily", "2026-12-16T08:00:20Z"))

	// Jump an hour ahead: each task runs exactly once.
	clk.add(time.Hour)
	s.kick()
	schedWaitFor(t, "both runs", func() bool {
		r := schedGet(t, s)
		return len(r.Tasks[0].Runs) == 1 && len(r.Tasks[1].Runs) == 1
	})
	time.Sleep(50 * time.Millisecond)
	s.kick()
	time.Sleep(50 * time.Millisecond)
	if n := rec.calls.Load(); n != 2 {
		t.Fatalf("calls = %d, want 2 (no catch-up)", n)
	}
	r := schedGet(t, s)
	once, daily := r.Tasks[0], r.Tasks[1]
	if once.Enabled || once.NextRun != nil || once.Runs[0].Status != "success" || once.Runs[0].Output != "done: p-once" {
		t.Fatalf("once = %+v", once)
	}
	if !daily.Enabled || *daily.NextRun != "2026-12-17T08:00:20Z" {
		t.Fatalf("daily = %+v", daily)
	}
	if _, err := time.Parse(time.RFC3339, daily.Runs[0].StartedAt); err != nil || !strings.HasSuffix(daily.Runs[0].FinishedAt, "Z") {
		t.Fatalf("timestamps = %+v", daily.Runs[0])
	}
}

func TestSchedulePauseResumeExpired(t *testing.T) {
	clk := &fakeClock{t: schedT0}
	rec := &runRecorder{}
	s := newTestScheduler(t, "", "replay", rec, clk)
	_, r, _ := schedPost(t, s, map[string]any{"action": "create", "name": "a", "prompt": "p", "frequency": "once", "at": "2026-12-16T09:00:00Z"})
	id := r.Tasks[0].ID
	_, r, _ = schedPost(t, s, map[string]any{"action": "pause", "id": id})
	if r.Tasks[0].Enabled || r.Tasks[0].NextRun != nil {
		t.Fatalf("paused = %+v", r.Tasks[0])
	}
	clk.add(2 * time.Hour)
	s.kick()
	time.Sleep(50 * time.Millisecond)
	if rec.calls.Load() != 0 {
		t.Fatal("paused task ran")
	}
	if code, _, msg := schedPost(t, s, map[string]any{"action": "resume", "id": id}); code != 400 || !strings.Contains(msg, "passed") {
		t.Fatalf("resume expired = %d %s", code, msg)
	}
	schedPost(t, s, map[string]any{"action": "update", "id": id, "at": "2026-12-17T09:00:00Z"})
	_, r, _ = schedPost(t, s, map[string]any{"action": "resume", "id": id})
	if !r.Tasks[0].Enabled || *r.Tasks[0].NextRun != "2026-12-17T09:00:00Z" {
		t.Fatalf("resumed = %+v", r.Tasks[0])
	}
}

func TestScheduleRunNowSideBySideAndDelete(t *testing.T) {
	clk := &fakeClock{t: schedT0}
	rec := &runRecorder{block: make(chan struct{})}
	s := newTestScheduler(t, t.TempDir(), "managed", rec, clk)
	_, r, _ := schedPost(t, s, schedCreate("a", "daily", "2026-12-16T12:00:00Z"))
	schedPost(t, s, schedCreate("b", "daily", "2026-12-16T12:00:00Z"))
	a := r.Tasks[0].ID
	_, r, _ = schedPost(t, s, map[string]any{"action": "pause", "id": a})
	// Run now works for paused tasks and returns before the run finishes.
	code, r, msg := schedPost(t, s, map[string]any{"action": "run", "id": a, "confirmLive": true})
	if code != 200 || !r.Tasks[0].Running {
		t.Fatalf("run = %d %s %+v", code, msg, r.Tasks)
	}
	b := r.Tasks[1].ID
	if code, _, _ := schedPost(t, s, map[string]any{"action": "run", "id": a}); code != 409 {
		t.Fatalf("one routine overlapped itself: %d", code)
	}
	if code, r, _ := schedPost(t, s, map[string]any{"action": "run", "id": b}); code != 200 || !r.Tasks[0].Running || !r.Tasks[1].Running {
		t.Fatalf("two routines did not run side by side: %d", code)
	}
	close(rec.block)
	schedWaitFor(t, "run done", func() bool {
		r := schedGet(t, s)
		return !r.Tasks[0].Running && len(r.Tasks[0].Runs) == 1 && !r.Tasks[1].Running
	})
	if r := schedGet(t, s); r.Tasks[0].Enabled || r.Tasks[0].Runs[0].Status != "success" {
		t.Fatalf("after run = %+v", r.Tasks[0])
	}

	// Deleting a running task cancels it and drops its result.
	rec.mu.Lock()
	rec.block = make(chan struct{})
	rec.mu.Unlock()
	schedPost(t, s, map[string]any{"action": "run", "id": b, "confirmLive": true})
	_, r, _ = schedPost(t, s, map[string]any{"action": "delete", "id": b})
	if len(r.Tasks) != 1 {
		t.Fatalf("after delete = %+v", r.Tasks)
	}
	schedWaitFor(t, "idle", func() bool { s.mu.Lock(); defer s.mu.Unlock(); return len(s.active) == 0 })
}

func TestScheduleFailedRunAndHistoryBound(t *testing.T) {
	clk := &fakeClock{t: schedT0}
	rec := &runRecorder{err: errors.New("provider said no")}
	s := newTestScheduler(t, "", "replay", rec, clk)
	_, r, _ := schedPost(t, s, map[string]any{"action": "create", "name": "a", "prompt": "p", "frequency": "daily", "at": "2026-12-17T12:00:00Z"})
	id := r.Tasks[0].ID
	for i := 0; i < scheduleMaxRuns+3; i++ {
		schedPost(t, s, map[string]any{"action": "run", "id": id})
		schedWaitFor(t, "run", func() bool {
			r := schedGet(t, s)
			return !r.Tasks[0].Running && len(r.Tasks[0].Runs) == min(i+1, scheduleMaxRuns)
		})
		clk.add(time.Second)
	}
	runs := schedGet(t, s).Tasks[0].Runs
	if len(runs) != scheduleMaxRuns || runs[0].Status != "failed" || runs[0].Output != "provider said no" || runs[0].StartedAt <= runs[1].StartedAt {
		t.Fatalf("runs = %+v", runs[:2])
	}
}

func TestSchedulePersistsAndRecoversInterruptedRun(t *testing.T) {
	dir := t.TempDir()
	clk := &fakeClock{t: schedT0}
	rec := &runRecorder{block: make(chan struct{})}
	s, err := newSchedulerClock(context.Background(), dir, "managed", rec.run, clk.now)
	if err != nil {
		t.Fatal(err)
	}
	_, r, _ := schedPost(t, s, schedCreate("a", "daily", "2026-12-16T08:00:05Z"))
	schedPost(t, s, schedCreate("b", "once", "2026-12-16T09:00:00Z"))
	id := r.Tasks[0].ID
	clk.add(10 * time.Second)
	s.kick()
	schedWaitFor(t, "running", func() bool { return schedGet(t, s).Tasks[0].Running })

	path := filepath.Join(dir, "azaris", scheduleFile)
	fi, err := os.Stat(path)
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("file mode = %v %v", fi, err)
	}
	// Simulate a crash: copy the on-disk state while the run is in flight.
	crashed, _ := os.ReadFile(path)
	s.Close()
	if got := schedGet(t, s).Tasks[0]; got.Runs[0].Status != "failed" || !strings.Contains(got.Runs[0].Output, "Interrupted") {
		t.Fatalf("closed run = %+v", got)
	}
	if code, _, _ := schedPost(t, s, map[string]any{"action": "pause", "id": id}); code != 503 {
		t.Fatalf("post after close = %d", code)
	}
	if err := os.WriteFile(path, crashed, 0o600); err != nil {
		t.Fatal(err)
	}

	// Restart three hours later: the interrupted slot is recorded, not rerun;
	// the one-time task is caught up; the daily task skips to its next slot.
	clk.add(3 * time.Hour)
	rec2 := &runRecorder{}
	s2 := newTestScheduler(t, dir, "managed", rec2, clk)
	schedWaitFor(t, "the missed run", func() bool { return len(schedGet(t, s2).Tasks[1].Runs) == 1 })
	if rec2.calls.Load() != 1 || rec2.prompts[0] != "p-b" {
		t.Fatal("restart ran the wrong tasks", rec2.prompts)
	}
	r2 := schedGet(t, s2)
	a, b := r2.Tasks[0], r2.Tasks[1]
	if a.ID != id || a.Running || len(a.Runs) != 1 || a.Runs[0].Status != "failed" || *a.NextRun != "2026-12-17T08:00:05Z" {
		t.Fatalf("a = %+v", a)
	}
	if b.Enabled || b.NextRun != nil {
		t.Fatalf("b = %+v", b)
	}
}

func TestScheduleCorruptFile(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "azaris"), 0o700)
	for _, input := range []string{
		`{"version":1,"tasks":[{"id":"x","frequency":"hourly"}]}`,
		`{"version":1,"tasks":[{"id":"x","frequency":"daily","enabled":true}]}`,
		`{"version":1,"tasks":[]} {}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, "azaris", scheduleFile), []byte(input), 0o600); err != nil {
			t.Fatal(err)
		}
		if s, err := newScheduler(context.Background(), dir, "managed", (&runRecorder{}).run); err == nil {
			s.Close()
			t.Fatal("want error for corrupt file")
		}
	}
}

func TestScheduleCloseCancelsRun(t *testing.T) {
	clk := &fakeClock{t: schedT0}
	rec := &runRecorder{block: make(chan struct{})}
	s, _ := newSchedulerClock(context.Background(), "", "replay", rec.run, clk.now)
	_, r, _ := schedPost(t, s, map[string]any{"action": "create", "name": "a", "prompt": "p", "frequency": "daily", "at": "2026-12-17T12:00:00Z"})
	schedPost(t, s, map[string]any{"action": "run", "id": r.Tasks[0].ID})
	done := make(chan struct{})
	go func() { s.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Close did not return")
	}
	s.Close() // idempotent
}
