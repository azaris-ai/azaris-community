package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// Per-agent local scheduler. One scheduler serves one agent: it keeps that
// agent's scheduled tasks and fires them in their chosen time zones through the
// run callback. Tasks may overlap; one task never overlaps itself.
//
// managed: tasks persist to <dir>/azaris (schedule_store.go).
// replay: tasks live in memory only.
// external: read-only and empty; every POST is refused.

const (
	scheduleMaxTasks     = 50
	scheduleMaxRuns      = 20
	scheduleMaxOutput    = 20000  // runes kept per run; its chat has all of it
	scheduleMaxName      = 200    // runes
	scheduleMaxPrompt    = 100000 // runes
	scheduleBodyLimit    = 1 << 20
	scheduleMissedGrace  = 2 * time.Minute
	scheduleMaxSleep     = time.Minute
	scheduleRunTimeout   = turnTimeout + 5*time.Minute // the reply ends first and says why
	scheduleFreqOnce     = "once"
	scheduleFreqDaily    = "daily"
	scheduleFreqWeekdays = "weekdays"
	scheduleFreqWeekly   = "weekly"
	scheduleFreqMonthly  = "monthly"
	scheduleFreqEvery    = "every" // every so many minutes
)

const (
	runMissed  = "missed"  // status: Azaris wasn't running and it was too late to catch up
	runFound   = "found"   // outcome: there was something for the owner
	runNothing = "nothing" // the agent looked and had nothing to say
	runSkipped = "skipped" // the check found nothing new, so the agent slept on
)

type scheduleRun struct {
	StartedAt     time.Time `json:"startedAt"`
	FinishedAt    time.Time `json:"finishedAt"`
	Status        string    `json:"status"` // success, failed or missed
	Outcome       string    `json:"outcome,omitempty"`
	Output        string    `json:"output"`
	DeliveryError string    `json:"deliveryError,omitempty"`
	ChatID        string    `json:"chatId,omitempty"` // the whole run, as a chat
	Model         string    `json:"model,omitempty"`
	Tokens        int64     `json:"tokens,omitempty"`
}

// scheduleDay adds up one day of a routine's runs.
type scheduleDay struct {
	Day    string `json:"day"`
	Runs   int    `json:"runs"`
	Woke   int    `json:"woke"` // runs the agent worked on
	Found  int    `json:"found"`
	Tokens int64  `json:"tokens"`
}

const scheduleWeek = 7 // days kept

type scheduleTask struct {
	ID         string        `json:"id"`
	Name       string        `json:"name"`
	Prompt     string        `json:"prompt"`
	Frequency  string        `json:"frequency"`
	At         time.Time     `json:"at"`
	TimeZone   string        `json:"timeZone,omitempty"`
	SecondTime string        `json:"secondTime,omitempty"`
	Days       []int         `json:"days,omitempty"`         // of a weekly routine: 0 is Sunday; none means the first run's day
	Every      int           `json:"everyMinutes,omitempty"` // with frequency every
	Cron       string        `json:"cron,omitempty"`         // with frequency cron
	NoUpdates  bool          `json:"noUpdates,omitempty"`    // results stay off the Updates page
	Delivery   string        `json:"delivery,omitempty"`     // a channel that gets results as well
	PairingID  string        `json:"pairingID,omitempty"`    // the Telegram account chosen on an older version
	Check      *routineCheck `json:"check,omitempty"`
	Seen       *string       `json:"seen,omitempty"` // what the watched page or script said last
	Enabled    bool          `json:"enabled"`
	NextRun    *time.Time    `json:"nextRun"`
	Runs       []scheduleRun `json:"runs"`
	Total      int           `json:"total,omitempty"` // runs ever
	Week       []scheduleDay `json:"week,omitempty"`  // newest first
	// RunningSince is set (and persisted) before a run starts, so a crash
	// mid-run is recorded as failed on restart instead of rerun.
	RunningSince *time.Time `json:"runningSince,omitempty"`
}

type scheduler struct {
	mode    string
	path    string    // empty: in memory
	saved   [2][]byte // what is in the two files
	run     func(context.Context, string) (string, error)
	now     func() time.Time
	timeout time.Duration

	ctx    context.Context
	cancel context.CancelFunc
	wake   chan struct{}
	wg     sync.WaitGroup

	mu      sync.Mutex
	tasks   []*scheduleTask
	active  map[string]context.CancelFunc // running tasks
	closed  bool
	posted  bool
	deliver func(ctx context.Context, channel, text string) error
	ended   func(task scheduleTask, run scheduleRun) // a run finished; may be nil
	outlets func() []routineOutlet                   // connected channels; may be nil
}

