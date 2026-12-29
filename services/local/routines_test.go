package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestScheduleText(t *testing.T) {
	loc, _ := time.LoadLocation("America/New_York")
	now := time.Date(2027, 3, 12, 15, 0, 0, 0, time.UTC) // Friday, 10:00 there
	for _, c := range []struct {
		text, says string
		want       []string
	}{
		{"every 30m", "every 30m", []string{"2027-03-12T15:30:00Z", "2027-03-12T16:00:00Z"}},
		{"Every 2 hours", "every 2h", []string{"2027-03-12T17:00:00Z", "2027-03-12T19:00:00Z"}},
		{"every day", "every 1d", []string{"2027-03-13T15:00:00Z"}},
		{"in 2h", "2027-03-12T12:00", []string{"2027-03-12T17:00:00Z"}},
		{"2027-07-04 09:30", "2027-07-04T09:30", []string{"2027-07-04T13:30:00Z"}},
		// The clocks go forward on Sunday the 14th.
		{"0 9 * * *", "0 9 * * *", []string{"2027-03-13T14:00:00Z", "2027-03-14T13:00:00Z"}},
		{"30 2 * * *", "30 2 * * *", []string{"2027-03-13T07:30:00Z", "2027-03-15T06:30:00Z"}},
		{"0 8 * * mon-fri", "0 8 * * mon-fri", []string{"2027-03-15T12:00:00Z", "2027-03-16T12:00:00Z"}},
		{"*/20 9-10 * * 1", "*/20 9-10 * * 1", []string{"2027-03-15T13:00:00Z", "2027-03-15T13:20:00Z"}},
		{"0 9 L * *", "0 9 l * *", []string{"2027-03-31T13:00:00Z", "2027-04-30T13:00:00Z"}},
		{"0 9 13 * fri", "0 9 13 * fri", []string{"2027-03-13T14:00:00Z", "2027-03-19T13:00:00Z"}},
		{"0 8 * * *; 30 17 * * 5", "0 8 * * *; 30 17 * * 5", []string{"2027-03-12T22:30:00Z", "2027-03-13T13:00:00Z"}},
		// They go back on November 7: 1:00 to 2:00 comes twice.
		{"0 0 6 11 *; */30 * 7 11 *", "0 0 6 11 *; */30 * 7 11 *", []string{"2027-11-06T04:00:00Z", "2027-11-07T04:00:00Z", "2027-11-07T04:30:00Z",
			"2027-11-07T05:00:00Z", "2027-11-07T05:30:00Z", "2027-11-07T06:00:00Z", "2027-11-07T06:30:00Z", "2027-11-07T07:00:00Z"}},
		{"0 0 6 11 *; 30 1 7,8 11 *", "0 0 6 11 *; 30 1 7,8 11 *", []string{"2027-11-06T04:00:00Z", "2027-11-07T05:30:00Z", "2027-11-08T06:30:00Z"}},
		{"0 0 29 2 *", "0 0 29 2 *", []string{"2028-02-29T05:00:00Z", "2032-02-29T05:00:00Z"}},
	} {
		timing, err := parseScheduleText(c.text, now, loc)
		if err != nil {
			t.Errorf("%s: %v", c.text, err)
			continue
		}
		task := scheduleTask{Frequency: timing.frequency, At: timing.at, Every: timing.every, Cron: timing.cron, TimeZone: "America/New_York"}
		if err := task.validateOptions("managed"); err != nil {
			t.Errorf("%s: %v", c.text, err)
		}
		if got := task.scheduleText(); got != c.says {
			t.Errorf("%s reads %q", c.text, got)
		}
		at, _ := task.firstRun(now)
		for _, want := range c.want {
			if isoUTC(at) != want {
				t.Errorf("%s: %s, want %s", c.text, isoUTC(at), want)
			}
			if task.Frequency != scheduleFreqOnce {
				at = task.nextSlot(at)
			}
		}
	}
	for _, bad := range []string{"", "often", "every", "every 0m", "0 25 * * *", "0 9 * *", "0 9 5-2 * *", "*/0 * * * *", "0 9 * * 8", "2027-03-14T02:30", strings.Repeat("0 0 * * *;", 6) + "0 0 * * *"} {
		if got, err := parseScheduleText(bad, now, loc); err == nil {
			t.Errorf("%q was read as %+v", bad, got)
		}
	}
	if (&scheduleTask{Frequency: scheduleFreqCron, Cron: "0 0 30 2 *", At: now}).validateOptions("managed") == nil {
		t.Error("a schedule that never runs was accepted")
	}
}

