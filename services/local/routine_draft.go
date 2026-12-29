package main

// Routines from plain words. The owner says what they want and when, and the
// agent drafts the routine in one hidden turn. Nothing is created until the
// owner says yes to the draft.

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	draftTimeout     = 150 * time.Second
	draftTextMax     = 2000
	draftNameMax     = 80
	draftWhenMax     = 200
	draftSummaryMax  = 600
	draftPromptMax   = 5000
	draftNeedsMax    = 300
	draftQuestionMax = 500
	draftUpdates     = "azaris" // the Updates page, where the agent names a channel
)

var draftID = regexp.MustCompile(`^[0-9a-f]{16}$`)

type routineDraft struct {
	Name     string        `json:"name"`
	Schedule string        `json:"schedule"`
	TimeZone string        `json:"timeZone"`
	When     string        `json:"when"`
	Summary  string        `json:"summary"`
	Prompt   string        `json:"prompt"`
	Channel  string        `json:"channel"` // "" is Updates only
	Check    *routineCheck `json:"check,omitempty"`
	Needs    string        `json:"needs,omitempty"`
}

// draftAnswer is a draft, a question, a routine the agent made after all, or
// what went wrong, with the agent's own words when it had any.
type draftAnswer struct {
	ID       string            `json:"draftId"`
	Draft    *routineDraft     `json:"draft,omitempty"`
	Question string            `json:"question,omitempty"`
	Created  map[string]string `json:"created,omitempty"`
	Error    string            `json:"error,omitempty"`
	Reply    string            `json:"reply,omitempty"`
}

func init() {
	// The agent may take a while, so this must not hold up anything else.
	handle("/api/routines/draft", route{stream: true, serve: (*server).handleRoutineDraft})
}

func (s *server) handleRoutineDraft(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text     string `json:"text"`
		ID       string `json:"draftId"` // of the draft this changes or answers
		TimeZone string `json:"timeZone"`
	}
	if !readBody(w, r, 16<<10, &req) {
		return
	}
	req.Text = strings.TrimSpace(req.Text)
	if req.Text == "" || utf8.RuneCountInString(req.Text) > draftTextMax || (req.ID != "" && !draftID.MatchString(req.ID)) {
		writeError(w, 400, fmt.Sprintf("Say what the routine should do, in up to %d characters.", draftTextMax))
		return
	}
	book, err := s.routineBook()
	if err != nil || s.workspace.routines.mode == "external" {
		writeError(w, 409, "Routines aren't available for this agent.")
		return
	}
	zone := cmp.Or(s.agents.owner.zone(), req.TimeZone, "UTC")
	if _, err := scheduleZone(zone); err != nil {
		zone = "UTC"
	}
	ctx, cancel := context.WithTimeout(r.Context(), draftTimeout)
	defer cancel()
	writeJSON(w, 200, s.draftRoutine(ctx, book, req.Text, cmp.Or(req.ID, randomID()[:16]), zone))
}

func (s *server) draftRoutine(ctx context.Context, book routineBook, text, id, zone string) draftAnswer {
	if s.backend.Mode() == "replay" {
		return draftAnswer{ID: id, Draft: sampleDraft(text, zone)}
	}
	before := map[string]bool{}
	for _, t := range book.tasksNow() {
		before[t.ID] = true
	}
	reply, end := s.quietTurn(ctx, draftSession+id, "[Azaris] Draft a routine from your owner's words on the Routines page. Their words:\n\n"+text, s.draftInstructions(zone))
	// A routine the agent made anyway is the routine.
	for _, t := range book.tasksNow() {
		if !before[t.ID] {
			return draftAnswer{ID: id, Created: map[string]string{"id": t.ID, "name": t.Name}}
		}
	}
	if end.Type != "done" {
		trouble := "Your agent took too long to draft this. Try again, or ask in chat."
		if ctx.Err() == nil {
			trouble = "Your agent couldn't draft this. Try again, or ask in chat."
			if end.Err != nil {
				trouble = strings.TrimSpace(end.Err.Message + " " + end.Err.Fix)
			}
		}
		return draftAnswer{ID: id, Error: trouble}
	}
	answer := readDraft(reply, zone, s.reachable(), time.Now())
	answer.ID = id
	return answer
}