func startScheduler(ctx context.Context, dir, mode string, run func(context.Context, string) (string, error), now func() time.Time, deliver func(context.Context, string, string) error, ended func(scheduleTask, scheduleRun), outlets func() []routineOutlet) (*scheduler, error) {
	switch mode {
	case "managed":
		if dir == "" {
			return nil, errors.New("schedules: managed mode needs an agent directory")
		}
	case "replay", "external":
		if dir != "" {
			return nil, fmt.Errorf("schedules: %s mode keeps no files", mode)
		}
	default:
		return nil, fmt.Errorf("schedules: unknown mode %q", mode)
	}
	if run == nil && mode != "external" {
		return nil, errors.New("schedules: run callback is required")
	}
	s := &scheduler{mode: mode, deliver: deliver, ended: ended, outlets: outlets, posted: dir == "", run: run, now: now, timeout: scheduleRunTimeout, wake: make(chan struct{}, 1), active: map[string]context.CancelFunc{}}
	if mode == "managed" {
		d := filepath.Join(dir, "azaris")
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, fmt.Errorf("schedules: %w", err)
		}
		s.path = filepath.Join(d, scheduleFile)
		if err := s.load(); err != nil {
			return nil, err
		}
	}
	s.ctx, s.cancel = context.WithCancel(ctx)
	if mode != "external" {
		s.wg.Add(1)
		go s.loop()
	}
	return s, nil
}

// Close cancels any active run and the timer loop and waits for both. No
// scheduler goroutine runs after it returns. Safe to call more than once.
func (s *scheduler) Close() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	s.cancel()
	s.wg.Wait()
}

func (s *scheduler) clock() time.Time { return s.now().UTC().Truncate(time.Second) }

func (s *scheduler) kick() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// ---- persistence ----

func (s *scheduler) load() error {
	tasks, err := s.readRoutines()
	if err != nil {
		return err
	}
	if len(tasks) > 2*scheduleMaxTasks { // 0.6 may have filled up its own file
		return fmt.Errorf("schedules: %s is unreadable", s.path)
	}
	now := s.clock()
	seen := map[string]bool{}
	changed := false
	for _, t := range tasks {
		if t.ID == "" || seen[t.ID] || validScheduleFrequency(t.Frequency) != nil || t.validateOptions(s.mode) != nil {
			return fmt.Errorf("schedules: %s is unreadable", s.path)
		}
		_, nameErr := validScheduleText("name", t.Name, scheduleMaxName, false)
		_, promptErr := validScheduleText("prompt", t.Prompt, scheduleMaxPrompt, true)
		if nameErr != nil || promptErr != nil || t.At.Year() < 2000 || len(t.Runs) > scheduleMaxRuns {
			return fmt.Errorf("schedules: %s contains an invalid routine", s.path)
		}
		seen[t.ID] = true
		if t.Runs == nil {
			t.Runs = []scheduleRun{}
		}
		if t.Total == 0 {
			t.Total = len(t.Runs)
		}
		if t.RunningSince != nil {
			// Interrupted mid-run by a crash: record it, never rerun it.
			t.Runs = prependRun(t.Runs, scheduleRun{StartedAt: *t.RunningSince, FinishedAt: now, Status: "failed", Output: "Interrupted: the app stopped during this run."})
			t.RunningSince = nil
			changed = true
		}
		if !t.Enabled {
			if t.NextRun != nil {
				t.NextRun = nil
				changed = true
			}
			continue
		}
		if t.NextRun == nil {
			t.skipSlot(now)
			changed = true
		} else if t.late(now) {
			t.catchUp(now)
			changed = true
		}
	}
	s.tasks = tasks
	if changed {
		return s.saveLocked()
	}
	return nil
}

// late says whether the next run should have started a while ago: Azaris was
// off, or the computer it runs on slept.
func (t *scheduleTask) late(now time.Time) bool {
	return t.NextRun != nil && t.NextRun.Before(now.Add(-scheduleMissedGrace))
}

