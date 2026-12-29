package main

// Routines, from the agent's side. They are the same ones as on the Routines
// page: Hermes' own schedules stay off, so there is one list.

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"time"
)

// routineBook is where routines are kept and run. The scheduler is one.
type routineBook interface {
	apply(scheduleRequest) error
	tasksNow() []scheduleTaskJSON
}

func (s *server) routineBook() (routineBook, error) {
	if s.workspace.routines == nil {
		return nil, plainError("Routines aren't available right now.")
	}
	return s.workspace.routines, nil
}

// routineTiming is when a routine runs, in the owner's own time.
type routineTiming struct {
	Repeat       string   `json:"repeat,omitempty" enum:"once|every|daily|weekdays|weekly|monthly" doc:"How often it runs. every needs every_minutes."`
	Start        string   `json:"start,omitempty" doc:"The first run as a local date and time, like 2027-01-04T09:00. Its time of day, weekday and day of the month are the ones that repeat."`
	EveryMinutes int      `json:"every_minutes,omitempty" doc:"With repeat every: how many minutes, at least 1."`
	Days         []string `json:"days,omitempty" doc:"With repeat weekly: the days, like mon and thu."`
	SecondTime   string   `json:"second_time,omitempty" doc:"With repeat daily: a second, later time of day, like 17:30."`
	TimeZone     string   `json:"time_zone,omitempty" doc:"An IANA time zone. Your owner's is used without it."`
	Schedule     string   `json:"schedule,omitempty" doc:"Instead of repeat and start, the schedule as text: every 30m; a cron line like 0 8 * * 1-5, several apart by ;; or 2h or 2027-01-04T09:00 to run once."`
}

// routineResults is where a routine's results go and what it looks at first.
type routineResults struct {
	Channel     *string `json:"channel,omitempty" doc:"A channel your owner connected that gets each result as well: imessage, telegram, slack, discord, buzz or whatsapp_cloud. Empty for none."`
	NoUpdates   *bool   `json:"no_updates,omitempty" doc:"true keeps results off the Updates page."`
	Check       string  `json:"check,omitempty" enum:"none|script|script_only|monitor_script|monitor_url" doc:"Look at something first, without waking you. script: what it prints is handed to you, and nothing printed or a last line of {\"wakeAgent\": false} lets you sleep. script_only: what it prints is the result. monitor_script and monitor_url: you wake when the output or the page changed."`
	CheckTarget string  `json:"check_target,omitempty" doc:"With check: the file's name in ~/scripts, or the page's address for monitor_url."`
}

func (a routineResults) put(req *scheduleRequest) {
	req.Delivery, req.NoUpdates = a.Channel, a.NoUpdates
	if a.Check == "none" {
		req.Check = &routineCheck{}
	} else if a.Check != "" {
		req.Check = &routineCheck{Kind: a.Check, Target: a.CheckTarget}
	}
}

type newRoutine struct {
	Name   string `json:"name" doc:"A short name your owner will recognise."`
	Prompt string `json:"prompt" doc:"What to do on every run, complete in itself: a run starts without this conversation."`
	routineTiming
	routineResults
}

type routineChange struct {
	ID     string `json:"id" doc:"From list_routines."`
	Name   string `json:"name,omitempty"`
	Prompt string `json:"prompt,omitempty"`
	routineTiming
	routineResults
	Paused *bool `json:"paused,omitempty" doc:"true pauses it, false starts it again."`
}

type routineID struct {
	ID string `json:"id" doc:"From list_routines."`
}

func init() {
	addTool("list_routines", "List your routines: what they do, when they run next and how the last run went.", func(_ context.Context, s *server, _ struct{}) (any, error) {
		book, err := s.routineBook()
		if err != nil {
			return nil, err
		}
		list := []map[string]any{}
		for _, t := range book.tasksNow() {
			list = append(list, routineView(t))
		}
		return map[string]any{"routines": list}, nil
	})
	addTool("create_routine", "Set up a task that you run by yourself later or on a schedule. Your owner sees it under Routines, and each result on Updates. Only make one they asked for or agreed to.", createRoutine)
	addTool("update_routine", "Change a routine, pause it or start it again. Leave out what stays the same.", changeRoutine)
	addTool("run_routine", "Run a routine now, besides its schedule. The result goes to Updates.", func(_ context.Context, s *server, a routineID) (any, error) {
		return s.useRoutine(scheduleRequest{Action: "run", ID: &a.ID}, "It is running now.")
	})
	addTool("delete_routine", "Delete a routine for good. Ask your owner first unless they told you to.", func(_ context.Context, s *server, a routineID) (any, error) {
		return s.useRoutine(scheduleRequest{Action: "delete", ID: &a.ID}, "It is deleted.")
	})
}

func (s *server) useRoutine(req scheduleRequest, said string) (any, error) {
	book, err := s.routineBook()
	if err != nil {
		return nil, err
	}
	if err := book.apply(req); err != nil {
		return nil, err
	}
	s.publish(map[string]any{"type": "routine", "id": *req.ID})
	return said, nil
}

func createRoutine(_ context.Context, s *server, a newRoutine) (any, error) {
	book, err := s.routineBook()
	if err != nil {
		return nil, err
	}
	if a.Repeat == "" && a.Schedule == "" {
		return nil, plainError("Choose how often it repeats, or once.")
	}
	req := scheduleRequest{Action: "create", Name: &a.Name, Prompt: &a.Prompt, newID: randomID()}
	if a.Start == "" && a.Repeat == scheduleFreqEvery {
		at := isoUTC(time.Now().Add(time.Duration(a.EveryMinutes) * time.Minute))
		req.At = &at
	}
	if err := a.fill(&req, s.agents.owner.zone(), ""); err != nil {
		return nil, err
	}
	a.put(&req)
	if err := s.canReach(a.Channel); err != nil {
		return nil, err
	}
	if err := book.apply(req); err != nil {
		return nil, err
	}
	s.publish(map[string]any{"type": "routine", "id": req.newID})
	return s.oneRoutine(book, req.newID)
}