// Every older way to say when is still shown as text that means the same.
func TestOldSchedulesAsText(t *testing.T) {
	at := time.Date(2027, 1, 31, 9, 5, 0, 0, time.UTC)
	for _, task := range []scheduleTask{
		{Frequency: "daily", At: at}, {Frequency: "daily", At: at, SecondTime: "17:30"}, {Frequency: "weekdays", At: at},
		{Frequency: "weekly", At: at}, {Frequency: "weekly", At: at, Days: []int{1, 4}}, {Frequency: "monthly", At: at},
	} {
		timing, err := parseScheduleText(task.scheduleText(), at.Add(-time.Second), time.UTC)
		if err != nil {
			t.Fatal(task.scheduleText(), err)
		}
		same := scheduleTask{Frequency: timing.frequency, Cron: timing.cron, At: timing.at}
		was, is := at.Add(-time.Second), at.Add(-time.Second)
		for range 40 {
			if was, is = task.nextSlot(was), same.nextSlot(is); !was.Equal(is) {
				t.Fatalf("%s: %s became %s", task.scheduleText(), was, is)
			}
		}
	}
}

// The machine was off: a run that is still useful happens now, one that is
// too late is reported.
func TestMissedRuns(t *testing.T) {
	for _, c := range []struct {
		schedule string
		off      time.Duration
		runs     bool
	}{
		{"0 9 * * *", 5 * time.Hour, true},
		{"0 9 * * *", 20 * time.Hour, false},
		{"0 9 * * *", 51 * time.Hour, true}, // the second morning's is only two hours late
		{"every 1h", 100 * time.Minute, false},
		{"2026-12-16T09:00", 3 * time.Hour, true},
		{"2026-12-16T09:00", 72 * time.Hour, false},
	} {
		dir, clk, rec := t.TempDir(), &fakeClock{t: schedT0}, &runRecorder{}
		s := newTestScheduler(t, dir, "managed", rec, clk)
		if code, _, msg := schedPost(t, s, map[string]any{"action": "create", "name": "a", "prompt": "p", "schedule": c.schedule, "timeZone": "UTC"}); code != 200 {
			t.Fatal(msg)
		}
		s.Close()
		clk.add(c.off)
		s = newTestScheduler(t, dir, "managed", rec, clk)
		schedWaitFor(t, c.schedule, func() bool { return len(schedGet(t, s).Tasks[0].Runs) == 1 })
		run := schedGet(t, s).Tasks[0].Runs[0]
		if ran := run.Status == "success"; ran != c.runs || (!ran && run.Status != runMissed) || int(rec.calls.Load()) != map[bool]int{true: 1}[ran] {
			t.Errorf("%s after %s: %+v", c.schedule, c.off, run)
		}
	}
}

