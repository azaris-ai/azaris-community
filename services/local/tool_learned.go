package main

// What an agent can do with the long-term memory by itself. What fits a
// message is in front of it already (learned_plugin.py asks recallTool).

import (
	"context"
	"strings"
	"unicode/utf8"
)

const (
	recallTool = "recall"

	errLearnedAway = plainError("The long-term memory doesn't answer right now. Go on without it, and use your notebook for what must not get lost.")
	errLearnedOff  = plainError("Your owner turned learning off on the Memories page, so there is no long-term memory now. Your notebook still works.")
)

type learnedScope struct {
	For string `json:"for" enum:"all agents|only me" doc:"all agents: a fact about your owner. only me: how they want you in particular to work."`
}

func init() {
	offered := func(s *server) bool { return s.agents.learned.url != "" }
	add := func(name string, hidden bool) {
		t := agentTools[name]
		t.hidden, t.offered = hidden, offered
		agentTools[name] = t
	}
	addTool(recallTool, "What fits a message.", func(ctx context.Context, s *server, a struct {
		Query string `json:"query"`
	}) (any, error) {
		return s.agents.learned.recall(ctx, s.id, a.Query), nil
	})
	add(recallTool, true)
	addTool("search_long_term_memory", "Search everything your owner's agents learned about them from earlier chats, by meaning. The facts that fit a message best are in front of you already; look here for something else.", func(ctx context.Context, s *server, a struct {
		Query string `json:"query"`
	}) (any, error) {
		if strings.TrimSpace(a.Query) == "" {
			return nil, plainError("Say what to look for.")
		}
		if !s.agents.learned.on() {
			return nil, errLearnedOff
		}
		found, err := s.agents.learned.find(ctx, a.Query, 20)
		if err != nil {
			return nil, errLearnedAway
		}
		list := []map[string]string{}
		for i, line := range s.agents.learned.lines(s.id, found) {
			list = append(list, map[string]string{"id": found[i].ID, "fact": line})
		}
		return map[string]any{"facts": list}, nil
	})
	add("search_long_term_memory", false)
	addTool("save_to_long_term_memory", "Remember a fact for good that all your owner's agents should know, or with \"only me\" how they want you to work. Azaris already learns from your chats by itself, so use this when your owner asks for something to be remembered, or by every agent. Never save a password or a key.", func(ctx context.Context, s *server, a struct {
		Fact string `json:"fact" doc:"One sentence that makes sense on its own, with a name or a date rather than \"he\" or \"tomorrow\"."`
		learnedScope
	}) (any, error) {
		fact := strings.Join(strings.Fields(a.Fact), " ")
		if n := utf8.RuneCountInString(fact); n == 0 || n > factLimit-50 {
			return nil, plainError("Write one fact in a sentence or two.")
		}
		if !s.agents.learned.on() {
			return nil, errLearnedOff
		}
		if err := s.agents.learned.keep(ctx, s.id, fact, a.For != "only me"); err != nil {
			return nil, errLearnedAway
		}
		s.agents.learned.publish(map[string]any{"type": "memory"})
		return "Saved.", nil
	})
	add("save_to_long_term_memory", false)
	addTool("forget_from_long_term_memory", "Delete a fact for all agents, when your owner says it is wrong or wants it gone.", func(ctx context.Context, s *server, a struct {
		ID string `json:"id" doc:"From search_long_term_memory."`
	}) (any, error) {
		if !factIDRE.MatchString(a.ID) {
			return nil, plainError("Use the ID of a fact from search_long_term_memory.")
		}
		if err := s.agents.learned.forget(ctx, a.ID); err != nil {
			return nil, errLearnedAway
		}
		s.agents.learned.publish(map[string]any{"type": "memory"})
		return "Forgotten.", nil
	})
	add("forget_from_long_term_memory", false)
}
