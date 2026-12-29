package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Release 0.6 refuses a schedules.json with a field it doesn't know, and then
// the app doesn't start. These are the fields it has.
type oldScheduleDoc struct {
	Version int `json:"version"`
	Tasks   []struct {
		ID           string     `json:"id"`
		Name         string     `json:"name"`
		Prompt       string     `json:"prompt"`
		Frequency    string     `json:"frequency"`
		At           time.Time  `json:"at"`
		TimeZone     string     `json:"timeZone"`
		SecondTime   string     `json:"secondTime"`
		Delivery     string     `json:"delivery"`
		PairingID    string     `json:"pairingID"`
		Enabled      bool       `json:"enabled"`
		NextRun      *time.Time `json:"nextRun"`
		RunningSince *time.Time `json:"runningSince"`
		Runs         []struct {
			StartedAt     time.Time `json:"startedAt"`
			FinishedAt    time.Time `json:"finishedAt"`
			Status        string    `json:"status"`
			Output        string    `json:"output"`
			DeliveryError string    `json:"deliveryError"`
		} `json:"runs"`
	} `json:"tasks"`
}

func TestAnOlderReleaseCanReadTheRoutines(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "azaris", scheduleFile)
	clk := &fakeClock{t: schedT0}
	day := func(d int) time.Time { return schedT0.Add(time.Duration(d) * 24 * time.Hour) }
	next, pair, seen := day(1), strings.Repeat("a", 32), "v1"
	mk := func(id, frequency string, change func(*scheduleTask)) *scheduleTask {
		task := &scheduleTask{ID: id, Name: id, Prompt: "p", Frequency: frequency, At: day(1), Enabled: true, NextRun: &next, Runs: []scheduleRun{}}
		change(task)
		return task
	}
	want := []*scheduleTask{
		mk("monthly", scheduleFreqMonthly, func(*scheduleTask) {}),
		mk("daily", scheduleFreqDaily, func(t *scheduleTask) {
			t.Runs = []scheduleRun{
				{StartedAt: day(-1), FinishedAt: day(-1), Status: "success", Outcome: runFound, Output: "news", ChatID: "c1", Model: "m", Tokens: 9},
				{StartedAt: day(-2), FinishedAt: day(-2), Status: runMissed, Output: "off"},
			}
			t.Total, t.Week, t.NoUpdates, t.Delivery = 12, []scheduleDay{{Day: "2026-12-15", Runs: 1}}, true, "slack"
		}),
		mk("days", scheduleFreqWeekly, func(t *scheduleTask) { t.Days = []int{1, 3} }),
		mk("paired", scheduleFreqWeekly, func(t *scheduleTask) { t.Delivery, t.PairingID = "telegram", pair }),
		mk("watch", scheduleFreqDaily, func(t *scheduleTask) { t.Check, t.Seen = &routineCheck{checkMonitorScript, "watch.py"}, &seen }),
		mk("often", scheduleFreqEvery, func(t *scheduleTask) { t.Every = 30 }),
	}
	save := func(tasks []*scheduleTask) {
		s := &scheduler{path: path, tasks: cloneTasks(tasks), posted: true}
		if err := s.saveLocked(); err != nil {
			t.Fatal(err)
		}
	}
	load := func() map[string]*scheduleTask {
		s := &scheduler{mode: "managed", path: path, now: clk.now}
		if err := s.load(); err != nil || !s.posted {
			t.Fatal(err, s.posted)
		}
		out := map[string]*scheduleTask{}
		for i, task := range s.tasks {
			out[task.ID] = task
			if s.tasks[len(s.tasks)-1].ID != "added" && want[i].ID != task.ID {
				t.Errorf("order: %s at %d", task.ID, i)
			}
		}
		return out
	}
	old := func() (doc oldScheduleDoc) {
		raw, _ := os.ReadFile(path)
		dec := json.NewDecoder(strings.NewReader(string(raw)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&doc); err != nil {
			t.Fatal(err)
		}
		return doc
	}
	os.MkdirAll(filepath.Dir(path), 0o700)
	save(want)
	doc := old()
	if len(doc.Tasks) != 2 || doc.Tasks[0].ID != "daily" || doc.Tasks[0].Delivery != "" || doc.Tasks[0].Runs[1].Status != "failed" || doc.Tasks[1].PairingID != pair {
		t.Fatalf("%+v", doc)
	}
	for id, got := range load() {
		for _, task := range want {
			if task.ID == id && task.Total == 0 {
				got.Total = 0
			}
			if task.ID == id && !reflect.DeepEqual(got, task) {
				t.Errorf("%s: got %+v, want %+v", id, got, task)
			}
		}
	}
	// The older release runs one, renames it, deletes the other and adds a new one.
	doc = old()
	doc.Tasks = doc.Tasks[:1]
	doc.Tasks[0].Name = "renamed"
	run := doc.Tasks[0].Runs[0]
	run.StartedAt, run.Output = day(0), "from before"
	doc.Tasks[0].Runs = append(doc.Tasks[0].Runs[:0:0], append([]struct {
		StartedAt     time.Time `json:"startedAt"`
		FinishedAt    time.Time `json:"finishedAt"`
		Status        string    `json:"status"`
		Output        string    `json:"output"`
		DeliveryError string    `json:"deliveryError"`
	}{run}, doc.Tasks[0].Runs...)...)
	added := doc.Tasks[0]
	added.ID, added.Runs = "added", nil
	doc.Tasks = append(doc.Tasks, added)
	raw, _ := json.Marshal(doc)
	os.WriteFile(path, raw, 0o600)
	got := load()
	daily := got["daily"]
	if len(got) != 6 || got["paired"] != nil || got["added"] == nil || got["monthly"] == nil || daily.Name != "renamed" || daily.Total != 13 || daily.Delivery != "slack" ||
		len(daily.Runs) != 3 || daily.Runs[0].Output != "from before" || daily.Runs[1].ChatID != "c1" || daily.Runs[1].Output != "news" || daily.Runs[2].Status != runMissed {
		t.Fatalf("%d %+v", len(got), daily)
	}
}

// A routine that changes between what 0.6 knows and what it doesn't is never
// lost, whichever of the two writes still happened.
func TestARoutineSurvivesHalfASave(t *testing.T) {
	for _, change := range [][2]string{{scheduleFreqDaily, scheduleFreqMonthly}, {scheduleFreqMonthly, scheduleFreqDaily}} {
		for blocked := range 2 {
			dir := filepath.Join(t.TempDir(), "azaris")
			os.MkdirAll(dir, 0o700)
			paths := []string{filepath.Join(dir, scheduleFile), filepath.Join(dir, routineFile)}
			task := &scheduleTask{ID: "r1", Name: "n", Prompt: "p", Frequency: change[0], At: schedT0, Runs: []scheduleRun{}}
			s := &scheduler{path: paths[0], tasks: []*scheduleTask{task}}
			if err := s.saveLocked(); err != nil {
				t.Fatal(err)
			}
			before, _ := os.ReadFile(paths[blocked])
			os.Remove(paths[blocked])
			os.Mkdir(paths[blocked], 0o700)
			task.Frequency = change[1]
			if s.saveLocked() == nil {
				t.Fatal("saved over a folder")
			}
			os.Remove(paths[blocked])
			os.WriteFile(paths[blocked], before, 0o600)
			if tasks, err := (&scheduler{path: paths[0]}).readRoutines(); err != nil || len(tasks) != 1 {
				t.Errorf("%v without %s: %d %v", change, filepath.Base(paths[blocked]), len(tasks), err)
			}
		}
	}
}
