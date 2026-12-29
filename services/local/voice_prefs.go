package main

// How each agent talks: Agent settings → Voice. The choices and their rules
// are those of hosted Azaris.

import (
	"cmp"
	"context"
	"fmt"
	"log"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	voiceWordsMax  = 25
	voiceWordRunes = 60
)

type voiceLanguage struct {
	Code  string `json:"code"`
	Name  string `json:"name"`
	Label string `json:"label"` // its own name
}

// voiceLanguages are the ones the model understands. Those without a speaker
// need a voice of the owner's own.
var voiceLanguages = []voiceLanguage{
	{"en", "English", "English"}, {"es", "Spanish", "Español"}, {"fr", "French", "Français"}, {"de", "German", "Deutsch"},
	{"ru", "Russian", "Русский"}, {"pt", "Portuguese", "Português"}, {"it", "Italian", "Italiano"}, {"nl", "Dutch", "Nederlands"},
}

type voicePrefs struct {
	Language string   `json:"language"`
	Voice    string   `json:"voice"`    // a speaker, one of the owner's own, or "" for the language's first
	Replies  string   `json:"replies"`  // "quick" or "full"
	Progress string   `json:"progress"` // while it works: "brief", "thoughts" or "off"
	Thinking string   `json:"thinking"` // "auto" or an effort
	Words    []string `json:"words"`    // names and jargon to listen for
}

var usualVoice = voicePrefs{Language: "en", Replies: "quick", Progress: "brief", Thinking: "auto", Words: []string{}}

func languageOf(code string) (voiceLanguage, bool) {
	i := slices.IndexFunc(voiceLanguages, func(l voiceLanguage) bool { return l.Code == code })
	if i < 0 {
		return voiceLanguages[0], false
	}
	return voiceLanguages[i], true
}

// prefsOf is how this agent talks.
func (v *voiceBox) prefsOf(agent string) voicePrefs {
	v.mu.Lock()
	defer v.mu.Unlock()
	if p, ok := v.saved.Agents[agent]; ok {
		return p
	}
	return usualVoice
}

// checkLocked completes what the page sent, or says what is wrong with it.
func (v *voiceBox) checkLocked(p *voicePrefs) error {
	language, ok := languageOf(p.Language)
	if !ok {
		return plainError("Choose one of the languages in the list.")
	}
	if v.ownLocked(p.Voice) == nil {
		sp, known := speakerOf(p.Voice)
		if p.Voice != "" && !known {
			return plainError("Choose one of the voices in the list.")
		}
		if sp.Language != p.Language {
			p.Voice = ""
		}
		if _, some := firstSpeaker(p.Language); !some {
			return plainError("Azaris has no " + language.Name + " voice of its own. Add one of yours in Settings → Voices first.")
		}
	}
	for _, c := range []struct {
		value *string
		in    []string
	}{
		{&p.Replies, []string{"quick", "full"}}, {&p.Progress, []string{"brief", "thoughts", "off"}},
		{&p.Thinking, []string{"auto", "none", "low", "medium", "high"}},
	} {
		if *c.value = cmp.Or(*c.value, c.in[0]); !slices.Contains(c.in, *c.value) {
			return plainError("The request could not be read. Reload the page.")
		}
	}
	words := []string{}
	for _, word := range p.Words {
		word = strings.Join(strings.Fields(word), " ")
		if word == "" || slices.ContainsFunc(words, func(w string) bool { return strings.EqualFold(w, word) }) {
			continue
		}
		if utf8.RuneCountInString(word) > voiceWordRunes {
			return plainError(fmt.Sprintf("Keep each word or phrase under %d characters.", voiceWordRunes))
		}
		words = append(words, word)
	}
	if len(words) > voiceWordsMax {
		return plainError(fmt.Sprintf("Up to %d words or phrases.", voiceWordsMax))
	}
	p.Words = words
	return nil
}

// --- words to listen for ---

// voiceWords are the owner's words for this agent, and every agent's name.
func (s *server) voiceWords() []string {
	words := slices.Clone(s.agents.voice.prefsOf(s.id).Words)
	for _, a := range s.agents.list() {
		if !slices.ContainsFunc(words, func(w string) bool { return strings.EqualFold(w, a.Name) }) {
			words = append(words, a.Name)
		}
	}
	return words[:min(len(words), 2*voiceWordsMax)]
}

// hotwords is the list as the model reads it: "/" parts two words, and ":"
// would start a score.
func hotwords(words []string) string {
	var list []string
	for _, word := range words {
		word = strings.Join(strings.FieldsFunc(word, func(r rune) bool {
			return unicode.IsSpace(r) || unicode.IsControl(r) || strings.ContainsRune("/:<>", r)
		}), " ")
		if word != "" {
			list = append(list, word)
		}
	}
	return strings.Join(list, "/")
}