// catchUp makes the latest of the missed runs due now if it is still of use,
// and otherwise records that it didn't happen. It says which.
func (t *scheduleTask) catchUp(now time.Time) (due bool) {
	missed := t.lastMissed(*t.NextRun, now)
	if t.worthCatchingUp(missed, now) {
		t.NextRun = &missed
		return true
	}
	t.Runs = prependRun(t.Runs, scheduleRun{StartedAt: missed, FinishedAt: now, Status: runMissed, Output: "Azaris was off or your computer was asleep at this time."})
	t.skipSlot(now)
	return false
}

// skipSlot goes on to the slot after now. A one-time routine has none.
func (t *scheduleTask) skipSlot(now time.Time) {
	if t.Frequency == scheduleFreqOnce {
		t.Enabled, t.NextRun = false, nil
		return
	}
	n := t.nextSlot(now)
	t.NextRun = &n
}

// over says whether a one-time routine has had its run.
func (t *scheduleTask) over() bool {
	return t.Frequency == scheduleFreqOnce && !t.Enabled && len(t.Runs) > 0 && !t.Runs[0].StartedAt.Before(t.At)
}

func cloneTasks(in []*scheduleTask) []*scheduleTask {
	out := make([]*scheduleTask, len(in))
	for i, t := range in {
		c := *t
		c.Runs = append([]scheduleRun{}, t.Runs...)
		c.Week = slices.Clone(t.Week)
		if t.NextRun != nil {
			n := *t.NextRun
			c.NextRun = &n
		}
		if t.RunningSince != nil {
			r := *t.RunningSince
			c.RunningSince = &r
		}
		out[i] = &c
	}
	return out
}

// ---- timing ----

func validScheduleFrequency(f string) error {
	switch f {
	case scheduleFreqOnce, scheduleFreqDaily, scheduleFreqWeekdays, scheduleFreqWeekly, scheduleFreqMonthly, scheduleFreqEvery, scheduleFreqCron:
		return nil
	}
	return errors.New("frequency must be once, every, daily, weekdays, weekly or monthly")
}

func isWeekend(t time.Time) bool { return t.Weekday() == time.Saturday || t.Weekday() == time.Sunday }

// ---- background loop ----

func (s *scheduler) loop() {
	defer s.wg.Done()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-timer.C:
		case <-s.wake:
		}
		wait := s.dispatchDue()
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		timer.Reset(wait)
	}
}

// dispatchDue starts every due task that is not still running and returns
// how long to sleep before checking again.
func (s *scheduler) dispatchDue() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return scheduleMaxSleep
	}
	now := s.clock()
	wait := scheduleMaxSleep
	for _, t := range slices.Clone(s.tasks) {
		if !t.Enabled || t.NextRun == nil || s.active[t.ID] != nil {
			continue
		}
		// A run that took longer than the time to the next one isn't a missed one.
		overlapped := len(t.Runs) > 0 && t.Runs[0].FinishedAt.After(*t.NextRun)
		if t.late(now) && !overlapped {
			due := t.catchUp(now)
			if err := s.saveLocked(); err != nil {
				log.Printf("schedules: could not save a missed run: %v", err)
			}
			if !due {
				if s.ended != nil {
					s.ended(*cloneTasks([]*scheduleTask{t})[0], t.Runs[0])
				}
				wait = 0 // look again for the slot after this
				continue
			}
		}
		if !t.NextRun.After(now) {
			if err := s.startLocked(t, now, true); err != nil {
				log.Printf("schedules: could not start task: %v", err)
				return scheduleMaxSleep // the disk is full or gone
			}
			continue
		}
		wait = min(wait, max(0, t.NextRun.Sub(s.now())))
	}
	return wait
}

// startLocked advances the task's schedule and persists the running marker
// BEFORE running, so neither a restart nor an edit can run the slot twice.
func (s *scheduler) startLocked(t *scheduleTask, now time.Time, scheduled bool) error {
	prev := cloneTasks(s.tasks)
	if scheduled || (t.NextRun != nil && !t.NextRun.After(now)) {
		t.skipSlot(now)
	}
	started := now
	t.RunningSince = &started
	if err := s.saveLocked(); err != nil {
		s.tasks = prev
		return err
	}
	ctx, cancel := context.WithTimeout(s.ctx, s.timeout)
	s.active[t.ID] = cancel
	id := t.ID
	run := &routineRun{task: *t, outcome: runFound}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer cancel()
		out, err := s.safeRun(context.WithValue(ctx, routineKey{}, run), run.task.Prompt)
		trouble := ""
		if err == nil && run.outcome == runFound {
			trouble = s.sendResult(ctx, id, out)
		}
		s.finish(id, started, out, run, err, ctx, trouble)
	}()
	return nil
}