// The computer slept with the app open: the same rule, without a restart.
func TestRunsMissedAsleep(t *testing.T) {
	for _, c := range []struct {
		schedule string
		asleep   time.Duration
		status   string
		next     string
	}{
		{"0 9 * * *", 5 * time.Hour, "success", "2026-12-17T09:00:00Z"},
		{"0 9 * * *", 24*time.Hour - 5*time.Minute, runMissed, "2026-12-17T09:00:00Z"},
		{"2026-12-16T09:00", 3 * time.Hour, "success", ""},
		{"2026-12-16T09:00", 72 * time.Hour, runMissed, ""},
	} {
		clk, rec := &fakeClock{t: schedT0}, &runRecorder{}
		s := newTestScheduler(t, t.TempDir(), "managed", rec, clk)
		if code, _, msg := schedPost(t, s, map[string]any{"action": "create", "name": "a", "prompt": "p", "schedule": c.schedule, "timeZone": "UTC"}); code != 200 {
			t.Fatal(msg)
		}
		clk.add(c.asleep)
		s.kick()
		schedWaitFor(t, c.schedule, func() bool { return len(schedGet(t, s).Tasks[0].Runs) == 1 })
		time.Sleep(20 * time.Millisecond)
		task, next := schedGet(t, s).Tasks[0], ""
		if task.NextRun != nil {
			next = *task.NextRun
		}
		if len(task.Runs) != 1 || task.Runs[0].Status != c.status || next != c.next || (c.status == runMissed) != (rec.calls.Load() == 0) {
			t.Errorf("%s asleep %s: %+v next %s", c.schedule, c.asleep, task.Runs, next)
		}
	}
}

func TestOneTimeRoutines(t *testing.T) {
	clk, rec := &fakeClock{t: schedT0}, &runRecorder{}
	s := newTestScheduler(t, t.TempDir(), "managed", rec, clk)
	post := func(body map[string]any) scheduleTaskJSON {
		t.Helper()
		code, r, msg := schedPost(t, s, body)
		if code != 200 {
			t.Fatal(msg)
		}
		return r.Tasks[0]
	}
	ran := func(n int) scheduleTaskJSON {
		t.Helper()
		schedWaitFor(t, "the run", func() bool { r := schedGet(t, s).Tasks[0]; return len(r.Runs) == n && !r.Running })
		return schedGet(t, s).Tasks[0]
	}
	task := post(map[string]any{"action": "create", "name": "a", "prompt": "p", "schedule": "2026-12-16T09:00", "timeZone": "UTC",
		"check": map[string]any{"kind": checkMonitorURL, "target": "https://example.com"}})
	time.Sleep(30 * time.Millisecond)
	if rec.calls.Load() != 0 || !task.Enabled || task.NextRun == nil {
		t.Fatalf("the check didn't wait for its time: %+v", task)
	}
	// Trying it out doesn't use up its own run.
	post(map[string]any{"action": "run", "id": task.ID})
	if task = ran(1); !task.Enabled || *task.NextRun != "2026-12-16T09:00:00Z" {
		t.Fatalf("%+v", task)
	}
	clk.add(time.Hour)
	s.kick()
	if task = ran(2); task.Enabled || task.NextRun != nil {
		t.Fatalf("%+v", task)
	}
	// A new time starts it again. Another change doesn't.
	if task = post(map[string]any{"action": "update", "id": task.ID, "name": "b"}); task.Enabled {
		t.Fatal("a new name started it")
	}
	if task = post(map[string]any{"action": "update", "id": task.ID, "schedule": "2026-12-20T17:00"}); !task.Enabled || *task.NextRun != "2026-12-20T17:00:00Z" {
		t.Fatalf("%+v", task)
	}
	post(map[string]any{"action": "pause", "id": task.ID})
	if task = post(map[string]any{"action": "update", "id": task.ID, "schedule": "2026-12-21T17:00"}); task.Enabled {
		t.Fatal("a new time started a paused routine")
	}
}

