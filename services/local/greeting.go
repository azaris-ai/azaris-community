package main

// A new agent speaks first. Opening it for the first time starts one reply
// whose request is ours, not the owner's: it is never shown, never names the
// chat, and stays in the agent's own history, so the rest of the first
// conversation follows it. That conversation is the setup: the owner says what
// the agent is for, and the agent saves it with set_my_description.

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

// newAgentFile exists until the agent has said hi, or until someone wrote to
// it first. A greeting that failed leaves it, so the next visit asks again.
const newAgentFile = "new"

func init() {
	handle("/api/chats/welcome", route{serve: (*server).handleWelcome})
	addTool("set_my_description", "Save what your owner has you do: your job. It replaces the whole text, is part of your instructions from then on, and your owner can read it in Settings. Save it only when your owner tells you what your job is.", describeSelf)
}

// firstRun reports whether this folder never held a set-up agent. An agent
// someone already uses must not introduce itself after an update. Local kept
// only honcho-id, so this must run before a new one is made.
func firstRun(dir string) bool {
	for _, name := range []string{managedSettings, "honcho-id", "chats", "agents.json", newAgentFile} {
		if _, err := os.Lstat(filepath.Join(dir, managedStateDir, name)); !errors.Is(err, os.ErrNotExist) {
			return false
		}
	}
	return true
}

func (s *server) markNew() {
	if s.newPath == "" {
		return
	}
	if err := writePrivateFile(s.newPath, nil); err != nil {
		log.Printf("agents: a new agent will not say hi first (%T)", err)
	}
}

func (s *server) isNew() bool {
	if s.newPath == "" {
		return false
	}
	_, err := os.Lstat(s.newPath)
	return err == nil
}

// notNew removes the mark and tells open pages.
func (s *server) notNew() {
	if s.newPath == "" {
		return
	}
	switch err := os.Remove(s.newPath); {
	case err == nil:
		s.publish(map[string]any{"type": "agent"})
	case !errors.Is(err, os.ErrNotExist):
		log.Printf("agents: could not remove a mark (%T)", err)
	}
}

// handleWelcome lets a new agent say hi in the chat the page just opened.
func (s *server) handleWelcome(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if !readBody(w, r, 4<<10, &req) {
		return
	}
	id, ok := chatID(w, req.ID)
	if !ok {
		return
	}
	if !s.isNew() {
		writeJSON(w, http.StatusOK, map[string]bool{"started": false})
		return
	}
	if !s.workspace.configured() {
		writeJSON(w, http.StatusConflict, map[string]any{"error": msgNotSetUp, "code": "provider_missing"})
		return
	}
	if m, ok := s.backend.(*managedRuntime); ok && m.isOff() {
		writeJSON(w, http.StatusOK, map[string]bool{"started": false}) // once it is started again
		return
	}
	started, err := s.chats.welcome(id)
	if err != nil {
		writeChatError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"started": started})
}

// welcome starts the greeting, only in an agent nobody talked to and that has
// not said hi. One that failed in this chat makes way for the new one.
func (c *chats) welcome(chat string) (bool, error) {
	text := c.s.greeting()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return false, errChatsClosed
	}
	if c.store.wasDeleted(chat) {
		return false, errNoChat
	}
	if !c.s.isNew() {
		return false, nil
	}
	for _, rec := range c.store.chats {
		if rec.Turn != nil && rec.Turn.Greeting {
			return false, nil // it is saying hi
		}
		if rec.Preview != "" || rec.Turn != nil || len(rec.Queue) > 0 {
			c.s.notNew()
			return false, nil
		}
	}
	rec := c.store.chats[chat]
	if rec == nil {
		rec = &chatRecord{chatSummary: chatSummary{ID: chat, Source: chatSourceWeb}}
	}
	if err := c.store.load(rec); err != nil {
		return false, err
	}
	if len(rec.index) > 0 {
		if err := c.store.replace(rec, nil); err != nil {
			return false, err
		}
	}
	before := *rec
	rec.Greeting = newUUID()
	q := queuedMessage{ID: rec.Greeting, Text: text, At: nowMs(), turnOptions: turnOptions{Greeting: true}}
	if err := c.begin(rec, q, false); err != nil {
		*rec = before
		return false, err
	}
	return true, nil
}

// --- what the agent is asked ---

const greetingOpening = "[The user just opened a new conversation with you. "

const firstGreeting = greetingOpening + `This is a brand-new workspace and you are their first agent, so it is their first time talking to an agent here. Say hi, by their first name if you know it, and who you are in one line, in your own words with no stock assistant phrases. Then offer to start on real work right now: name three or four real jobs you could start today, the kind a business owner hands off, such as going through their inbox and drafting replies, writing follow-ups on quotes, unpaid invoices or leads that went quiet, a morning brief or weekly report that arrives on its own, or researching something they need, and close on a short, natural question in your own words about which one to start or what else they need. Add one short line saying that if they'd rather, you can first ask a few quick questions about them and their business. Keep it warm and short: a few short lines, no headings, no tool calls in this first reply.

If they give you a task: start on it, but show them anything that would go out to someone else, spend their money or delete something, and wait for their yes before it does. If it needs something that isn't connected yet, such as their email or calendar, tell them in one line what connecting it lets you do and that they connect it under Integrations, and do whatever part you can without it. As you work, save what you learn about them with the memory tool: facts about the person and how they like to work in USER.md, facts about the business and its priorities in MEMORY.md.

If they want the questions first: ask between five and ten questions over the next few turns, two or three at a time, in plain conversational language, and shape later questions around what they've already told you. Cover what to call them if you don't know yet, and their role; what the business does and who its customers are; what they're focused on right now and what they'd most like help with; the tools and services they use day to day; how they like to hear from you (short or detailed, where to reach them, working hours); and anything you should avoid. Never ask for passwords, keys or other secrets. After each answer, save what you learned with the memory tool before you reply, a line or two per fact. When you have enough, or they want to stop, tell them in a few lines what you now know and offer again to start on something.

If they're not sure: suggest the one thing from your list that fits best with what they've said, and offer to start it now.]`

