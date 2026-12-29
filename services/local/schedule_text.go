package main

// Schedules as people and agents write them: "every 30m", "2h", a date and
// time, or a cron line such as "0 8 * * 1-5". Clock times are always in the
// routine's own time zone.

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	scheduleFreqCron = "cron"
	scheduleMaxCrons = 4   // lines in one schedule, apart by ;
	scheduleMaxText  = 200 // characters
	cronHorizon      = 9 * 366
	everyHour        = 1<<24 - 1 // cronLine.hour of *
)

const badScheduleText = "Write the schedule like “every 30m”, “0 9 * * *”, “2h” or “2027-01-04T09:00”."

var (
	intervalPattern = regexp.MustCompile(`^(\d{1,4})\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$`)
	cronNames       = [2][]string{
		{"jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"},
		{"sun", "mon", "tue", "wed", "thu", "fri", "sat"},
	}
	cronWords = map[string]string{"@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *"}
)

// scheduleTiming is when a routine runs, read from text.
type scheduleTiming struct {
	frequency string
	at        time.Time
	every     int
	cron      string
}

func readInterval(text string) (minutes int, ok bool) {
	match := intervalPattern.FindStringSubmatch(text)
	if match == nil {
		return 0, false
	}
	n, _ := strconv.Atoi(match[1])
	return n * map[byte]int{'m': 1, 'h': 60, 'd': 24 * 60, 'w': 7 * 24 * 60}[match[2][0]], n > 0
}

func parseScheduleText(text string, now time.Time, loc *time.Location) (scheduleTiming, error) {
	text = strings.Join(strings.Fields(text), " ")
	lower := strings.ToLower(text)
	if text == "" || len(text) > scheduleMaxText {
		return scheduleTiming{}, badSchedule(badScheduleText)
	}
	if rest, ok := strings.CutPrefix(lower, "every "); ok {
		if !strings.ContainsAny(rest[:1], "0123456789") {
			rest = "1 " + rest // "every hour"
		}
		minutes, ok := readInterval(rest)
		if !ok {
			return scheduleTiming{}, badSchedule(badScheduleText)
		}
		return scheduleTiming{frequency: scheduleFreqEvery, every: minutes, at: now.Add(time.Duration(minutes) * time.Minute)}, nil
	}
	if minutes, ok := readInterval(strings.TrimPrefix(lower, "in ")); ok {
		return scheduleTiming{frequency: scheduleFreqOnce, at: now.Add(time.Duration(minutes) * time.Minute)}, nil
	}
	if at, ok := parseLocalTime(text, loc); ok {
		return scheduleTiming{frequency: scheduleFreqOnce, at: at}, nil
	}
	if _, err := parseCrons(lower); err != nil {
		return scheduleTiming{}, badSchedule(badScheduleText)
	}
	return scheduleTiming{frequency: scheduleFreqCron, cron: lower, at: now}, nil
}

// comes says whether there is a run at all after now.
func (t scheduleTiming) comes(now time.Time, loc *time.Location) bool {
	switch t.frequency {
	case scheduleFreqOnce:
		return t.at.After(now)
	case scheduleFreqCron:
		lines, err := parseCrons(t.cron)
		return err == nil && !nextCron(lines, now, loc).IsZero()
	}
	return true
}

// parseLocalTime reads a date and time. One without an offset is local.
func parseLocalTime(text string, loc *time.Location) (time.Time, bool) {
	text = strings.Replace(text, " ", "T", 1)
	if at, err := time.Parse(time.RFC3339, text); err == nil {
		return at.UTC().Truncate(time.Second), at.Year() >= 2000
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02T15:04"} {
		if wall, err := time.Parse(layout, text); err == nil && wall.Year() >= 2000 && wall.Year() < 9999 {
			return scheduleWallTime(wall, loc)
		}
	}
	return time.Time{}, false
}