func (s *scheduler) safeRun(ctx context.Context, prompt string) (out string, err error) {
	defer func() {
		if p := recover(); p != nil {
			log.Print("schedules: run panicked")
			out, err = "", errors.New("The run failed unexpectedly.")
		}
	}()
	return s.run(ctx, prompt)
}

// sendResult sends a result to the routine's channel, if it has one. It
// returns what went wrong, worded for the owner.
func (s *scheduler) sendResult(ctx context.Context, id, out string) (trouble string) {
	s.mu.Lock()
	send, channel, pairing := s.deliver, "", ""
	for _, t := range s.tasks {
		if t.ID == id {
			channel, pairing = t.Delivery, t.PairingID
		}
	}
	s.mu.Unlock()
	if channel == "" {
		return ""
	}
	failed := "It couldn't be sent to " + channelTitles[channel] + ". Check the connection under Ways to talk."
	if send == nil || ctx.Err() != nil {
		return failed
	}
	defer func() {
		if recover() != nil {
			trouble = failed
		}
	}()
	if pairing != "" {
		ctx = context.WithValue(ctx, telegramPairingContextKey{}, pairing)
	}
	if send(ctx, channel, out) != nil {
		return failed
	}
	return ""
}

func (s *scheduler) finish(id string, started time.Time, out string, run *routineRun, err error, ctx context.Context, trouble string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.active, id)
	rec := scheduleRun{StartedAt: started, FinishedAt: s.clock(), Status: "success", Outcome: run.outcome, Output: out,
		DeliveryError: trouble, ChatID: run.chat, Model: run.model, Tokens: run.tokens}
	if err != nil {
		rec.Status, rec.Outcome = "failed", ""
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			rec.Output = "The run timed out."
		case s.ctx.Err() != nil:
			rec.Output = "Interrupted: the app stopped during this run."
		default:
			rec.Output = strings.TrimSpace(err.Error())
			if rec.Output == "" {
				rec.Output = "The run failed."
			}
		}
	}
	whole := rec
	rec.Output = truncateRunes(rec.Output, scheduleMaxOutput)
	for _, t := range s.tasks {
		if t.ID != id {
			continue
		}
		t.RunningSince = nil
		if err == nil && run.seen != nil {
			t.Seen = run.seen
		}
		if len(t.Runs) > 0 && rec.Outcome == runSkipped && t.Runs[0].Outcome == runSkipped {
			t.Runs[0] = rec // quiet checks would push real runs out
		} else {
			t.Runs = prependRun(t.Runs, rec)
		}
		t.count(rec)
		if err := s.saveLocked(); err != nil {
			log.Printf("schedules: could not save run history: %v", err)
		}
		// Of a task deleted mid-run there is nothing to record.
		if s.ended != nil {
			s.ended(*cloneTasks([]*scheduleTask{t})[0], whole)
		}
		break
	}
	if !s.closed {
		s.kick()
	}
}

// count adds a run to the routine's totals.
func (t *scheduleTask) count(run scheduleRun) {
	t.Total++
	day := run.StartedAt.UTC().Format(time.DateOnly)
	if len(t.Week) == 0 || t.Week[0].Day != day {
		t.Week = append([]scheduleDay{{Day: day}}, t.Week...)
	}
	oldest := run.StartedAt.UTC().AddDate(0, 0, 1-scheduleWeek).Format(time.DateOnly)
	t.Week = slices.DeleteFunc(t.Week, func(d scheduleDay) bool { return d.Day < oldest })
	today := &t.Week[0]
	today.Runs++
	today.Tokens += run.Tokens
	if run.ChatID != "" {
		today.Woke++
	}
	if run.Outcome == runFound {
		today.Found++
	}
}

func prependRun(runs []scheduleRun, r scheduleRun) []scheduleRun {
	out := append([]scheduleRun{r}, runs...)
	if len(out) > scheduleMaxRuns {
		out = out[:scheduleMaxRuns]
	}
	return out
}

func truncateRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n]) + "…"
}

// ---- HTTP ----

type scheduleRunJSON struct {
	StartedAt     string `json:"startedAt"`
	FinishedAt    string `json:"finishedAt"`
	Status        string `json:"status"`
	Outcome       string `json:"outcome,omitempty"`
	Output        string `json:"output"`
	DeliveryError string `json:"deliveryError,omitempty"`
	ChatID        string `json:"chatId,omitempty"`
	Model         string `json:"model,omitempty"`
	Tokens        int64  `json:"tokens,omitempty"`
}

