package main

import (
	"context"
	"strings"
)

// The same slash commands work in chats and unattended routines. "/name"
// hands the agent that skill's instructions with the request.
func (s *server) reply(ctx context.Context, session, message string, emit func(string) error) event {
	m, _ := s.backend.(*managedRuntime)
	local := m != nil && m.memory != nil
	var model backend = fileBackend{s.backend}
	if turnAccess(ctx) != "" {
		// The owner's documents and skills stay out of what others can read.
		return model.Reply(ctx, session, message, emit)
	}
	if s.workspace.managed && s.workspace.documents != nil {
		ids, _ := ctx.Value(attachmentKey{}).([]string)
		model = referenceBackend{backend: model, docs: s.workspace.documents, ids: ids, query: message, questionLast: local}
	}
	text := strings.TrimSpace(message)
	stream, _ := ctx.Value(activityKey{}).(*activityStream)
	if local && (stream == nil || !stream.background) && !strings.HasPrefix(text, "/") {
		return m.memory.turn(ctx, model, session, message, emit)
	}
	store, ok := s.workspace.skills.(*skillStore)
	if !ok || store.files.mode == "external" || !strings.HasPrefix(text, "/") {
		return model.Reply(ctx, session, message, emit)
	}
	command := strings.Fields(text)[0]
	id := strings.TrimPrefix(command, "/")
	skill, instructions, found := store.find(id)
	if !found {
		if known, ok := curatedSkillByID[id]; ok {
			return evError(known.Name + " isn't on this agent. Add it back in Files, under Skills, before running this command.")
		}
		return model.Reply(ctx, session, message, emit)
	}
	if store.files.mode == "replay" {
		demo, ok := skillExamples[skill.ID]
		if !ok {
			demo = skill.Summary
		}
		b, _ := s.backend.(replayBackend)
		if result, ok := b.stream(ctx, "## "+skill.Name+" · Fictional example\n\n"+demo, emit); !ok {
			return result
		}
		return evDone
	}
	request := strings.TrimSpace(strings.TrimPrefix(text, command))
	if request == "" {
		request = "Use this skill with the available information. If inputs are missing, explain what you need."
	}
	if len(instructions) > skillInTurn {
		instructions = strings.ToValidUTF8(instructions[:skillInTurn], "") + "\n\n[The rest is left out here. Open the skill to read all of it.]"
	}
	if store.hands {
		instructions += "\n\n[This is your skill " + skill.ID + ". Its other files, if it has any, are in its folder.]"
	}
	return model.Reply(ctx, session, "Apply this installed skill to the following request.\n\n"+instructions+"\n\nUser request:\n"+request, emit)
}

// skillInTurn is how much of a skill a command puts in the message.
const skillInTurn = 100 << 10

var skillExamples = map[string]string{
	"store-briefing":           "**Northwind Paper & Mug Co. · April 14, 2026**\n\n5 orders · 12 units · **$272.00** in gross sales.\n\n- Ship ORD-DEMO-1003 and ORD-DEMO-1004.\n- Review the $38.00 refund request on ORD-DEMO-1005.\n\nNo orders or payments were changed.",
	"meeting-notes-to-actions": "**Willow Creek Garden Co-op**\n\n1. Priya Raman will order seeds and starter trays by March 3.\n2. Marcus Bell will draft the watering schedule by March 7.\n3. Dana Okafor will submit the grant application by March 14.",
	"decision-brief":           "**Decision** · Move the spring plant sale to April 12.\n\nThis avoids the school fair. The committee still needs to confirm volunteer coverage before announcing the date.",
	"clear-writing-editor":     "**Before** · We are reaching out to inform you that there has been a modification to the plant sale date.\n\n**After** · The spring plant sale has moved to April 12.",
	"research-synthesis":       "**Finding** · The co-op approved a $1,200 seed budget.\n\n**Evidence** · Spring planning meeting notes.\n\n**Open question** · The notes give no estimate for starter trays. Ask Priya for a quote.",
	"pr-review-checklist":      "**Review** · A retry can submit the same demo order twice.\n\n**Suggested change** · Reuse the order ID across retries. Add a test that submits twice and checks that only one order is recorded.",
}
