package main

import (
	"regexp"
	"strings"
	"unicode/utf16"
)

// splitReply cuts a long reply into messages a channel accepts, at a blank
// line, a line end or a space when there is one. A code block that doesn't fit
// is closed at the cut and opened again in the next message, so each message
// shows its code as code. limit counts UTF-16 units, the way chat apps do.
// Nothing is dropped but the white space at a cut outside code.
func splitReply(text string, limit int) (parts []string) {
	text = strings.TrimSpace(text)
	fence := "" // the line that opened the block the rest is in
	for text != "" {
		head, tail := "", ""
		if fence != "" {
			head = fence + "\n"
		}
		end := cutAt(text, limit-utf16Len(head))
		if end < len(text) || openFence(text, fence) != "" {
			// Any cut may need a closing line.
			end = cutAt(text, limit-utf16Len(head)-maxFenceMark-1)
			end = betterCut(text, end, fence)
		}
		within := openFence(text[:end], fence)
		body, rest := text[:end], text[end:]
		if within != "" {
			tail = "\n" + fenceMark(within)
			body = strings.TrimSuffix(body, "\n")
			rest = strings.TrimPrefix(rest, "\n")
			if first, after, _ := strings.Cut(rest, "\n"); closesFence(first, within) {
				within, rest = "", strings.TrimSpace(after)
			}
		} else {
			body, rest = strings.TrimRight(body, " \t\r\n"), strings.TrimSpace(rest)
		}
		if part := head + body + tail; strings.TrimSpace(part) != "" {
			parts = append(parts, part)
		}
		text, fence = rest, within
	}
	return parts
}

// cutAt is how many bytes of text fit in limit, and at least one letter.
func cutAt(text string, limit int) int {
	size := 0
	for i, r := range text {
		if size += max(1, utf16.RuneLen(r)); size > limit && i > 0 {
			return i
		}
	}
	return len(text)
}

// betterCut moves a cut back to where a reader would make it.
func betterCut(text string, end int, fence string) int {
	if end >= len(text) {
		return end
	}
	// A cut near the start would make a pile of tiny messages.
	least := end / 3
	within := openFence(text[:end], fence)
	if within != "" {
		// Take a block that begins near the end along to the next message.
		if start := lastFence(text[:end]); start > end*2/3 {
			return start
		}
		if i := strings.LastIndexByte(text[:end], '\n'); i > least {
			return i + 1
		}
		return end
	}
	for _, at := range []string{"\n\n", "\n", " "} {
		if i := strings.LastIndex(text[:end+1], at); i > least && openFence(text[:i], fence) == "" {
			return i
		}
	}
	return end
}

const maxFenceMark = 10

var fenceLine = regexp.MustCompile("^ {0,12}(`{3,10}|~{3,10})[ \t]*([a-zA-Z0-9+#._-]{0,30})[ \t]*$")

// opensFence reports whether a line begins a code block.
func opensFence(line string) bool { return fenceLine.MatchString(strings.TrimSuffix(line, "\r")) }

func fenceMark(line string) string {
	if m := fenceLine.FindStringSubmatch(strings.TrimSuffix(line, "\r")); m != nil {
		return m[1]
	}
	return "```"
}

// closesFence reports whether a line ends the block that fence began.
func closesFence(line, fence string) bool {
	m := fenceLine.FindStringSubmatch(strings.TrimSuffix(line, "\r"))
	return m != nil && m[2] == "" && strings.HasPrefix(m[1], fenceMark(fence))
}

// openFence is the line of the code block still open at the end of text, or
// "". fence is the one open at its start.
func openFence(text, fence string) string {
	for line := range strings.SplitSeq(text, "\n") {
		switch {
		case fence == "" && opensFence(line):
			fence = strings.TrimSpace(line)
		case fence != "" && closesFence(line, fence):
			fence = ""
		}
	}
	return fence
}

// lastFence is where the last line that looks like a fence begins, or -1.
func lastFence(text string) int {
	at, last := 0, -1
	for line := range strings.SplitAfterSeq(text, "\n") {
		if opensFence(strings.TrimSuffix(line, "\n")) {
			last = at
		}
		at += len(line)
	}
	return last
}