type scheduleTaskJSON struct {
	ID         string            `json:"id"`
	Name       string            `json:"name"`
	Prompt     string            `json:"prompt"`
	Frequency  string            `json:"frequency"`
	At         string            `json:"at"`
	TimeZone   string            `json:"timeZone,omitempty"`
	SecondTime string            `json:"secondTime,omitempty"`
	Days       []int             `json:"days,omitempty"`
	Every      int               `json:"everyMinutes,omitempty"`
	Schedule   string            `json:"schedule"` // the same as text
	NoUpdates  bool              `json:"noUpdates,omitempty"`
	Delivery   string            `json:"delivery,omitempty"`
	PairingID  string            `json:"pairingID,omitempty"`
	Check      *routineCheck     `json:"check,omitempty"`
	Enabled    bool              `json:"enabled"`
	NextRun    *string           `json:"nextRun"`
	Running    bool              `json:"running"`
	Runs       []scheduleRunJSON `json:"runs"`
	Total      int               `json:"total"`
	Week       *scheduleDay      `json:"week,omitempty"` // the last seven days added up
}

type scheduleResponse struct {
	Mode     string             `json:"mode"`
	Tasks    []scheduleTaskJSON `json:"tasks"`
	Channels []routineOutlet    `json:"channels,omitempty"` // where results can go as well
}

type scheduleRequest struct {
	Action      string        `json:"action"`
	ID          *string       `json:"id"`
	Name        *string       `json:"name"`
	Prompt      *string       `json:"prompt"`
	Frequency   *string       `json:"frequency"`
	At          *string       `json:"at"`
	TimeZone    *string       `json:"timeZone,omitempty"`
	SecondTime  *string       `json:"secondTime,omitempty"`
	Days        *[]int        `json:"days,omitempty"`
	Every       *int          `json:"everyMinutes,omitempty"`
	Schedule    *string       `json:"schedule,omitempty"` // text, instead of frequency and at
	NoUpdates   *bool         `json:"noUpdates,omitempty"`
	Delivery    *string       `json:"delivery,omitempty"`
	PairingID   *string       `json:"pairingID,omitempty"`
	Check       *routineCheck `json:"check,omitempty"` // an empty kind takes it away
	LocalAt     *string       `json:"localAt"`
	ConfirmLive *bool         `json:"confirmLive"` // sent by older pages; ignored

	newID string // for a create that needs to know it
	cron  string // read from Schedule
}

func isoUTC(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (s *scheduler) snapshotLocked() scheduleResponse {
	resp := scheduleResponse{Mode: s.mode, Tasks: []scheduleTaskJSON{}}
	for _, t := range s.tasks {
		j := scheduleTaskJSON{
			ID: t.ID, Name: t.Name, Prompt: t.Prompt, Enabled: t.Enabled,
			Frequency: t.Frequency, At: isoUTC(t.At), TimeZone: t.TimeZone, SecondTime: t.SecondTime, Days: t.Days, Every: t.Every,
			Schedule: t.scheduleText(), NoUpdates: t.NoUpdates, Delivery: t.Delivery, PairingID: t.PairingID, Check: t.Check, Total: t.Total,
			Running: s.active[t.ID] != nil, Runs: []scheduleRunJSON{}}
		if t.NextRun != nil {
			n := isoUTC(*t.NextRun)
			j.NextRun = &n
		}
		for _, r := range t.Runs {
			j.Runs = append(j.Runs, scheduleRunJSON{isoUTC(r.StartedAt), isoUTC(r.FinishedAt), r.Status, r.Outcome, r.Output, r.DeliveryError, r.ChatID, r.Model, r.Tokens})
		}
		if oldest := s.clock().AddDate(0, 0, 1-scheduleWeek).Format(time.DateOnly); len(t.Week) > 0 && t.Week[0].Day >= oldest {
			j.Week = &scheduleDay{Day: oldest}
			for _, d := range t.Week {
				if d.Day >= oldest {
					j.Week.Runs, j.Week.Woke, j.Week.Found, j.Week.Tokens = j.Week.Runs+d.Runs, j.Week.Woke+d.Woke, j.Week.Found+d.Found, j.Week.Tokens+d.Tokens
				}
			}
		}
		resp.Tasks = append(resp.Tasks, j)
	}
	return resp
}

// tasksNow is every routine, as the app shows them.
func (s *scheduler) tasksNow() []scheduleTaskJSON {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshotLocked().Tasks
}

func (s *scheduler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	switch r.Method {
	case http.MethodGet:
		s.answer(w)
	case http.MethodPost:
		s.handlePost(w, r)
	default:
		w.Header().Set("Allow", "GET, POST")
		writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
	}
}

type scheduleError struct {
	status int
	msg    string
}

func (e *scheduleError) Error() string { return e.msg }

func badSchedule(msg string) error { return &scheduleError{http.StatusBadRequest, msg} }

func decodeScheduleRequest(w http.ResponseWriter, r *http.Request) (scheduleRequest, error) {
	var req scheduleRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, scheduleBodyLimit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return req, &scheduleError{http.StatusRequestEntityTooLarge, "Request body is too large."}
		}
		return req, badSchedule("Send one JSON object with known fields only.")
	}
	if _, err := dec.Token(); err != io.EOF {
		return req, badSchedule("Send one JSON object with known fields only.")
	}
	return req, nil
}

