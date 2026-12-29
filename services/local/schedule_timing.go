package main

import (
	"errors"
	"net/http"
	"slices"
	"time"
	_ "time/tzdata" // The minimal local server image has no system zoneinfo.
)

// Of an interval, in minutes.
const (
	scheduleMinEvery = 1
	scheduleMaxEvery = 366 * 24 * 60
)

func scheduleZone(name string) (*time.Location, error) {
	if name == "" { // Earlier schedules always followed UTC.
		return time.UTC, nil
	}
	loc, err := time.LoadLocation(name)
	if name == "Local" || err != nil {
		return nil, badSchedule("Choose a valid IANA time zone.")
	}
	return loc, nil
}

// wall holds the desired calendar fields in UTC, not an instant. Try the
// offsets on both sides of a transition. Skip a gap, fire once at the
// earlier instant in a fold, including zones with non-hour transitions.
func scheduleWallTime(wall time.Time, loc *time.Location) (time.Time, bool) {
	var first time.Time
	for _, delta := range []time.Duration{-24 * time.Hour, 0, 24 * time.Hour} {
		_, offset := wall.Add(delta).In(loc).Zone()
		candidate := wall.Add(-time.Duration(offset) * time.Second)
		_, actual := candidate.In(loc).Zone()
		if actual == offset && (first.IsZero() || candidate.Before(first)) {
			first = candidate
		}
	}
	return first, !first.IsZero()
}

// secondWallTime is the later instant with these calendar fields when the
// clocks go back over them, and the first one otherwise.
func secondWallTime(wall, first time.Time, loc *time.Location) time.Time {
	_, offset := wall.Add(24 * time.Hour).In(loc).Zone()
	second := wall.Add(-time.Duration(offset) * time.Second)
	if _, actual := second.In(loc).Zone(); actual == offset && second.After(first) {
		return second
	}
	return first
}

func (t *scheduleTask) validateOptions(mode string) error {
	loc, err := scheduleZone(t.TimeZone)
	if err != nil {
		return err
	}
	if t.SecondTime != "" {
		second, err := time.Parse("15:04", t.SecondTime)
		if err != nil || t.Frequency != scheduleFreqDaily || second.Format("15:04") != t.SecondTime || t.SecondTime <= t.At.In(loc).Format("15:04") {
			return badSchedule("Choose a second daily time later than the first.")
		}
	}
	if len(t.Days) > 0 && (t.Frequency != scheduleFreqWeekly || slices.Min(t.Days) < 0 || slices.Max(t.Days) > 6) {
		return badSchedule("Choose days of the week for a weekly routine.")
	}
	if t.Frequency == scheduleFreqEvery && (t.Every < scheduleMinEvery || t.Every > scheduleMaxEvery) || t.Frequency != scheduleFreqEvery && t.Every != 0 {
		return badSchedule("Choose an interval from every minute to once a year.")
	}
	if t.Frequency == scheduleFreqCron {
		if lines, err := parseCrons(t.Cron); err != nil || nextCron(lines, t.At, loc).IsZero() {
			return badSchedule(badScheduleText)
		}
	} else if t.Cron != "" {
		return badSchedule(badScheduleText)
	}
	if t.Check != nil {
		if mode == "replay" {
			return badSchedule("Checks need a live agent.")
		}
		if err := t.Check.validate(); err != nil {
			return err
		}
	}
	if t.Delivery == "" && t.PairingID == "" {
		return nil
	}
	if mode != "managed" || !routineChannel(t.Delivery) || (t.PairingID != "" && (t.Delivery != "telegram" || !telegramPairID.MatchString(t.PairingID))) {
		return badSchedule("Choose one of your connected channels, or Updates only.")
	}
	return nil
}