// cronLine has a bit for each value a field allows.
type cronLine struct {
	minute, hour, day, month, weekday uint64
	lastDay                           bool // L: the last day of the month
	anyDay, anyWeekday                bool
}

func parseCrons(text string) ([]cronLine, error) {
	var lines []cronLine
	for part := range strings.SplitSeq(text, ";") {
		part = strings.TrimSpace(part)
		line, err := parseCron(cmp.Or(cronWords[part], part))
		if err != nil {
			return nil, err
		}
		lines = append(lines, line)
	}
	if len(lines) > scheduleMaxCrons {
		return nil, errors.New("too many cron lines")
	}
	return lines, nil
}

func parseCron(text string) (c cronLine, err error) {
	f := strings.Fields(strings.ToLower(text))
	if len(f) != 5 {
		return c, errors.New("a cron line has five fields")
	}
	if f[2] == "l" {
		c.lastDay, f[2] = true, "31-31"
	}
	for i, field := range []struct {
		into     *uint64
		min, max int
		names    []string
	}{{&c.minute, 0, 59, nil}, {&c.hour, 0, 23, nil}, {&c.day, 1, 31, nil}, {&c.month, 1, 12, cronNames[0]}, {&c.weekday, 0, 7, cronNames[1]}} {
		if *field.into, err = cronField(f[i], field.min, field.max, field.names); err != nil {
			return c, err
		}
	}
	if c.weekday&(1<<7) != 0 {
		c.weekday |= 1 // 7 is Sunday too
	}
	c.anyDay, c.anyWeekday = strings.HasPrefix(f[2], "*"), strings.HasPrefix(f[4], "*")
	return c, nil
}

func cronField(text string, low, high int, names []string) (bits uint64, err error) {
	value := func(v string) (int, error) {
		if i := slices.Index(names, v); i >= 0 {
			return i + low, nil
		}
		n, err := strconv.Atoi(v)
		if err != nil || n < low || n > high || strings.HasPrefix(v, "+") {
			return 0, errors.New("a cron value is out of range")
		}
		return n, nil
	}
	for part := range strings.SplitSeq(text, ",") {
		span, by, stepped := strings.Cut(part, "/")
		step, from, to := 1, low, high
		if stepped {
			if step, err = strconv.Atoi(by); err != nil || step < 1 || step > high {
				return 0, errors.New("a cron step is out of range")
			}
		}
		if span != "*" {
			first, last, isRange := strings.Cut(span, "-")
			if from, err = value(first); err != nil {
				return 0, err
			}
			if isRange {
				if to, err = value(last); err != nil {
					return 0, err
				}
			} else if !stepped {
				to = from
			}
			if from > to {
				return 0, errors.New("a cron range is backwards")
			}
		}
		for v := from; v <= to; v += step {
			bits |= 1 << v
		}
	}
	return bits, nil
}

func (c cronLine) runsOn(day time.Time) bool {
	if c.month&(1<<int(day.Month())) == 0 {
		return false
	}
	byDay := c.day&(1<<day.Day()) != 0
	if c.lastDay {
		byDay = day.AddDate(0, 0, 1).Day() == 1
	}
	byWeekday := c.weekday&(1<<int(day.Weekday())) != 0
	if c.anyDay || c.anyWeekday {
		return byDay && byWeekday
	}
	return byDay || byWeekday // cron's own rule when both are chosen
}

// nextCron is the first slot after a moment, or zero when there is none for
// years.
func nextCron(lines []cronLine, after time.Time, loc *time.Location) time.Time {
	base := after.In(loc)
	day := time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, time.UTC)
	for range cronHorizon {
		var first time.Time
		for _, c := range lines {
			if !c.runsOn(day) {
				continue
			}
			if slot, ok := c.firstOn(day, after, loc); ok && (first.IsZero() || slot.Before(first)) {
				first = slot
			}
		}
		if !first.IsZero() {
			return first
		}
		day = day.AddDate(0, 0, 1)
	}
	return time.Time{}
}