func (s *scheduler) handlePost(w http.ResponseWriter, r *http.Request) {
	req, err := decodeScheduleRequest(w, r)
	if err == nil && req.Action == "preview" {
		err = s.preview(w, req)
		if err == nil {
			return
		}
	} else if err == nil {
		err = s.apply(req)
	}
	if err != nil {
		var se *scheduleError
		if errors.As(err, &se) {
			writeError(w, se.status, se.msg)
		} else {
			log.Printf("schedules: %v", err)
			writeError(w, http.StatusInternalServerError, "Could not save schedules.")
		}
		return
	}
	s.answer(w)
}

func (s *scheduler) answer(w http.ResponseWriter) {
	s.mu.Lock()
	resp, outlets := s.snapshotLocked(), s.outlets
	s.mu.Unlock()
	if outlets != nil {
		resp.Channels = outlets()
	}
	writeJSON(w, http.StatusOK, resp)
}

// allowed lists the optional fields each action accepts; id is required by
// every action but create.
var scheduleActionFields = map[string]map[string]bool{
	"create": {"name": true, "prompt": true, "frequency": true, "at": true, "timeZone": true, "secondTime": true, "days": true, "everyMinutes": true, "schedule": true, "noUpdates": true, "check": true, "delivery": true, "pairingID": true, "confirmLive": true},
	"update": {"id": true, "name": true, "prompt": true, "frequency": true, "at": true, "timeZone": true, "secondTime": true, "days": true, "everyMinutes": true, "schedule": true, "noUpdates": true, "check": true, "delivery": true, "pairingID": true, "confirmLive": true},
	"pause":  {"id": true},
	"resume": {"id": true, "confirmLive": true},
	"run":    {"id": true, "confirmLive": true},
	"delete": {"id": true, "confirmLive": true},
}