// quietTurn asks the agent something outside every chat. Nobody can approve
// anything in it.
func (s *server) quietTurn(ctx context.Context, session, message, instructions string) (string, event) {
	if m, ok := s.backend.(*managedRuntime); ok {
		if !m.configured() {
			return "", appError("provider_missing", msgNotSetUp)
		}
		if m.isOff() {
			return "", appError("agent_stopped", "Your agent is stopped.")
		}
		if !m.beginTurn(ctx, readyWait) {
			return "", evUnreachable
		}
		defer m.endTurn()
	}
	var reply strings.Builder
	stream := &activityStream{
		background: true, instructions: instructions, key: newUUID(),
		reset:   reply.Reset,
		started: func(string) error { return nil },
		tool:    func(_, _, _ string) { reply.Reset() }, // only what it says last counts
		result:  func(string, bool) {},
		thought: func(string) {},
		settle:  func(string) {},
		ask: func(p prompt) {
			answer := nobodyHere
			if p.approval {
				answer = "deny"
			} else if p.secret {
				answer = ""
			}
			go func() {
				ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
				defer cancel()
				p.respond(ctx, answer)
			}()
		},
	}
	end := s.backend.Reply(context.WithValue(ctx, activityKey{}, stream), session, message, func(text string) error {
		if reply.Len() < 1<<20 {
			reply.WriteString(text)
		}
		return nil
	})
	return reply.String(), end
}

func (s *server) draftInstructions(zone string) string {
	var b strings.Builder
	b.WriteString(`Your owner is on the Routines page in Azaris and has said, in their own words, what they want you to do by yourself on a schedule. In this turn you draft that routine. Nothing is created until they say yes to your draft on the page.

For this turn only:
- Do not create, change, pause, run or delete any routine.
- Do not call connected apps, read the web or message your owner. Your reply goes to the page.
`)
	if s.workspace.onComputer != nil {
		b.WriteString("- Do not run any script. If the routine needs a check, you may write its script to " + scriptFolder + "/ under a name that says what it watches. Write the file only. Its first run comes right after your owner says yes.\n")
	}
	b.WriteString("\nA plain routine wakes you on every run, so keep it hourly or slower unless your owner asked for more.")
	if s.workspace.onComputer != nil {
		b.WriteString(` For something that has to be looked at often, use a check. It runs without you and wakes you only when something is new:
- "script": what the script prints is handed to you. When it prints nothing, or its last line is {"wakeAgent": false}, you are not woken.
- "script_only": what the script prints is the result itself. You are never woken.
- "monitor_script": you are woken when what the script prints is different from last time.
- "monitor_url": you are woken when the text of a public page changed.
Scripts are Python, bash or Node and must need nothing that isn't installed yet.`)
	}
	fmt.Fprintf(&b, "\n\nClock times are your owner's own, in %s. It is %s there now.\n", zone, localNow(zone))
	b.WriteString("Schedule: \"every 30m\" or \"every 2h\" repeats; a five-field cron expression like \"0 8 * * 1-5\" runs on the clock; \"2h\" or a date and time like \"2027-01-04T09:00\" runs once.\n\n")
	offered := []string{`"` + draftUpdates + `"`}
	for _, c := range s.reachable() {
		offered = append(offered, `"`+c+`"`)
	}
	b.WriteString("Where results go: Azaris delivers what each run answers. \"" + draftUpdates + "\" puts it on the owner's Updates page; a channel's name sends it there as well. The prompt must not tell you to message the owner yourself.\n\n" +
		"Reply with exactly one JSON object and nothing else:\n" +
		`{"name": "...", "schedule": "...", "when": "...", "summary": "...", "prompt": "...", "channel": "...", "check": null, "needs": ""}` + "\n" +
		"- name: two to four words your owner will recognise.\n" +
		"- when: when it runs, in plain words, like \"Every weekday at 8:00 AM\".\n" +
		"- summary: one or two sentences to your owner about what you will do each run and what they get. Never say cron, script, API or tokens.\n" +
		"- prompt: the standing instructions you wake up to on each run. They stand on their own, because a run knows nothing of this conversation, and say to answer [SILENT] when there is nothing for your owner.\n" +
		"- channel: one of " + strings.Join(offered, ", ") + ".\n")
	if s.workspace.onComputer != nil {
		b.WriteString(`- check: null for a plain routine; otherwise {"kind": "script" | "script_only" | "monitor_script" | "monitor_url", "target": the file's name in ` + scriptFolder + `, or the page's address for monitor_url}.` + "\n")
	} else {
		b.WriteString("- check: always null.\n")
	}
	b.WriteString("- needs: one short sentence when something must be connected or set up first, otherwise \"\".\n\n" +
		"If you can't draft it without an answer from your owner (which page, what time), reply with {\"question\": \"one short question\"} instead.")
	return b.String()
}