// nextSlot is the first run after a moment. It is zero for a cron schedule
// with none left.
func (t *scheduleTask) nextSlot(after time.Time) time.Time {
	if t.Frequency == scheduleFreqCron {
		lines, _ := parseCrons(t.Cron) // checked before it was saved
		loc, _ := scheduleZone(t.TimeZone)
		if after.Before(t.At) {
			after = t.At
		}
		return nextCron(lines, after, loc)
	}
	if t.Frequency == scheduleFreqEvery {
		every := time.Duration(t.Every) * time.Minute
		if after.Before(t.At) {
			return t.At
		}
		return t.At.Add((after.Sub(t.At)/every + 1) * every)
	}
	loc, _ := scheduleZone(t.TimeZone) // validated on load and before save
	start := t.At.In(loc)
	base := after.In(loc)
	if start.After(base) {
		base = start
	}
	day := time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, time.UTC)
	clocks := []time.Time{start}
	if t.SecondTime != "" {
		second, _ := time.Parse("15:04", t.SecondTime)
		clocks = append(clocks, second)
	}
	for ; ; day = day.AddDate(0, 0, 1) {
		if !t.runsOn(day, start) {
			continue
		}
		for _, clock := range clocks {
			wall := time.Date(day.Year(), day.Month(), day.Day(), clock.Hour(), clock.Minute(), clock.Second(), 0, time.UTC)
			if slot, ok := scheduleWallTime(wall, loc); ok && !slot.Before(t.At) && slot.After(after) {
				return slot
			}
		}
	}
}

// runsOn says whether the routine has a slot on this day.
func (t *scheduleTask) runsOn(day, start time.Time) bool {
	switch t.Frequency {
	case scheduleFreqWeekdays:
		return !isWeekend(day)
	case scheduleFreqWeekly:
		if len(t.Days) > 0 {
			return slices.Contains(t.Days, int(day.Weekday()))
		}
		return day.Weekday() == start.Weekday()
	case scheduleFreqMonthly:
		// A month without that day runs on its last one.
		last := time.Date(day.Year(), day.Month()+1, 0, 0, 0, 0, 0, time.UTC).Day()
		return day.Day() == min(start.Day(), last)
	}
	return true
}

func (t *scheduleTask) firstRun(now time.Time) (time.Time, error) {
	if t.Frequency == scheduleFreqOnce {
		if !t.At.After(now) {
			return time.Time{}, errors.New("at must be in the future for a one-time task")
		}
		return t.At, nil
	}
	return t.nextSlot(now), nil
}

// Preview resolves the wall time on the server so the editor and timer
// always use the same timezone database and DST policy. It never starts a run.
func (s *scheduler) preview(w http.ResponseWriter, req scheduleRequest) error {
	if s.mode == "external" {
		return &scheduleError{http.StatusConflict, "Schedules are not available for an external agent."}
	}
	if req.LocalAt == nil || req.TimeZone == nil || req.Frequency == nil || req.Name != nil || req.Prompt != nil || req.ID != nil || req.At != nil || req.ConfirmLive != nil || req.Delivery != nil || req.PairingID != nil || validScheduleFrequency(*req.Frequency) != nil {
		return badSchedule("Preview needs a start time, frequency and time zone.")
	}
	loc, err := scheduleZone(*req.TimeZone)
	if err != nil {
		return err
	}
	wall, err := time.Parse("2006-01-02T15:04", *req.LocalAt)
	if err != nil || wall.Year() < 2000 || wall.Year() > 9998 {
		return badSchedule("Choose a valid start date and time.")
	}
	at, ok := scheduleWallTime(wall, loc)
	if !ok || at.Year() < 2000 {
		return badSchedule("This time does not exist in the selected time zone. Choose another start.")
	}
	t := scheduleTask{At: at, TimeZone: *req.TimeZone, Frequency: *req.Frequency}
	if req.SecondTime != nil {
		t.SecondTime = *req.SecondTime
	}
	if req.Days != nil {
		t.Days = *req.Days
	}
	if req.Every != nil {
		t.Every = *req.Every
	}
	if err := t.validateOptions(s.mode); err != nil {
		return err
	}
	next, err := t.firstRun(s.clock())
	if err != nil {
		return badSchedule("Choose a start time in the future.")
	}
	runs := []string{isoUTC(next)}
	if t.Frequency != scheduleFreqOnce {
		for len(runs) < 3 {
			next = t.nextSlot(next)
			runs = append(runs, isoUTC(next))
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"at": isoUTC(at), "upcoming": runs})
	return nil
}
