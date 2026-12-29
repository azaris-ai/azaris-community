package main

import (
	"context"
	"time"
)

// conversation names where a message came from. Messages with the same
// source and key share one chat, so the agent remembers what came before.
type conversation struct {
	source string // a channel, or routine
	key    string
	title  string // "" lets the agent name the chat
}

// converse sends the agent a message from outside the web app and waits for
// its reply.
func (s *server) converse(ctx context.Context, from conversation, text string) (string, error) {
	return s.chats.converse(ctx, from.source, from.key, from.title, text)
}

// Managed schedules must start when the server starts, even if the browser
// is closed. Replay and external mode have no saved routines to restore.
func (s *server) startRoutines(ctx context.Context, dir, mode string) error {
	w := s.workspace
	w.routineInit.Do(func() {
		// A restored task can be due as soon as the scheduler starts.
		w.routines, w.routineErr = startScheduler(ctx, dir, mode, s.runRoutine, time.Now, s.sendResult, s.routineEnded, s.routineOutlets)
		if w.routines != nil {
			s.keepOldResults(w.routines)
		}
	})
	return w.routineErr
}

type routineKey struct{}

// routineRun is what the scheduler knows about a run, and what the run
// reports beside its result.
type routineRun struct {
	task    scheduleTask
	chat    string
	outcome string
	seen    *string // what a watched page says now
	model   string
	tokens  int64
}

// runRoutine gives every run a chat of its own, named after the routine.
func (s *server) runRoutine(ctx context.Context, prompt string) (string, error) {
	run, _ := ctx.Value(routineKey{}).(*routineRun)
	if run == nil {
		run = &routineRun{}
	}
	if run.task.Check != nil {
		next, result, wake, err := s.check(ctx, run)
		if err != nil {
			return "", err
		}
		if !wake {
			if result == "" {
				run.outcome = runSkipped
			}
			return result, nil
		}
		prompt = next
	}
	ctx = context.WithValue(ctx, chatNoteKey{}, func(chat string) { run.chat = chat })
	out, err := s.converse(ctx, conversation{source: "routine", key: run.task.ID + "." + randomID(), title: run.task.Name}, prompt)
	run.model, run.tokens = s.spentOn(run.chat)
	if err == nil && isSilent(out) {
		run.outcome = runNothing
	}
	return out, err
}

// spentOn is the model a chat's last reply ran on and the tokens it all took.
func (s *server) spentOn(chat string) (model string, tokens int64) {
	s.chats.mu.Lock()
	if msgs, _, err := s.chats.store.page(chat, "", 1); err == nil && len(msgs) > 0 {
		model = msgs[0].Model
	}
	s.chats.mu.Unlock()
	if row, ok := s.hermesSession(chat); ok {
		tokens = row.Input + row.Output
	}
	return model, tokens
}
