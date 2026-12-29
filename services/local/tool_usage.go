package main

import (
	"context"
	"time"
)

// The Usage page, for an agent whose owner asks what it costs them.

type usedTokens struct {
	Chats  int      `json:"chats"`
	Input  int64    `json:"input_tokens"`
	Output int64    `json:"output_tokens"`
	Cost   *float64 `json:"cost_usd,omitempty"` // of the chats whose price is known
}

func (u *usedTokens) add(row agentSession) {
	u.Chats++
	u.Input += row.Input
	u.Output += row.Output
	if row.Cost != nil {
		if u.Cost == nil {
			u.Cost = new(float64)
		}
		*u.Cost += *row.Cost
	}
}

func init() {
	addTool("get_usage", "See what you used lately: tokens and cost by where the chat came from and by routine. For the last 7 days unless you say otherwise.", func(ctx context.Context, s *server, a struct {
		Days int `json:"days,omitempty" doc:"1 to 90."`
	}) (any, error) {
		if a.Days == 0 {
			a.Days = 7
		}
		if a.Days < 1 || a.Days > 90 {
			return nil, plainError("Choose 1 to 90 days.")
		}
		rows, counted := s.allSessions(ctx)
		since := time.Now().AddDate(0, 0, -a.Days).UnixMilli()
		total, sources, routines := &usedTokens{}, map[string]*usedTokens{}, map[string]*usedTokens{}
		into := func(m map[string]*usedTokens, name string, row agentSession) {
			if m[name] == nil {
				m[name] = &usedTokens{}
			}
			m[name].add(row)
		}
		for _, row := range rows {
			if row.Active < since {
				continue
			}
			total.add(row)
			into(sources, row.Source, row)
			if row.Routine != "" {
				into(routines, row.Routine, row)
			}
		}
		out := map[string]any{"days": a.Days, "total": total, "by_source": sources, "by_routine": routines,
			"note": "A chat counts whole when it was last used in this time."}
		if !counted {
			out["note"] = "The token counts couldn't be read just now, so they are too low."
		}
		if m, ok := s.backend.(*managedRuntime); ok && m.runsOn(fastProvider) {
			out["chatgpt_plan"] = "OpenAI shows only your owner how much of the plan is used, at " + chatgptUsage + "."
		}
		return out, nil
	})
}