func (s *scheduler) apply(req scheduleRequest) error {
	allowed, ok := scheduleActionFields[req.Action]
	if !ok {
		return badSchedule("action must be preview, create, update, pause, resume, run or delete.")
	}
	present := map[string]bool{"id": req.ID != nil, "name": req.Name != nil, "prompt": req.Prompt != nil,
		"frequency": req.Frequency != nil, "at": req.At != nil, "timeZone": req.TimeZone != nil, "localAt": req.LocalAt != nil, "secondTime": req.SecondTime != nil, "days": req.Days != nil, "everyMinutes": req.Every != nil, "schedule": req.Schedule != nil, "noUpdates": req.NoUpdates != nil, "check": req.Check != nil, "delivery": req.Delivery != nil, "pairingID": req.PairingID != nil, "confirmLive": req.ConfirmLive != nil}
	for f := range present {
		if present[f] && !allowed[f] {
			return badSchedule(fmt.Sprintf("%s is not allowed for %s.", f, req.Action))
		}
	}
	if s.mode == "external" {
		return &scheduleError{http.StatusConflict, "Schedules are not available for an external agent."}
	}
	if req.Action != "create" && (req.ID == nil || *req.ID == "") {
		return badSchedule("id is required.")
	}

	// Validate inputs before taking the lock.
	var name, prompt, freq string
	var at time.Time
	var err error
	if req.Name != nil {
		if name, err = validScheduleText("name", *req.Name, scheduleMaxName, false); err != nil {
			return err
		}
	}
	if req.Prompt != nil {
		if prompt, err = validScheduleText("prompt", *req.Prompt, scheduleMaxPrompt, true); err != nil {
			return err
		}
	}
	if req.Frequency != nil {
		freq = *req.Frequency
		if err := validScheduleFrequency(freq); err != nil {
			return badSchedule(err.Error() + ".")
		}
	}
	if req.At != nil {
		if at, err = parseScheduleAt(*req.At); err != nil {
			return err
		}
	}
	if req.Schedule != nil {
		if req.Frequency != nil || req.At != nil || req.SecondTime != nil || req.Days != nil || req.Every != nil {
			return badSchedule("Send either schedule or the separate times.")
		}
		if err := s.readSchedule(&req); err != nil {
			return err
		}
		if req.Frequency != nil {
			freq, at = *req.Frequency, s.clock()
			if req.At != nil {
				at, _ = parseScheduleAt(*req.At)
			}
		}
	}
	if req.Action == "create" && (req.Name == nil || req.Prompt == nil || req.Frequency == nil || req.At == nil) {
		return badSchedule("create needs name, prompt, frequency and at.")
	}
	if req.Action == "update" && req.Name == nil && req.Prompt == nil && req.Frequency == nil && req.At == nil && req.TimeZone == nil && req.SecondTime == nil && req.Days == nil && req.Every == nil && req.Schedule == nil && req.NoUpdates == nil && req.Check == nil && req.Delivery == nil {
		return badSchedule("Choose at least one routine setting to update.")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return &scheduleError{http.StatusServiceUnavailable, "Schedules are shutting down."}
	}
	now := s.clock()
	if req.Action == "create" {
		if len(s.tasks) >= scheduleMaxTasks {
			return &scheduleError{http.StatusConflict, fmt.Sprintf("An agent can have at most %d scheduled tasks.", scheduleMaxTasks)}
		}
		t := &scheduleTask{ID: cmp.Or(req.newID, randomID()), Name: name, Prompt: prompt, Frequency: freq, At: at, Enabled: true, Runs: []scheduleRun{}}
		if err := t.applyOptions(req, s.mode); err != nil {
			return err
		}
		next, err := t.firstRun(now)
		if err != nil {
			return badSchedule(err.Error() + ".")
		}
		t.NextRun = &next
		if err := s.commitLocked(func() { s.tasks = append(s.tasks, t) }); err != nil || t.Check == nil || freq == scheduleFreqOnce {
			return err
		}
		return s.startLocked(t, now, false) // so a check that doesn't work shows at once
	}
	idx := -1
	for i, t := range s.tasks {
		if t.ID == *req.ID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return &scheduleError{http.StatusNotFound, "No scheduled task with that id."}
	}
	t := s.tasks[idx]
	switch req.Action {
	case "update":
		updated := *t
		if req.Frequency != nil {
			updated.Frequency = freq
		}
		if req.At != nil {
			updated.At = at
		}
		if req.Name != nil {
			updated.Name = name
		}
		if req.Prompt != nil {
			updated.Prompt = prompt
		}
		if err := updated.applyOptions(req, s.mode); err != nil {
			return err
		}
		moved := updated.Frequency != t.Frequency || !updated.At.Equal(t.At) || updated.TimeZone != t.TimeZone || updated.SecondTime != t.SecondTime || updated.Every != t.Every || updated.Cron != t.Cron || !slices.Equal(updated.Days, t.Days)
		// A one-time routine that is over runs again at its new time. One the
		// owner paused stays paused.
		if moved && (t.Enabled || t.over()) {
			next, err := updated.firstRun(now)
			if err != nil {
				return badSchedule(err.Error() + ".")
			}
			updated.Enabled, updated.NextRun = true, &next
		}
		return s.commitLocked(func() { *t = updated })
	case "pause":
		return s.commitLocked(func() { t.Enabled, t.NextRun = false, nil })
	case "resume":
		if t.Enabled {
			return nil
		}
		next, err := t.firstRun(now)
		if err != nil {
			return badSchedule("Its time has passed. Edit the routine and choose a new one.")
		}
		return s.commitLocked(func() { t.Enabled, t.NextRun = true, &next })
	case "run":
		if s.active[t.ID] != nil {
			return &scheduleError{http.StatusConflict, "This routine is already running."}
		}
		if err := s.startLocked(t, now, false); err != nil {
			return err
		}
		return nil
	case "delete":
		if err := s.commitLocked(func() { s.tasks = append(s.tasks[:idx:idx], s.tasks[idx+1:]...) }); err != nil {
			return err
		}
		if cancel := s.active[t.ID]; cancel != nil {
			cancel() // its result is dropped: the task is gone
		}
		return nil
	}
	return badSchedule("Unknown action.")
}