func changeRoutine(_ context.Context, s *server, a routineChange) (any, error) {
	book, err := s.routineBook()
	if err != nil {
		return nil, err
	}
	at := slices.IndexFunc(book.tasksNow(), func(t scheduleTaskJSON) bool { return t.ID == a.ID })
	if at < 0 {
		return nil, plainError("There is no routine with this ID. Look it up with list_routines.")
	}
	old := book.tasksNow()[at]
	req := scheduleRequest{Action: "update", ID: &a.ID}
	if a.Name != "" {
		req.Name = &a.Name
	}
	if a.Prompt != "" {
		req.Prompt = &a.Prompt
	}
	if err := a.fill(&req, cmp.Or(old.TimeZone, "UTC"), old.Frequency); err != nil {
		return nil, err
	}
	a.put(&req)
	if err := s.canReach(a.Channel); err != nil {
		return nil, err
	}
	if req != (scheduleRequest{Action: "update", ID: &a.ID}) {
		if err := book.apply(req); err != nil {
			return nil, err
		}
	}
	if a.Paused != nil {
		action := "resume"
		if *a.Paused {
			action = "pause"
		}
		if err := book.apply(scheduleRequest{Action: action, ID: &a.ID}); err != nil {
			return nil, err
		}
	}
	s.publish(map[string]any{"type": "routine", "id": a.ID})
	return s.oneRoutine(book, a.ID)
}

var weekdayNames = []string{"sun", "mon", "tue", "wed", "thu", "fri", "sat"}

func (a routineTiming) fill(req *scheduleRequest, zone, frequency string) error {
	zone = cmp.Or(a.TimeZone, zone, "UTC")
	if a.Schedule != "" {
		req.Schedule, req.TimeZone = &a.Schedule, &zone
		return nil
	}
	if a.Repeat != "" {
		req.Frequency, frequency = &a.Repeat, a.Repeat
	}
	if a.Start != "" {
		loc, err := scheduleZone(zone)
		if err != nil {
			return err
		}
		wall, err := time.Parse("2006-01-02T15:04", strings.TrimSuffix(a.Start, ":00"))
		if err != nil {
			wall, err = time.Parse("2006-01-02T15:04", a.Start)
		}
		if err != nil {
			return plainError("start must be a local date and time like 2027-01-04T09:00.")
		}
		at, ok := scheduleWallTime(wall, loc)
		if !ok {
			return plainError("This time doesn't exist in " + zone + ": the clocks change then.")
		}
		text := isoUTC(at)
		req.At = &text
	}
	if req.At != nil || a.TimeZone != "" {
		req.TimeZone = &zone
	}
	if a.EveryMinutes != 0 {
		req.Every = &a.EveryMinutes
	}
	if a.SecondTime != "" {
		req.SecondTime = &a.SecondTime
	}
	if len(a.Days) > 0 {
		if frequency != scheduleFreqWeekly {
			return plainError("days needs repeat weekly.")
		}
		days := []int{}
		for _, name := range a.Days {
			day := slices.IndexFunc(weekdayNames, func(short string) bool { return strings.HasPrefix(strings.ToLower(name), short) })
			if day < 0 {
				return plainError(fmt.Sprintf("%q isn't a day of the week.", name))
			}
			days = append(days, day)
		}
		req.Days = &days
	}
	return nil
}

func (s *server) oneRoutine(book routineBook, id string) (any, error) {
	for _, t := range book.tasksNow() {
		if t.ID == id {
			return routineView(t), nil
		}
	}
	return nil, plainError("This routine is no longer there.")
}

// routineView has times in the routine's own zone: that is how the agent
// talks about them.
func routineView(t scheduleTaskJSON) map[string]any {
	loc, err := scheduleZone(t.TimeZone)
	if err != nil {
		loc = time.UTC
	}
	local := func(iso string) string {
		at, _ := time.Parse(time.RFC3339, iso)
		return at.In(loc).Format("Mon 2006-01-02 15:04")
	}
	view := map[string]any{"id": t.ID, "name": t.Name, "prompt": t.Prompt, "repeat": t.Frequency, "schedule": t.Schedule, "start": local(t.At),
		"time_zone": loc.String(), "paused": !t.Enabled, "running": t.Running}
	if t.NextRun != nil {
		view["next_run"] = local(*t.NextRun)
	}
	if t.Every != 0 {
		view["every_minutes"] = t.Every
	}
	if t.SecondTime != "" {
		view["second_time"] = t.SecondTime
	}
	if len(t.Days) > 0 {
		days := []string{}
		for _, d := range t.Days {
			days = append(days, weekdayNames[d])
		}
		view["days"] = days
	}
	if t.Delivery != "" {
		view["channel"] = t.Delivery
	}
	if t.NoUpdates {
		view["no_updates"] = true
	}
	if t.Check != nil {
		view["check"], view["check_target"] = t.Check.Kind, t.Check.Target
	}
	if len(t.Runs) > 0 {
		view["last_run"] = map[string]string{"at": local(t.Runs[0].StartedAt), "status": t.Runs[0].Status, "result": limitText(t.Runs[0].Output, 1000)}
	}
	return view
}
