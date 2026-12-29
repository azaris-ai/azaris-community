package main

// Suggested replies. A web chat turn asks the agent to end its reply with a
// <suggestions> block. It is part of the reply the agent writes anyway, so
// it costs a few output tokens and no second model call. The block never
// reaches the transcript: suggestionFilter takes it out as the reply streams.
// Every reply goes through the filter, asked or not, since a model that saw
// itself write blocks earlier may keep writing them.

import (
	"strings"
	"unicode/utf8"
)

const (
	suggestionsOpen  = "<suggestions>"
	suggestionsClose = "</suggestions>"
	maxSuggestions   = 3
	// A longer line is something other than a suggestion.
	maxSuggestionRunes = 120
)

// webChatSuggestions asks the agent for them.
const webChatSuggestions = `## Suggested replies

After everything else in your reply, MEDIA: lines included, add two or three short messages the user might send you next, one per line, inside a suggestions block:

<suggestions>
Draft the reply to Sam
What about last month?
</suggestions>

Write each one in the user's own voice and language, as they would type it to you, in under 60 characters: the obvious next step, a natural follow-up question, or a likely answer when you just asked them something. Make them specific to this conversation and only suggest what you can actually do; never generic ones like "Tell me more" or "Thanks". The chat turns the block into buttons and hides it, so never mention it or refer to the suggestions in your reply. Leave the block out when the conversation has clearly come to an end, and never put one in an email, a file, a message on another channel or a tool argument.`

// suggestionFilter takes the <suggestions> block out of a reply's text.
// Only a block whose opening tag starts a line outside a fenced code block
// counts: a reply that shows the tag in an example keeps it. Visible text
// goes out as it comes, except a tail that could still turn into the
// block: trailing whitespace (dropped when the block follows it) and a
// partial opening tag at the start of a line. Whitespace alone goes out at
// flush; a partial tag stays held across flushes (a tool call between "<sugg"
// and "estions>" must not let the block out), goes out after them once
// the text shows it is not the tag, and is dropped if the reply ends on it
// (a Stop or a cut in the middle of the tag).
type suggestionFilter struct {
	pending string // visible text held back (see above)
	inBlock bool   // inside the block: text goes to block, not out
	// afterBlock: the block just closed, so whitespace that follows it
	// (its own line end) is dropped until other text comes, which then
	// starts a line of its own.
	afterBlock bool
	block      strings.Builder
	// beforeBlock is the whitespace taken off ahead of the block, put back
	// if the block turns out not to be one.
	beforeBlock string
	// out is where the text that went out leaves off: line start, code fence.
	out lineState
}

// maxSuggestionBlock is the most a block may hold, in bytes, before it is
// taken for something else: an opening tag with no close, followed by the
// rest of a reply, goes back into the reply instead of vanishing. Room for
// three of the longest lines in a four-byte script, with markers.
const maxSuggestionBlock = 2048

// write is what goes out now of the next piece of text.
func (f *suggestionFilter) write(delta string) string {
	var out strings.Builder
	emit := func(t string) {
		out.WriteString(t)
		f.out.feed(t)
	}
	s := delta
	for s != "" {
		if f.inBlock {
			f.block.WriteString(s)
			s = ""
			body := f.block.String()
			i := strings.Index(body, suggestionsClose)
			// Too long to be a block, however the text came in pieces:
			// the tag and what followed it are reply text.
			// A close still arriving in pieces may start at the cap at the
			// latest, so the wait runs that far past it.
			if (i < 0 && len(body) > maxSuggestionBlock+len(suggestionsClose)-1) || i > maxSuggestionBlock {
				f.inBlock = false
				f.block.Reset()
				emit(f.beforeBlock + suggestionsOpen + body)
				continue
			}
			if i < 0 {
				continue
			}
			f.block.Reset()
			f.block.WriteString(body[:i])
			f.inBlock = false
			f.afterBlock = true
			s = body[i+len(suggestionsClose):]
			continue
		}
		if f.afterBlock {
			if s = strings.TrimLeft(s, " \t\r\n"); s == "" {
				continue
			}
			f.afterBlock = false
			if f.out.notLineStart {
				s = "\n" + s
			}
		}
		text := f.pending + s
		f.pending, s = "", ""
		if i := f.openingTag(text); i >= 0 {
			before := strings.TrimRight(text[:i], " \t\r\n")
			emit(before)
			f.beforeBlock = text[len(before):i]
			f.inBlock = true
			f.block.Reset() // a later block wins
			s = text[i+len(suggestionsOpen):]
			continue
		}
		keep := f.heldTail(text)
		emit(text[:len(text)-keep])
		f.pending = text[len(text)-keep:]
	}
	return out.String()
}