func (c cronLine) firstOn(day, after time.Time, loc *time.Location) (time.Time, bool) {
	for hour := range 24 {
		if c.hour&(1<<hour) == 0 {
			continue
		}
		var first time.Time
		for minute := range 60 {
			if c.minute&(1<<minute) == 0 {
				continue
			}
			wall := time.Date(day.Year(), day.Month(), day.Day(), hour, minute, 0, 0, time.UTC)
			slot, ok := scheduleWallTime(wall, loc)
			// An hour that comes twice in autumn counts twice for a schedule
			// that runs in every hour, and once for one with a time of day.
			if ok && c.hour == everyHour && !slot.After(after) {
				slot = secondWallTime(wall, slot, loc)
			}
			if ok && slot.After(after) && (first.IsZero() || slot.Before(first)) {
				first = slot
			}
		}
		if !first.IsZero() {
			return first, true
		}
	}
	return time.Time{}, false
}

// scheduleText is the routine's schedule in the same words an owner may type.
func (t *scheduleTask) scheduleText() string {
	loc, err := scheduleZone(t.TimeZone)
	if err != nil {
		loc = time.UTC
	}
	start := t.At.In(loc)
	clock := fmt.Sprintf("%d %d", start.Minute(), start.Hour())
	switch t.Frequency {
	case scheduleFreqCron:
		return t.Cron
	case scheduleFreqOnce:
		return start.Format("2006-01-02T15:04")
	case scheduleFreqEvery:
		return "every " + shortSpan(t.Every)
	case scheduleFreqWeekdays:
		return clock + " * * 1-5"
	case scheduleFreqWeekly:
		days := t.Days
		if len(days) == 0 {
			days = []int{int(start.Weekday())}
		}
		text := make([]string, len(days))
		for i, d := range days {
			text[i] = strconv.Itoa(d)
		}
		return clock + " * * " + strings.Join(text, ",")
	case scheduleFreqMonthly:
		if start.Day() == 31 {
			return clock + " L * *"
		}
		return fmt.Sprintf("%s %d * *", clock, start.Day())
	}
	text := clock + " * * *"
	if second, err := time.Parse("15:04", t.SecondTime); err == nil {
		text += fmt.Sprintf("; %d %d * * *", second.Minute(), second.Hour())
	}
	return text
}

func shortSpan(minutes int) string {
	for _, unit := range []struct {
		size int
		name string
	}{{24 * 60, "d"}, {60, "h"}} {
		if minutes >= unit.size && minutes%unit.size == 0 {
			return strconv.Itoa(minutes/unit.size) + unit.name
		}
	}
	return strconv.Itoa(minutes) + "m"
}

// lastMissed is the latest slot from the planned one up to now.
func (t *scheduleTask) lastMissed(planned, now time.Time) time.Time {
	if t.Frequency == scheduleFreqOnce {
		return planned
	}
	for _, back := range []time.Duration{time.Hour, 24 * time.Hour, 8 * 24 * time.Hour, 32 * 24 * time.Hour} {
		from := now.Add(-back)
		if from.Before(planned) {
			from = planned.Add(-time.Second)
		}
		slot := t.nextSlot(from)
		if slot.IsZero() || slot.After(now) {
			continue
		}
		for {
			next := t.nextSlot(slot)
			if next.IsZero() || next.After(now) {
				return slot
			}
			slot = next
		}
	}
	return planned
}

// worthCatchingUp says whether a run that was missed is still useful: it is
// closer to its own time than to the next one's. A one-time routine has a day.
func (t *scheduleTask) worthCatchingUp(missed, now time.Time) bool {
	if t.Frequency == scheduleFreqOnce {
		return now.Sub(missed) <= 24*time.Hour
	}
	next := t.nextSlot(now)
	return !next.IsZero() && now.Sub(missed) <= next.Sub(now)
}
