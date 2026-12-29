package main

import (
	"cmp"
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"
)

// helperNews is what became known of a helper: a copy of the agent that works
// on one part of the job. How it ended comes from the helper itself, never
// from what the agent says about it.
type helperNews struct {
	id, goal string
	over     bool
	status   string // completed | failed | error | timeout | interrupted
	found    string
	seconds  float64
}

func (t *turn) help(n helperNews) {
	t.mu.Lock()
	defer t.mu.Unlock()
	i, known := t.helpers[n.id]
	if !known {
		i = t.step(chatStep{Kind: "helper", Label: limitText(strings.Join(strings.Fields(n.goal), " "), 300), Status: "running"}, t.here())
		t.helpers[n.id] = i
	}
	if !n.over {
		return
	}
	t.update(i, func(st *chatStep) {
		status := "failed"
		if n.status == "completed" {
			status = "done"
		}
		st.settle(status)
		st.Answer, st.Detail = n.status, limitText(strings.TrimSpace(n.found), 20000)
		if n.seconds > 0 {
			st.Ms = time.Duration(n.seconds * float64(time.Second)).Milliseconds()
		}
	})
}

// Hermes tells of helpers as they start and end, but not in the runs this app
// asks for: there only the call that handed the work out shows. What was asked
// of each helper, and what came of it, is in the agent's transcript.
const delegateTool = "delegate_task"

func helperID(call string, index int) string { return call + "/" + strconv.Itoa(index) }

// inner is a value that may itself be JSON inside a string.
func inner(raw json.RawMessage) []byte {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return []byte(text)
	}
	return raw
}

// handOut shows the helpers a call starts.
func (f *runFollower) handOut(ctx context.Context, call string) {
	f.split = call
	if f.s.helper == nil {
		return
	}
	for _, row := range f.rows(ctx, "10") {
		for _, c := range row.Calls {
			if c.ID != call {
				continue
			}
			type task struct {
				Goal string `json:"goal"`
			}
			var args struct {
				task
				Tasks []task `json:"tasks"`
			}
			if json.Unmarshal(inner(c.Function.Arguments), &args) != nil {
				return
			}
			if len(args.Tasks) == 0 && args.Goal != "" {
				args.Tasks = []task{args.task}
			}
			for i, t := range args.Tasks {
				f.s.helper(helperNews{id: helperID(call, i), goal: t.Goal})
			}
			if len(args.Tasks) > 0 {
				if f.owed == nil {
					f.owed = map[string]bool{}
				}
				f.owed[call] = true
			}
			return
		}
	}
}

// handIn shows what came of the helpers whose call is over. The agent may
// write that down a moment later, so what is missing is looked for again.
func (f *runFollower) handIn(ctx context.Context, last bool) {
	if len(f.owed) == 0 {
		return
	}
	for _, row := range f.rowsWith(ctx, "20", 65536) {
		if row.Role != "tool" || !f.owed[row.Call] {
			continue
		}
		var gave struct {
			Results []struct {
				Index   int     `json:"task_index"`
				Status  string  `json:"status"`
				Summary string  `json:"summary"`
				Error   string  `json:"error"`
				Seconds float64 `json:"duration_seconds"`
			} `json:"results"`
		}
		if json.Unmarshal(inner(row.Text), &gave) != nil && !last {
			continue
		}
		delete(f.owed, row.Call)
		for _, r := range gave.Results {
			f.s.helper(helperNews{id: helperID(row.Call, r.Index), over: true, status: r.Status, found: cmp.Or(r.Summary, r.Error), seconds: r.Seconds})
		}
	}
}