func TestRoutineResultsGoToUpdates(t *testing.T) {
	replies := make(chan string, 4)
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		if strings.Contains(prompt, "fail") {
			return evError("The model is out of credits.")
		}
		emit(<-replies)
		return evDone
	}))
	if err := s.startRoutines(t.Context(), t.TempDir(), "managed"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.workspace.routines.Close)
	run := func(body map[string]any) scheduleRunJSON {
		t.Helper()
		body["action"], body["name"], body["schedule"] = "create", "Brief", "every 1d"
		if got := request(s, "", "schedules", body); got.Code != 200 {
			t.Fatal(got.Body)
		}
		tasks := s.workspace.routines.tasksNow()
		id := tasks[len(tasks)-1].ID
		request(s, "", "schedules", map[string]any{"action": "run", "id": id})
		var last scheduleRunJSON
		schedWaitFor(t, "the run", func() bool {
			for _, task := range s.workspace.routines.tasksNow() {
				if task.ID == id && len(task.Runs) == 1 {
					last = task.Runs[0]
				}
			}
			return last.Status != ""
		})
		return last
	}
	long := strings.Repeat("a", 30000)
	replies <- long
	if got := run(map[string]any{"prompt": "x"}); got.Outcome != runFound || got.ChatID == "" {
		t.Fatalf("%+v", got)
	}
	// The owner may carry a run on. It is still a run on the Activity page.
	runChat := s.chats.store.list()[0].ID
	if d := openChat(t, s, "", runChat); d.Chat.Source != "routine" {
		t.Fatal(d.Chat.Source)
	}
	replies <- "more"
	say(t, s, runChat, "Tell me more")
	if d := settled(t, s, "", runChat); d.Chat.Source != "web" || len(d.Messages) != 4 {
		t.Fatalf("%+v", d.Chat)
	}
	if rows, _ := s.allSessions(t.Context()); len(rows) != 1 || rows[0].Source != "routine" || rows[0].Routine != "Brief" {
		t.Fatalf("%+v", rows)
	}
	list := s.updates.list()
	if len(list) != 1 || list[0].Text != long || list[0].Kind != updateRoutine || list[0].Title != "Brief" || list[0].Read {
		t.Fatalf("the result was cut or lost: %d updates", len(list))
	}
	replies <- "[SILENT]"
	if got := run(map[string]any{"prompt": "x"}); got.Outcome != runNothing {
		t.Fatalf("%+v", got)
	}
	replies <- "quiet"
	run(map[string]any{"prompt": "x", "noUpdates": true})
	if got := run(map[string]any{"prompt": "fail"}); got.Status != "failed" || got.Output == "" {
		t.Fatalf("%+v", got)
	}
	if len(s.updates.list()) != 1 {
		t.Fatal("silent, private and failed runs are not updates")
	}
	if got := s.agents.views()[0].agentSignals; got != (agentSignals{Updates: 1, RoutineFailed: true}) {
		t.Fatalf("%+v", got)
	}
	// A routine that ran once is off, and its failure shows for a day.
	book := s.workspace.routines
	for ago, want := range map[time.Duration]bool{time.Hour: true, 25 * time.Hour: false} {
		book.mu.Lock()
		for _, task := range book.tasks {
			task.Enabled, task.Frequency = false, "once"
			for i := range task.Runs {
				task.Runs[i].FinishedAt = time.Now().Add(-ago)
			}
		}
		book.mu.Unlock()
		if s.routineFailing() != want {
			t.Fatalf("a one-time failure %v ago", ago)
		}
	}

	// Deleting the routine leaves its results alone.
	request(s, "", "schedules", map[string]any{"action": "delete", "id": list[0].Routine})
	if len(s.updates.list()) != 1 {
		t.Fatal("the update went with its routine")
	}
	// Answering an update opens a chat that starts with it, always the same one.
	first := into[map[string]string](t, request(s, "", "updates", map[string]any{"id": list[0].ID, "reply": true}), 200)["chat"]
	again := into[map[string]string](t, request(s, "", "updates", map[string]any{"id": list[0].ID, "reply": true}), 200)["chat"]
	if first == "" || first != again || !s.updates.list()[0].Read {
		t.Fatal(first, again)
	}
	msgs, _, err := s.chats.store.page(first, "", 10)
	if err != nil || len(msgs) != 1 || msgs[0].Role != "assistant" || msgs[0].Text != long {
		t.Fatal(err, len(msgs))
	}
}

