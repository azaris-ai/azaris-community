package main

// Routines on disk. schedules.json holds the ones release 0.6 knows, in words
// it can read: it refuses a file with anything else in it, and then doesn't
// start. What came later is in routines.json beside it: the rest of what is
// known about those routines, and every routine 0.6 has no words for. So
// going back to it works, and nothing is lost on the way back up.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
)

const (
	scheduleFile = "schedules.json"
	routineFile  = "routines.json"
)

type scheduleFileDoc struct {
	Version int             `json:"version"`
	Tasks   []*scheduleTask `json:"tasks"`
	// Posted: results from before Updates kept its own copy are there now.
	Posted bool `json:"posted,omitempty"`
}

func readScheduleDoc(path string) (doc scheduleFileDoc, raw []byte, err error) {
	raw, err = os.ReadFile(path)
	if err != nil {
		return doc, nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&doc) != nil || dec.Decode(new(any)) != io.EOF || doc.Version != 1 || slices.Contains(doc.Tasks, nil) {
		return doc, nil, errors.New(path + " is unreadable")
	}
	return doc, raw, nil
}

// readRoutines puts both files together. In schedules.json 0.6 may have had
// the last word.
func (s *scheduler) readRoutines() ([]*scheduleTask, error) {
	known, raw, err := readScheduleDoc(s.path)
	missing := errors.Is(err, os.ErrNotExist)
	if err != nil && !missing {
		return nil, fmt.Errorf("schedules: %w", err)
	}
	later, laterRaw, err := readScheduleDoc(filepath.Join(filepath.Dir(s.path), routineFile))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("schedules: %w", err)
	}
	s.posted = known.Posted || later.Posted || missing
	s.saved = [2][]byte{raw, laterRaw}
	order := map[string]int{} // one that 0.6 added comes last
	tasks := known.Tasks
	for i, x := range later.Tasks {
		order[x.ID] = i - len(later.Tasks)
		at := slices.IndexFunc(known.Tasks, func(t *scheduleTask) bool { return t.ID == x.ID })
		switch {
		case at >= 0:
			known.Tasks[at].enrich(x)
		case x.Frequency != "":
			tasks = append(tasks, x)
		}
	}
	slices.SortStableFunc(tasks, func(a, b *scheduleTask) int {
		return order[a.ID] - order[b.ID]
	})
	return tasks, nil
}

// known is the task as 0.6 can read it, and the rest of what is known about
// it. It is nil for a routine 0.6 can't run the way it is meant.
func (t *scheduleTask) known() (old, rest *scheduleTask) {
	switch t.Frequency {
	case scheduleFreqOnce, scheduleFreqDaily, scheduleFreqWeekdays, scheduleFreqWeekly:
	default:
		return nil, t
	}
	if len(t.Days) > 0 || t.Check != nil {
		return nil, t
	}
	rest = &scheduleTask{ID: t.ID, NoUpdates: t.NoUpdates, Delivery: t.Delivery, Seen: t.Seen, Total: t.Total, Week: t.Week}
	old = cloneTasks([]*scheduleTask{t})[0]
	old.NoUpdates, old.Seen, old.Total, old.Week = false, nil, 0, nil
	if old.PairingID == "" {
		old.Delivery = "" // 0.6 only sends to a Telegram account it knows
	} else {
		rest.Delivery = ""
	}
	for i, run := range t.Runs {
		old.Runs[i] = scheduleRun{StartedAt: run.StartedAt, FinishedAt: run.FinishedAt, Status: run.Status, Output: run.Output, DeliveryError: run.DeliveryError}
		if run.Status == runMissed {
			old.Runs[i].Status = "failed"
		}
		run.Output, run.DeliveryError = "", ""
		rest.Runs = append(rest.Runs, run)
	}
	return old, rest
}

// enrich adds what 0.6 doesn't keep.
func (t *scheduleTask) enrich(x *scheduleTask) {
	if x.Frequency != "" {
		return // it was about to become, or stop being, one that 0.6 knows
	}
	t.NoUpdates, t.Seen, t.Total, t.Week = x.NoUpdates, x.Seen, x.Total, x.Week
	if t.Delivery == "" {
		t.Delivery = x.Delivery
	}
	for i := range t.Runs {
		run := &t.Runs[i]
		at := slices.IndexFunc(x.Runs, func(r scheduleRun) bool { return r.StartedAt.Equal(run.StartedAt) })
		if at < 0 {
			t.Total++ // by 0.6
			continue
		}
		r := x.Runs[at]
		run.Status, run.Outcome, run.ChatID, run.Model, run.Tokens = r.Status, r.Outcome, r.ChatID, r.Model, r.Tokens
	}
}

func (s *scheduler) saveLocked() error {
	if s.path == "" {
		return nil
	}
	known := scheduleFileDoc{Version: 1, Tasks: []*scheduleTask{}}
	later := scheduleFileDoc{Version: 1, Tasks: []*scheduleTask{}, Posted: s.posted}
	for _, t := range s.tasks {
		old, rest := t.known()
		if old != nil {
			known.Tasks = append(known.Tasks, old)
		}
		later.Tasks = append(later.Tasks, rest)
	}
	paths := [2]string{s.path, filepath.Join(filepath.Dir(s.path), routineFile)}
	order := []int{1, 0}
	if slices.ContainsFunc(known.Tasks, func(t *scheduleTask) bool { return !bytes.Contains(s.saved[0], []byte(t.ID)) }) {
		order = []int{0, 1} // a routine that moves is in both files for a moment, never in none
	}
	for _, i := range order {
		data, err := json.MarshalIndent([]scheduleFileDoc{known, later}[i], "", "  ")
		if err != nil {
			return err
		}
		if data = append(data, '\n'); bytes.Equal(data, s.saved[i]) {
			continue
		}
		if err := writePrivateFile(paths[i], data); err != nil {
			return err
		}
		s.saved[i] = data
	}
	return nil
}
