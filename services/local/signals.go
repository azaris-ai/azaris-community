package main

import (
	"slices"
	"time"
)

// What waits for the owner on an agent's pages: the numbers on Updates and
// Review and the dot on Routine. The server counts, so every window shows the
// same.

type agentSignals struct {
	Updates       int  `json:"updates"`       // not read yet
	Review        int  `json:"review"`        // drafts waiting for a decision
	RoutineFailed bool `json:"routineFailed"` // the last run went wrong
}

func (s *server) signals() agentSignals {
	return agentSignals{Updates: s.unreadUpdates(), Review: s.waitingReviews(), RoutineFailed: s.routineFailing()}
}

// routineFailing says whether a routine that is on failed the last time. One
// that ran once is off by then, so its failure counts for a day.
func (s *server) routineFailing() bool {
	book, err := s.routineBook()
	if err != nil {
		return false
	}
	return slices.ContainsFunc(book.tasksNow(), func(t scheduleTaskJSON) bool {
		if len(t.Runs) == 0 || t.Runs[0].Status != "failed" {
			return false
		}
		ended, _ := time.Parse(time.RFC3339, t.Runs[0].FinishedAt)
		return t.Enabled || t.Frequency == "once" && time.Since(ended) < 24*time.Hour
	})
}
