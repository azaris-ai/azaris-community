package main

import (
	"context"
	"strings"
	"time"
)

// replayBackend streams fixed, synthetic replies so the app works with no
// agent installed. Everything here is fictional. Output is deterministic:
// the same message always yields the same chunks.
//
//	"/ask"        -> a question with choices; the reply repeats the answer
//	"/approve"    -> a request for approval
//	"/error"      -> a little text, then an error event
//	"/interrupt"  -> a little text, then an interrupted event
//	a question about item two / its owner -> the owner follow-up
//	anything else -> the meeting summary
type replayBackend struct {
	delay time.Duration // pause between chunks
}

func (replayBackend) Mode() string                   { return "replay" }
func (replayBackend) Connected(context.Context) bool { return true }

const replayErrorMessage = "Replay: the agent hit a simulated failure. Try sending your message again."

func (b replayBackend) Reply(ctx context.Context, _ string, message string, emit func(string) error) event {
	s, _ := ctx.Value(activityKey{}).(*activityStream)
	if s == nil {
		s = &activityStream{}
	}
	// A continued or stopped chat puts a note before the message.
	if _, after, noted := strings.Cut(message, "]\n\n"); noted && strings.HasPrefix(message, "[Note") {
		message = after
	}
	switch strings.TrimSpace(message) {
	case "/approve":
		return b.ask(ctx, s, prompt{key: "replay", approval: true, label: "changes a sample note",
			plain:  "It wants to mark one sample note as reviewed. This is a demo; nothing changes.",
			detail: "notes review --sample 1", choices: []string{"once", "session", "always", "deny"}}, emit)
	case "/ask":
		return b.ask(ctx, s, prompt{key: "replay", label: "Which sections should the sample summary include?",
			choices: []string{"Decisions", "Action items", "Open questions"}, multi: true}, emit)
	case "/error":
		if ev, ok := b.stream(ctx, replayPartial, emit); !ok {
			return ev
		}
		return evError(replayErrorMessage)
	case "/interrupt":
		if ev, ok := b.stream(ctx, replayPartial, emit); !ok {
			return ev
		}
		return evInterrupted
	}
	text, look, next := replaySummary, "planning-sync.md", replayNextSummary
	if asksAboutItemTwo(message) {
		text, look, next = replayItemTwo, "action-items.md", replayNextItemTwo
	}
	if s.thought != nil && s.tool != nil && s.result != nil {
		s.thought("**Finding the notes**\nThe answer should come from the sample meeting notes, so I'll read them first.")
		s.tool("read", "read_file", look)
		if !pause(ctx, 8*b.delay) {
			return evInterrupted
		}
		s.result("read", false)
	}
	if ev, ok := b.stream(ctx, text+"\n"+next, emit); !ok {
		return ev
	}
	return evDone
}

// ask waits for the owner like a real agent, then says what it was told.
func (b replayBackend) ask(ctx context.Context, s *activityStream, p prompt, emit func(string) error) event {
	if s.ask == nil {
		return evError("This demo needs the web app.")
	}
	answers := make(chan string, 1)
	p.respond = func(_ context.Context, answer string) bool {
		select {
		case answers <- answer:
			return true
		default:
			return false
		}
	}
	s.ask(p)
	select {
	case <-ctx.Done():
		return evInterrupted
	case answer := <-answers:
		text := "You chose: " + answer + ". This was a demo, so nothing changed."
		if p.approval {
			text = map[string]string{
				"deny":    "Denied. Nothing changed.",
				"session": "Allowed for the rest of this chat. This was a demo, so nothing changed.",
				"always":  "Always allowed. This was a demo, so nothing changed.",
			}[answer]
			if text == "" {
				text = "Allowed once. This was a demo, so nothing changed."
			}
		}
		if ev, ok := b.stream(ctx, text, emit); !ok {
			return ev
		}
		return evDone
	}
}

// Title names a chat the way a live agent does.
func (replayBackend) Title(_ context.Context, _, sent string) string {
	switch {
	case strings.HasPrefix(sent, "/"):
		return ""
	case asksAboutItemTwo(sent):
		return "Action item owner"
	}
	return "Planning sync summary"
}

// stream sends text in small word groups. ok is false if the turn was cut
// short, in which case ev is the terminal event to report.
func (b replayBackend) stream(ctx context.Context, text string, emit func(string) error) (ev event, ok bool) {
	for _, c := range replayChunks(text) {
		if b.delay > 0 {
			t := time.NewTimer(b.delay)
			select {
			case <-ctx.Done():
				t.Stop()
				return evInterrupted, false
			case <-t.C:
			}
		}
		if ctx.Err() != nil || emit(c) != nil {
			return evInterrupted, false
		}
	}
	return event{}, true
}

// replayChunks splits text into groups of up to three words, keeping all
// whitespace so the chunks concatenate back to the original text exactly.
func replayChunks(text string) []string {
	words := strings.SplitAfter(text, " ")
	var out []string
	for i := 0; i < len(words); i += 3 {
		out = append(out, strings.Join(words[i:min(i+3, len(words))], ""))
	}
	return out
}

func asksAboutItemTwo(message string) bool {
	m := strings.ToLower(message)
	for _, k := range []string{"item two", "item 2", "item #2", "second item", "number two", "owns", "owner"} {
		if strings.Contains(m, k) {
			return true
		}
	}
	return false
}

const replayPartial = "Pulling up the notes from Tuesday's planning sync"

const replayNextSummary = `<suggestions>
Who owns item two?
Draft the note to the group
</suggestions>`

const replayNextItemTwo = `<suggestions>
Yes, draft it
What else is due in March?
</suggestions>`

const replaySummary = `## Planning sync — summary

**Meeting:** Willow Creek Garden Co-op, spring planning sync
**Attendees:** Priya Raman, Marcus Bell, Dana Okafor, Leo Hart

### Decisions
- The spring plant sale moves to **Saturday, April 12** so it doesn't clash with the school fair.
- Seed budget is capped at **$1,200**; anything over needs a quick vote in the group chat.

### Action items
1. **Order seeds and starter trays** — Priya, by March 3.
2. **Build the volunteer watering rota for April** — Marcus, draft by March 7.
3. **Submit the rain-barrel grant application** — Dana, due March 14.

### Open questions
- Can the co-op borrow the community center's folding tables for the sale?
- Should the rota include a backup person for each Saturday?

_Next sync: Tuesday, March 10._
`

const replayItemTwo = `**Marcus Bell** owns item two — building the volunteer watering rota for April.

- **Due:** a draft by **March 7**, so the group can review it before the March 10 sync.
- **Scope:** cover every Saturday in April, with a backup person for each slot if the group agrees.
- **Depends on:** the final plant-sale date (now April 12), which is settled.

Want me to draft a short check-in message to Marcus?
`