// commitLocked applies mutate and persists; on a save failure it restores
// the previous state so memory never runs ahead of disk.
func (s *scheduler) commitLocked(mutate func()) error {
	prev := cloneTasks(s.tasks)
	mutate()
	if err := s.saveLocked(); err != nil {
		s.tasks = prev
		return err
	}
	s.kick()
	return nil
}

func validScheduleText(field, v string, max int, multiline bool) (string, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return "", badSchedule(field + " must not be empty.")
	}
	if !utf8.ValidString(v) || utf8.RuneCountInString(v) > max {
		return "", badSchedule(fmt.Sprintf("%s must be valid text of at most %d characters.", field, max))
	}
	for _, r := range v {
		if unicode.IsControl(r) && !(multiline && (r == '\n' || r == '\t' || r == '\r')) {
			return "", badSchedule(field + " contains control characters.")
		}
	}
	return v, nil
}

func parseScheduleAt(v string) (time.Time, error) {
	t, err := time.Parse(time.RFC3339, v)
	if err != nil || !strings.HasSuffix(v, "Z") {
		return time.Time{}, badSchedule("at must be an RFC 3339 UTC timestamp like 2026-12-18T09:00:00Z.")
	}
	if t.Year() < 2000 || t.Year() > 9999 {
		return time.Time{}, badSchedule("at is out of range.")
	}
	return t.UTC().Truncate(time.Second), nil
}

func (t *scheduleTask) applyOptions(req scheduleRequest, mode string) error {
	if req.TimeZone != nil {
		t.TimeZone = *req.TimeZone
	}
	if req.SecondTime != nil {
		t.SecondTime = *req.SecondTime
	}
	if req.Days != nil {
		t.Days = slices.Compact(slices.Sorted(slices.Values(*req.Days)))
	}
	if req.Every != nil {
		t.Every = *req.Every
	}
	// What belongs to another frequency goes when the frequency changes.
	if t.Frequency != scheduleFreqWeekly && req.Days == nil {
		t.Days = nil
	}
	if t.Frequency != scheduleFreqEvery && req.Every == nil {
		t.Every = 0
	}
	if t.Frequency != scheduleFreqDaily && req.SecondTime == nil {
		t.SecondTime = ""
	}
	if req.cron != "" || t.Frequency != scheduleFreqCron {
		t.Cron = req.cron
	}
	if req.NoUpdates != nil {
		t.NoUpdates = *req.NoUpdates
	}
	if req.Check != nil {
		if t.Check == nil || *t.Check != *req.Check {
			t.Seen = nil
		}
		if t.Check = req.Check; t.Check.Kind == "" {
			t.Check = nil
		}
	}
	if req.Delivery != nil {
		t.Delivery = *req.Delivery
		t.PairingID = ""
		if req.PairingID != nil {
			t.PairingID = *req.PairingID
		}
	} else if req.PairingID != nil {
		return badSchedule("Choose a delivery method.")
	}
	return t.validateOptions(mode)
}

// readSchedule turns a schedule written as text into its parts. Text that
// says what the routine already does changes nothing.
func (s *scheduler) readSchedule(req *scheduleRequest) error {
	zone := ""
	if req.TimeZone != nil {
		zone = *req.TimeZone
	}
	if req.Action == "update" && req.ID != nil {
		s.mu.Lock()
		for _, t := range s.tasks {
			if t.ID == *req.ID {
				zone = cmp.Or(zone, t.TimeZone)
				if t.scheduleText() == strings.Join(strings.Fields(*req.Schedule), " ") && zone == t.TimeZone {
					req.TimeZone = nil
					s.mu.Unlock()
					return nil
				}
			}
		}
		s.mu.Unlock()
	}
	loc, err := scheduleZone(zone)
	if err != nil {
		return err
	}
	timing, err := parseScheduleText(*req.Schedule, s.clock(), loc)
	if err != nil {
		return err
	}
	at := isoUTC(timing.at)
	req.Frequency, req.At, req.cron = &timing.frequency, &at, timing.cron
	if timing.every != 0 {
		req.Every = &timing.every
	}
	return nil
}