// Results from before Updates kept its own copy are still there, as read.
func TestOldResultsMoveToUpdates(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "azaris"), 0o700); err != nil {
		t.Fatal(err)
	}
	old := `{"version":1,"tasks":[{"id":"r1","name":"Brief","prompt":"p","frequency":"daily","at":"2099-01-01T09:00:00Z","delivery":"telegram","pairingID":"` + strings.Repeat("a", 32) + `","enabled":true,"nextRun":"2099-01-01T09:00:00Z","runs":[
		{"startedAt":"2026-01-02T09:00:00Z","finishedAt":"2026-01-02T09:01:00Z","status":"success","output":"two","chatId":"c2"},
		{"startedAt":"2026-01-01T09:00:00Z","finishedAt":"2026-01-01T09:01:00Z","status":"failed","output":"no"}]}]}`
	if err := os.WriteFile(filepath.Join(dir, "azaris", scheduleFile), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	s := chatServer(t, t.TempDir(), held(nil))
	for range 2 { // the second start must not bring back what was cleared
		s.workspace = defaultWorkspace("managed")
		if err := s.startRoutines(t.Context(), dir, "managed"); err != nil {
			t.Fatal(err)
		}
		task := s.workspace.routines.tasksNow()[0]
		s.workspace.routines.Close()
		if task.Delivery != "telegram" || task.PairingID == "" || task.Total != 2 || task.Schedule != "0 9 * * *" {
			t.Fatalf("%+v", task)
		}
		if list := s.updates.list(); len(list) == 1 {
			if list[0].Text != "two" || !list[0].Read || list[0].Chat != "c2" {
				t.Fatalf("%+v", list)
			}
			request(s, "", "updates", map[string]any{"delete": true})
		} else if len(list) != 0 {
			t.Fatalf("%+v", list)
		}
	}
	if len(s.updates.list()) != 0 {
		t.Fatal("a cleared result came back")
	}
}

func TestRoutineChecks(t *testing.T) {
	var asked []string
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		asked = append(asked, prompt)
		emit("news")
		return evDone
	}))
	out := ""
	s.workspace.onComputer = func(_ context.Context, command string) (string, error) { return out, nil }
	var seen *string
	run := func(kind, prints string) (string, string) {
		t.Helper()
		out = prints
		r := &routineRun{outcome: runFound, task: scheduleTask{ID: "r", Prompt: "Look", Name: "Watch", Seen: seen, Check: &routineCheck{Kind: kind, Target: map[bool]string{true: "https://example.com/a", false: "watch.py"}[kind == checkMonitorURL]}}}
		result, err := s.runRoutine(context.WithValue(t.Context(), routineKey{}, r), r.task.Prompt)
		if err != nil {
			t.Fatal(err)
		}
		if r.seen != nil {
			seen = r.seen
		}
		return r.outcome, result
	}
	for _, c := range []struct {
		kind, prints, outcome, result string
		asks                          int
	}{
		{checkScript, "", runSkipped, "", 0},
		{checkScript, "3 rows\n{\"wakeAgent\": false}", runSkipped, "", 0},
		{checkScript, "3 rows", runFound, "news", 1},
		{checkScriptOnly, "Disk is full", runFound, "Disk is full", 0},
		{checkMonitorURL, "<p>Price <b>$5</b></p><script>1</script>", runFound, "news", 1},
		{checkMonitorURL, "<p>Price <b>$5</b></p><script>2</script>", runSkipped, "", 0},
		{checkMonitorURL, "<p>Price <b>$4</b></p>", runFound, "news", 1},
	} {
		asked = nil
		if outcome, result := run(c.kind, c.prints); outcome != c.outcome || result != c.result || len(asked) != c.asks {
			t.Errorf("%s %q: %s %q, asked %d times", c.kind, c.prints, outcome, result, len(asked))
		}
	}
	if len(asked) != 1 || !strings.Contains(asked[0], "New:\nPrice $4") || !strings.Contains(asked[0], "Gone:\nPrice $5") {
		t.Fatal(asked)
	}
	for _, bad := range []routineCheck{{checkScript, "../x"}, {checkScript, "-rf"}, {checkScript, "a b"}, {checkMonitorURL, "file:///etc/passwd"}, {checkMonitorURL, "https://a:b@example.com"}, {"other", "x"}} {
		if bad.validate() == nil {
			t.Errorf("%+v was accepted", bad)
		}
	}
	if got := (routineCheck{checkMonitorURL, "https://example.com/?q=it's;id"}).command(); !strings.HasSuffix(got, `-- 'https://example.com/?q=it'\''s;id'`) || !strings.Contains(got, " --globoff ") {
		t.Fatal(got)
	}
}