// flush is the whitespace still held: sent before anything that is not
// reply text, and at the end. A held partial tag, and the block itself,
// stay held.
func (f *suggestionFilter) flush() string {
	if strings.TrimLeft(f.pending, " \t\r\n") != "" {
		return ""
	}
	rest := f.pending
	f.pending = ""
	f.out.feed(rest)
	return rest
}

// items is the suggestions the block held, cleaned (parseSuggestions).
func (f *suggestionFilter) items() []string {
	return parseSuggestions(f.block.String())
}

// counts is whether text from where the output leaves off up to at puts a
// tag there at the start of a line, outside a code fence.
func (f *suggestionFilter) counts(text string, at int) bool {
	st := f.out
	st.feed(text[:at])
	return !st.notLineStart && !st.inFence
}

// openingTag is where the first opening tag that counts starts in text, or -1.
func (f *suggestionFilter) openingTag(text string) int {
	for from := 0; from < len(text); {
		i := strings.Index(text[from:], suggestionsOpen)
		if i < 0 {
			return -1
		}
		if f.counts(text, from+i) {
			return from + i
		}
		from += i + 1
	}
	return -1
}

// heldTail is how many bytes at the end of text to hold back: whitespace,
// after the longest proper prefix of the opening tag that text ends with
// and that would count.
func (f *suggestionFilter) heldTail(text string) int {
	tag := 0
	for k := min(len(suggestionsOpen)-1, len(text)); k > 0; k-- {
		if strings.HasSuffix(text, suggestionsOpen[:k]) && f.counts(text, len(text)-k) {
			tag = k
			break
		}
	}
	j := len(text) - tag
	for j > 0 && isASCIISpace(text[j-1]) {
		j--
	}
	return len(text) - j
}

func isASCIISpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n'
}

// lineState follows text far enough to know whether the next byte starts a
// line (only spaces or tabs since the last newline) and whether it is
// inside a fenced code block. A fence opens on a line that starts with
// three or more backticks or tildes, and closes only on a line of the same
// character, at least as many, and nothing else: a ``` example inside a
// ```` block stays inside it.
type lineState struct {
	notLineStart bool // zero value: at the start of the first line
	// The current line's leading run of fence characters.
	runChar byte
	run     int
	runDone bool // the run has ended
	rest    bool // something other than spaces follows the run
	// The open fence, if any.
	inFence   bool
	fenceChar byte
	fenceLen  int
}

func (st *lineState) feed(s string) {
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '\n':
			st.endLine()
		case (c == ' ' || c == '\t') && !st.notLineStart:
		default:
			st.notLineStart = true
			if !st.runDone && (c == '`' || c == '~') && (st.run == 0 || c == st.runChar) {
				st.runChar = c
				st.run++
				continue
			}
			st.runDone = true
			if c != ' ' && c != '\t' && c != '\r' { // \r: a CRLF line end
				st.rest = true
			}
		}
	}
}

func (st *lineState) endLine() {
	switch {
	case st.inFence:
		if st.run >= st.fenceLen && st.runChar == st.fenceChar && !st.rest {
			st.inFence = false
		}
	case st.run >= 3:
		st.inFence, st.fenceChar, st.fenceLen = true, st.runChar, st.run
	}
	st.notLineStart, st.runChar, st.run, st.runDone, st.rest = false, 0, 0, false, false
}

// parseSuggestions is the block's lines as buttons: list markers, numbers
// and quotes off; blank, overlong, repeated and slash-command lines dropped
// (a press sends the text through the composer, where "/restart" is a
// command); at most maxSuggestions.
func parseSuggestions(body string) []string {
	var out []string
	seen := map[string]bool{}
	for _, line := range strings.Split(body, "\n") {
		line = trimListMarker(strings.TrimSpace(line))
		line = strings.TrimSpace(strings.Trim(line, "\"'“”‘’`"))
		if line == "" || strings.HasPrefix(line, "/") || utf8.RuneCountInString(line) > maxSuggestionRunes {
			continue
		}
		key := strings.ToLower(line)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, line)
		if len(out) == maxSuggestions {
			break
		}
	}
	return out
}

// trimListMarker takes "- ", "* ", "• ", "1. " or "2) " off the front of a
// line. A marker needs the space after it, so "-5 degrees" and "1.5
// hours" stay as they are.
func trimListMarker(line string) string {
	for _, m := range []string{"- ", "* ", "• ", "· "} {
		if strings.HasPrefix(line, m) {
			return strings.TrimSpace(line[len(m):])
		}
	}
	i := 0
	for i < len(line) && i < 3 && line[i] >= '0' && line[i] <= '9' {
		i++
	}
	if i > 0 && i+1 < len(line) && (line[i] == '.' || line[i] == ')') && line[i+1] == ' ' {
		return strings.TrimSpace(line[i+2:])
	}
	return line
}
