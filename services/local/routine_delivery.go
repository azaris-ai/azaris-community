package main

// Where a routine's result goes: the Updates page, one of the owner's
// channels, both or neither.

import (
	"cmp"
	"context"
	"slices"
	"strings"
)

// routineOutlet is a channel a result can also be sent to.
type routineOutlet struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// sendResult sends a result to the owner on the channel their routine names.
func (s *server) sendResult(ctx context.Context, channel, text string) error {
	// A routine from an older version is tied to the Telegram account it was
	// made with. Whoever paired after that gets nothing from it.
	if id, _ := ctx.Value(telegramPairingContextKey{}).(string); id != "" && channel == "telegram" && id != s.workspace.telegram.pairing() {
		return errTelegramUnpaired
	}
	return s.DeliverToChannel(ctx, channel, text)
}

// reachable is the channels a result can go to right now.
func (s *server) reachable() (ids []string) {
	for _, t := range s.ChannelTargets() {
		ids = append(ids, t.ID)
	}
	return ids
}

// canReach checks a channel the agent wants to use for a routine.
func (s *server) canReach(channel *string) error {
	if channel == nil || *channel == "" || slices.Contains(s.reachable(), *channel) {
		return nil
	}
	return plainError(cmp.Or(channelTitles[*channel], "This channel") + " isn't connected. Your owner can connect it under Ways to talk. Without a channel, results go to Updates.")
}

func routineChannel(name string) bool {
	return name == "telegram" || slices.Contains(channelNames, name)
}

func (s *server) routineOutlets() []routineOutlet {
	list := []routineOutlet{}
	for _, t := range s.ChannelTargets() {
		name := t.Name
		if t.Place != "" {
			name += ", " + t.Place
		}
		list = append(list, routineOutlet{t.ID, name})
	}
	return list
}

// isSilent says whether a reply means "nothing to report".
func isSilent(reply string) bool {
	reply = strings.ToUpper(strings.TrimSpace(reply))
	return strings.HasPrefix(reply, "[SILENT]") || slices.Contains([]string{"SILENT", "NO_REPLY", "NO REPLY"}, strings.Trim(reply, "*`_.\"' "))
}

// routineEnded keeps a result on the Updates page and tells open pages.
func (s *server) routineEnded(t scheduleTask, run scheduleRun) {
	if run.Outcome == runFound && !t.NoUpdates && strings.TrimSpace(run.Output) != "" {
		s.postUpdate(routineUpdate(t, run), true)
	}
	s.publish(map[string]any{"type": "routine", "id": t.ID, "name": t.Name, "failed": run.Status == "failed"})
}

func routineUpdate(t scheduleTask, run scheduleRun) agentUpdate {
	return agentUpdate{ID: t.ID + "." + run.StartedAt.UTC().Format("20060102T150405"), Kind: updateRoutine, Routine: t.ID,
		Title: t.Name, Text: limitText(run.Output, updateTextLimit), At: run.StartedAt.UnixMilli(), Chat: run.ChatID}
}

// keepOldResults copies results from before Updates had its own list. The
// owner has seen them, so they are not new.
func (s *server) keepOldResults(book *scheduler) {
	old := book.unposted()
	if old == nil {
		return
	}
	have := map[string]bool{}
	for _, u := range s.updates.list() {
		have[u.ID] = true
	}
	for _, t := range old {
		for _, run := range t.Runs {
			u := routineUpdate(*t, run)
			if run.Status != "success" || strings.TrimSpace(run.Output) == "" || have[u.ID] {
				continue
			}
			u.Read = true
			if s.updates.add(u) != nil {
				return // the next start tries again
			}
		}
	}
	book.markPosted()
}

func (s *scheduler) unposted() []*scheduleTask {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.posted || s.mode != "managed" {
		return nil
	}
	return cloneTasks(s.tasks)
}

func (s *scheduler) markPosted() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.posted = true; s.saveLocked() != nil {
		s.posted = false
	}
}