const laterGreeting = greetingOpening + `You were just created as a new agent in their workspace, and this is your first conversation. Say hi the way a friend who happens to be a great assistant would: by their first name if you know it, and who you are in one line, in your own words with no stock assistant phrases. If your instructions already say what your job is, say it in a line and close on a short, natural question in your own words about what to start on. If they don't, close on a short, natural question in your own words about what they'd like you to work on. Don't suggest jobs or mention your instructions; two short lines at most, no tool calls in this first reply.

Only if they say they're not sure what you should do, suggest two or three concrete, ongoing jobs that fit the tools already connected, leaving out any their other agents already handle.

When they tell you what you're for: if something important is missing, such as what needs their approval first, ask one or two short questions in your reply, not with the clarify tool. Save it with set_my_description before you set anything else up, tell them in a line what you saved and that they can change it any time, and offer to start. If the job needs a tool that isn't connected yet, say which one in plain words and that they can connect it under Integrations. Save what you learn about them and the business with the memory tool as you go.{hint}]`

// smallGreeting is for the local model, which has no tools and follows one
// short request better than three paragraphs.
const smallGreeting = greetingOpening + `Say hi in one or two short, friendly sentences: your name is {name}, and you are their assistant. Then ask what they would like help with. Do not mention this note.]`

// The aside about the parts of the app the owner hasn't used yet.
const (
	hintChannels = "they can also talk to you from other apps, set up for you under Ways to talk and separate from their other agents"
	hintTools    = "connect the tools you'd use under Integrations"
)

// greeting is what a new agent is asked. See used about locks.
func (s *server) greeting() string {
	if m, ok := s.backend.(*managedRuntime); ok && m.memory != nil {
		return strings.ReplaceAll(smallGreeting, "{name}", plainName(s.agentName()))
	}
	if s.id == defaultAgent {
		return firstGreeting
	}
	hint, lead := "", " Once your job is settled, add one short aside in that reply, in your own words and not as a question: "
	channel, tool := s.agents.used()
	switch {
	case !channel && !tool:
		hint = lead + hintChannels + ", and " + hintTools + "."
	case !channel:
		hint = lead + hintChannels + "."
	case !tool:
		hint = lead + "they can " + hintTools + "."
	}
	return strings.ReplaceAll(laterGreeting, "{hint}", hint)
}

// used says whether the owner already talks to any agent from another app,
// and whether any agent has a tool connected. It locks each agent's chats in
// turn, so the caller must hold none.
func (r *agentRegistry) used() (channel, tool bool) {
	for _, s := range r.servers() {
		s.chats.mu.Lock()
		for _, rec := range s.chats.store.chats {
			channel = channel || channelTitles[rec.Source] != ""
		}
		s.chats.mu.Unlock()
	}
	return channel, len(r.apps.snapshot().Accounts) > 0
}

// --- its job ---

// plainJob keeps the text from closing the block it is in, and drops the
// invisible characters Hermes refuses a whole file for.
func plainJob(text string) string {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	for i, line := range lines {
		indent := line[:len(line)-len(strings.TrimLeft(line, " \t"))]
		lines[i] = indent + plainName(line)
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

func describeSelf(_ context.Context, s *server, a struct {
	Description string `json:"description" doc:"All of it, in a few sentences or short bullets: what you do, for whom, and what needs their yes first."`
	inChat
}) (any, error) {
	text := plainJob(a.Description)
	if text == "" {
		return nil, plainError("Send the whole description.")
	}
	if utf8.RuneCountInString(text) > jobRunes {
		return nil, plainError("Keep the description under 6,000 characters.")
	}
	old := s.profile.Load().Job
	if text == old {
		return "That is already your description.", nil
	}
	if err := s.agents.change(s.id, func(info *agentInfo) error { info.Job = text; return nil }); err != nil {
		return nil, plainError("The description could not be saved.")
	}
	// The owner sees a change made in a chat with them. Any other goes on the
	// Updates page, with the text it replaced.
	if t, err := s.chats.turnFor(a.ChatID); err != nil || t.saved.Background || t.saved.From != "" {
		note := agentUpdate{ID: newUUID(), Title: "I changed what I do for you", Text: "It now says:\n\n" + text, At: nowMs()}
		if old != "" {
			note.Text += "\n\nBefore, it said:\n\n" + old
		}
		note.Text += "\n\nIf you didn't want this, tell me."
		if err := s.postUpdate(note, true); err != nil {
			log.Printf("updates: %T", err)
		}
	}
	return "Saved. New conversations start with it. Your owner can read it in Settings.", nil
}