func TestRoutineDraft(t *testing.T) {
	reply, during := "", func() {}
	s := chatServer(t, t.TempDir(), scripted(func(_ context.Context, _, _ string, stream *activityStream, emit func(string) error) event {
		if !stream.background || stream.instructions == "" {
			t.Error("the draft turn is not told what it is")
		}
		emit("Let me see. ")
		stream.tool("1", "read_file", "x")
		during()
		emit(reply)
		return evDone
	}))
	if err := s.startRoutines(t.Context(), t.TempDir(), "managed"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.workspace.routines.Close)
	ask := func() draftAnswer {
		t.Helper()
		return into[draftAnswer](t, request(s, "", "routines/draft", map[string]any{"text": "tell me the news", "timeZone": "Europe/Paris"}), 200)
	}
	good := map[string]any{"name": "Morning  news", "schedule": "0 8 * * 1-5", "when": "Weekdays at 8", "summary": "I read the news.", "prompt": "Read the news.", "channel": "telegram", "check": nil}
	raw, _ := json.Marshal(good)
	reply = "Here it is:\n```json\n" + string(raw) + "\n```"
	got := ask()
	if got.Draft == nil || got.Draft.Name != "Morning news" || got.Draft.Channel != "" || got.Draft.TimeZone != "Europe/Paris" || got.ID == "" {
		t.Fatalf("%+v", got)
	}
	if len(s.workspace.routines.tasksNow()) != 0 || len(s.chats.store.list()) != 0 {
		t.Fatal("drafting made something")
	}
	if !strings.Contains(got.Draft.Needs, "Telegram isn't connected") {
		t.Fatal("a channel was dropped without a word")
	}
	good["check"] = map[string]any{"kind": "none", "target": ""}
	raw, _ = json.Marshal(good)
	if reply = string(raw); ask().Draft == nil {
		t.Fatal("an empty check spoiled the draft")
	}
	for _, never := range []string{"2020-01-01T09:00", "0 0 30 2 *"} {
		good["schedule"] = never
		raw, _ = json.Marshal(good)
		if reply = string(raw); !strings.Contains(ask().Error, "passed or never comes") {
			t.Fatalf("%s was offered", never)
		}
	}
	reply = `{"question": "Which page?"}`
	if got = ask(); got.Question != "Which page?" {
		t.Fatalf("%+v", got)
	}
	good["schedule"] = "sometimes"
	raw, _ = json.Marshal(good)
	for _, reply = range []string{"I'd love to.", string(raw)} {
		if got = ask(); got.Error == "" || got.Reply != reply || got.Draft != nil {
			t.Fatalf("%+v", got)
		}
	}
	during = func() {
		must(t, s, "create_routine", map[string]any{"name": "News", "prompt": "Read", "schedule": "0 8 * * *"})
	}
	if got = ask(); got.Created["name"] != "News" {
		t.Fatalf("%+v", got)
	}
}