func localNow(zone string) string {
	loc, err := scheduleZone(zone)
	if err != nil {
		loc = time.UTC
	}
	return time.Now().In(loc).Format("Monday 2006-01-02 15:04")
}

// readDraft reads the agent's reply. When it isn't a draft or a question,
// the owner sees what it said.
func readDraft(reply, zone string, channels []string, now time.Time) draftAnswer {
	unusable := draftAnswer{Error: "The draft didn't come back in a form this page can show. Try again, or ask in chat.", Reply: limitText(strings.TrimSpace(reply), 2000)}
	var raw struct {
		routineDraft
		Question string `json:"question"`
	}
	obj, ok := lastJSONObject(reply)
	if !ok || json.Unmarshal([]byte(obj), &raw) != nil {
		return unusable
	}
	oneLine := func(s string, max int) string { return limitText(strings.Join(strings.Fields(s), " "), max) }
	if q := strings.TrimSpace(raw.Question); q != "" && strings.TrimSpace(raw.Schedule) == "" {
		return draftAnswer{Question: limitText(q, draftQuestionMax)}
	}
	d := raw.routineDraft
	d.Name, d.Schedule, d.TimeZone = oneLine(d.Name, draftNameMax), oneLine(d.Schedule, scheduleMaxText), zone
	d.When, d.Needs = oneLine(cmp.Or(d.When, d.Schedule), draftWhenMax), oneLine(d.Needs, draftNeedsMax)
	d.Summary, d.Prompt = limitText(strings.TrimSpace(d.Summary), draftSummaryMax), strings.TrimSpace(d.Prompt)
	loc, _ := scheduleZone(zone)
	timing, err := parseScheduleText(d.Schedule, now, loc)
	if err != nil || d.Name == "" || d.Summary == "" || d.Prompt == "" || utf8.RuneCountInString(d.Prompt) > draftPromptMax {
		return unusable
	}
	if !timing.comes(now, loc) {
		return draftAnswer{Error: "Your agent chose a time that has passed or never comes (" + d.Schedule + "). Say when it should run and try again."}
	}
	wanted := strings.ToLower(strings.TrimSpace(d.Channel))
	d.Channel = ""
	if slices.Contains(channels, wanted) {
		d.Channel = wanted
	} else if name := channelTitles[wanted]; name != "" {
		d.Needs = strings.TrimSpace(d.Needs + " " + name + " isn't connected, so results go to Updates.")
	}
	if d.Check != nil {
		if d.Check.Target = strings.TrimSpace(d.Check.Target); d.Check.Kind == "" || d.Check.Kind == "none" {
			d.Check = nil
		} else if d.Check.validate() != nil {
			return unusable
		}
	}
	return draftAnswer{Draft: &d}
}

// lastJSONObject finds the last whole JSON object in a text: a model may put
// it in a code block or say a word before it.
func lastJSONObject(text string) (string, bool) {
	for end, tries := strings.LastIndex(text, "}"), 0; end >= 0 && tries < 50; end, tries = strings.LastIndex(text[:end], "}"), tries+1 {
		for start := strings.LastIndex(text[:end], "{"); start >= 0; start = strings.LastIndex(text[:start], "{") {
			if candidate := text[start : end+1]; json.Valid([]byte(candidate)) {
				return candidate, true
			}
		}
	}
	return "", false
}

// sampleDraft stands in for the agent in the demo.
func sampleDraft(text, zone string) *routineDraft {
	words := strings.Fields(text)
	name := strings.Trim(strings.Join(words[:min(4, len(words))], " "), ".,;:!?")
	return &routineDraft{Name: limitText(name, draftNameMax), Schedule: "0 8 * * 1-5", TimeZone: zone, When: "Every weekday at 8:00 AM",
		Summary: "I'll work from the sample meeting notes on every run and put a short summary on Updates. This is a demo, so nothing real is read.",
		Prompt:  text}
}