func letters(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, s)
}

// spellWords writes the words as they are listed where they were heard in
// pieces ("song stats") or without their capitals ("Hubspot"). A word that
// is also an everyday one, like "Motive", keeps the way it was heard.
func spellWords(text string, words []string) string {
	heard := strings.Fields(text)
	for _, word := range words {
		whole, parts := letters(word), len(strings.Fields(word))
		odd := strings.IndexFunc(word[min(1, len(word)):], unicode.IsUpper) >= 0 && parts == 1
		if utf8.RuneCountInString(whole) < 3 {
			continue
		}
		for i := 0; i < len(heard); i++ {
			run := ""
			for n := 1; n <= parts+3 && i+n <= len(heard) && len(run) < len(whole); n++ {
				last := heard[i+n-1]
				if run += letters(last); run != whole || (n == parts && !odd) {
					continue
				}
				first := heard[i]
				before := first[:len(first)-len(strings.TrimLeftFunc(first, unicode.IsPunct))]
				after := last[len(strings.TrimRightFunc(last, unicode.IsPunct)):]
				heard = slices.Replace(heard, i, i+n, before+word+after)
			}
		}
	}
	return strings.Join(heard, " ")
}

// --- the model behind a spoken message ---

// quickModels answer spoken messages in place of the vendor's large ones. A
// plan or another key has no such model that is sure to be there, so the
// agent's own one answers with less thinking.
var quickModels = map[string]string{"openai": "gpt-5.4-mini", "anthropic": "claude-haiku-4-5"}

// spokenChoice is what answers something said out loud.
func (m *managedRuntime) spokenChoice(c turnChoice, p voicePrefs) turnChoice {
	c = m.allowedChoice(c)
	m.mu.Lock()
	provider, model := "", c.Model
	if m.live != nil {
		provider, model = m.live.Provider, cmp.Or(c.Model, m.live.Model)
	}
	m.mu.Unlock()
	if provider == "" {
		return c
	}
	if p.Replies != "full" {
		switch provider {
		case "chatgpt":
			c.Effort = "low"
		case "openrouter":
			c.Effort = "none"
		case "openai", "anthropic":
			model = quickModels[provider]
			c.Provider, c.Model, c.Effort = provider, model, "none"
		}
	}
	if p.Thinking != "auto" {
		c.Effort = p.Thinking
	}
	if c.Effort == "none" && (provider == "chatgpt" || strings.Contains(model, "gpt-6")) {
		c.Effort = "low" // these always think
	}
	return c
}

// asOwn reports whether a spoken message that failed is worth asking again
// the way the chat does it: the quick model or its effort may be the reason.
func asOwn(end event) bool {
	return end.Err != nil && slices.Contains([]string{"model_unavailable", "model_blocked", "failed"}, end.Err.Code)
}

const voiceSpeaks = "\n- You talk in {language}: reply in {language}, whatever language your notes and tools use."

func (s *server) voiceInstructions() string {
	language, _ := languageOf(s.agents.voice.prefsOf(s.id).Language)
	if language.Code == usualVoice.Language {
		return voiceInstructions
	}
	return voiceInstructions + strings.ReplaceAll(voiceSpeaks, "{language}", language.Name)
}

// askTidy has the agent's model answer once, with no tools and no memory.
func (s *server) askTidy(ctx context.Context, instructions, message string) (string, bool) {
	choice := turnChoice{}
	if m, ok := s.backend.(*managedRuntime); ok {
		choice = m.spokenChoice(choice, usualVoice)
	}
	reply, end := s.askWords(ctx, tidySession, choice, instructions, message)
	if end.Type != "done" {
		if ctx.Err() == nil {
			log.Printf("voice: could not tidy up what was heard (%s)", end.Type)
		}
		return "", false
	}
	return reply, true
}

// askWords has the model work on some words. It has no tools and no memory,
// and nothing of it stays: kind starts the name of the session.
func (s *server) askWords(ctx context.Context, kind string, choice turnChoice, instructions, message string) (string, event) {
	if m, ok := s.backend.(*managedRuntime); ok && (m.memory != nil || !toolTiers()) {
		return "", appError("failed", msgNoTiers)
	}
	ctx = context.WithValue(ctx, turnAccessKey{}, accessWords)
	ctx = context.WithValue(ctx, turnChoiceKey{}, choice)
	session := kind + randomID()[:16]
	reply, end := s.quietTurn(ctx, session, message, instructions)
	if b, ok := s.backend.(forgetter); ok {
		go b.Forget(context.WithoutCancel(ctx), session)
	}
	return reply, end
}