func TestSessions(t *testing.T) {
	var known string
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("no key")
		}
		switch r.URL.Path {
		case "/api/sessions":
			writeJSON(w, 200, map[string]any{"has_more": false, "data": []map[string]any{
				{"id": known, "source": "api_server", "model": "m", "title": "other", "started_at": 1000.5, "last_active": 2000.0, "message_count": 4, "input_tokens": 10, "output_tokens": 5, "estimated_cost_usd": 0.02},
				{"id": "child", "source": "api_server", "title": "Look it up", "started_at": 1500.0, "parent_session_id": known, "input_tokens": 7},
				{"id": "cli-1", "source": "cli", "preview": "hello there", "started_at": 500.0},
				{"id": draftSession + "a", "source": "api_server", "started_at": 400.0},
			}})
		case "/api/sessions/child/messages":
			writeJSON(w, 200, map[string]any{"data": []map[string]any{{"id": 1, "role": "user", "content": "find it", "timestamp": 1500.0}, {"id": 2, "role": "tool", "tool_name": "read_file", "content": []map[string]any{{"type": "text", "text": "found"}}}}})
		case "/api/sessions/" + known:
			writeJSON(w, 200, map[string]any{"object": "hermes.session", "session": map[string]any{"id": known, "input_tokens": 10, "output_tokens": 5}})
		default:
			w.WriteHeader(404)
		}
	}))
	defer gateway.Close()
	s := chatServer(t, t.TempDir(), replayBackend{})
	if err := s.chats.openWith(newUUID(), "Rent", "Paid."); err != nil {
		t.Fatal(err)
	}
	known = s.chats.store.list()[0].ID
	type page struct {
		Sessions []agentSession `json:"sessions"`
		Counted  bool           `json:"counted"`
	}
	if got := into[page](t, request(s, "", "sessions", nil), 200); got.Counted || len(got.Sessions) != 1 || got.Sessions[0].Title != "Rent" {
		t.Fatalf("%+v", got)
	}
	base, _ := url.Parse(gateway.URL)
	s.backend = newHermesBackend(config{HermesBase: base, HermesKey: "fixture"})
	got := into[page](t, request(s, "", "sessions", nil), 200)
	if !got.Counted || len(got.Sessions) != 4 {
		t.Fatalf("%+v", got)
	}
	by := map[string]agentSession{}
	for _, row := range got.Sessions {
		by[row.ID] = row
	}
	if row := by[known]; row.Title != "Rent" || row.Source != "web" || row.Input != 10 || row.Messages != 4 || row.Cost == nil || row.Started != 1000500 {
		t.Fatalf("%+v", row)
	}
	if by["child"].Source != "subagent" || by["child"].Parent != known || by["cli-1"].Title != "hello there" || by[draftSession+"a"].Source != "draft" {
		t.Fatalf("%+v", by)
	}
	if _, spent := s.spentOn(known); spent != 15 {
		t.Fatal(spent)
	}
	// The agent sees the same counts, of what was used lately.
	used := must(t, s, "get_usage", map[string]any{})
	if total := used["total"].(map[string]any); total["chats"] != 1.0 || total["input_tokens"] != 10.0 || total["cost_usd"] != 0.02 || used["by_source"].(map[string]any)["web"] == nil {
		t.Fatal(used["said"])
	}
	if _, failed := useTool(t, s, "get_usage", map[string]any{"days": 1000}); !failed {
		t.Fatal("any number of days is taken")
	}
	type transcript struct {
		Messages []transcriptMessage `json:"messages"`
	}
	if got := into[transcript](t, request(s, "", "sessions?id="+known, nil), 200); len(got.Messages) != 1 || got.Messages[0].Text != "Paid." {
		t.Fatalf("%+v", got)
	}
	if got := into[transcript](t, request(s, "", "sessions?id=child", nil), 200); len(got.Messages) != 2 || got.Messages[1].Text != "found" || got.Messages[1].Tool != "read_file" {
		t.Fatalf("%+v", got)
	}
	for _, id := range []string{"gone", "../../v1/models"} {
		if code := request(s, "", "sessions?id="+url.QueryEscape(id), nil).Code; code < 400 {
			t.Error(id, code)
		}
	}
}
