package main

// Agents write Markdown out of habit. Each channel has its own way to show
// bold text, code and links, or none.

import (
	"html"
	"regexp"
	"strconv"
	"strings"
)

type markup struct {
	escape func(string) string
	bold   [2]string
	italic [2]string
	code   [2]string
	block  [2]string
	link   func(label, url string) string
}

func same(s string) string { return s }

func plainLink(label, url string) string {
	if label == url || label == "" {
		return url
	}
	return label + " (" + url + ")"
}

var (
	plainMarkup    = markup{escape: same, link: plainLink}
	whatsAppMarkup = markup{escape: same, bold: [2]string{"*", "*"}, italic: [2]string{"_", "_"}, code: [2]string{"`", "`"}, block: [2]string{"```\n", "\n```"}, link: plainLink}
	slackMarkup    = markup{escape: slackEscape, bold: [2]string{"*", "*"}, italic: [2]string{"_", "_"}, code: [2]string{"`", "`"}, block: [2]string{"```\n", "\n```"},
		link: func(label, url string) string { return "<" + url + "|" + label + ">" }}
	telegramMarkup = markup{escape: html.EscapeString, bold: [2]string{"<b>", "</b>"}, italic: [2]string{"<i>", "</i>"}, code: [2]string{"<code>", "</code>"}, block: [2]string{"<pre>", "</pre>"},
		link: func(label, url string) string { return `<a href="` + url + `">` + label + "</a>" }}
)

// slackEscape also keeps <!channel>, <!here> and <@U…> from notifying anyone.
func slackEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}

var (
	markCode    = regexp.MustCompile("`([^`\n]+)`")
	markLink    = regexp.MustCompile(`\[([^\]\n]+)\]\((https?://[^\s)]+)\)`)
	markBold    = regexp.MustCompile(`\*\*([^*\n]+)\*\*`)
	markItalic  = regexp.MustCompile(`(^|[\s(])\*([^*\s][^*\n]*)\*`)
	markHeading = regexp.MustCompile(`(?m)^#{1,6}[ \t]+(.+?)[ \t]*#*$`)
	markBullet  = regexp.MustCompile(`(?m)^([ \t]*)[-*][ \t]+`)
	markKept    = regexp.MustCompile("\x00([0-9]+)\x00")
)

// render turns Markdown into what the channel shows.
func (m markup) render(text string) string {
	text = strings.NewReplacer("\x00", "", "\x01", "", "\x02", "").Replace(text)
	var kept []string
	keep := func(s string) string {
		kept = append(kept, s)
		return "\x00" + strconv.Itoa(len(kept)-1) + "\x00"
	}
	text = replaceBlocks(text, func(code string) string { return keep(m.block[0] + m.escape(code) + m.block[1]) })
	text = markCode.ReplaceAllStringFunc(text, func(s string) string {
		return keep(m.code[0] + m.escape(markCode.FindStringSubmatch(s)[1]) + m.code[1])
	})
	text = markLink.ReplaceAllStringFunc(text, func(s string) string {
		part := markLink.FindStringSubmatch(s)
		return keep(m.link(m.escape(strings.ReplaceAll(part[1], "**", "")), m.escape(part[2])))
	})
	text = m.escape(text)
	text = markBullet.ReplaceAllString(text, "$1• ")
	text = markHeading.ReplaceAllStringFunc(text, func(s string) string {
		return "\x01" + strings.ReplaceAll(markHeading.FindStringSubmatch(s)[1], "**", "") + "\x02"
	})
	text = markBold.ReplaceAllString(text, "\x01$1\x02")
	text = markItalic.ReplaceAllStringFunc(text, func(s string) string {
		part := markItalic.FindStringSubmatch(s)
		return part[1] + m.italic[0] + part[2] + m.italic[1]
	})
	// Last, or a single * for bold would be taken for italic.
	text = strings.NewReplacer("\x01", m.bold[0], "\x02", m.bold[1]).Replace(text)
	for range 2 { // a link may hold code
		text = markKept.ReplaceAllStringFunc(text, func(s string) string {
			i, _ := strconv.Atoi(markKept.FindStringSubmatch(s)[1])
			if i < 0 || i >= len(kept) {
				return ""
			}
			return kept[i]
		})
	}
	return text
}

// replaceBlocks swaps every code block for what with makes of its code.
func replaceBlocks(text string, with func(code string) string) string {
	var out, code []string
	fence, indent := "", ""
	for line := range strings.SplitSeq(text, "\n") {
		switch {
		case fence == "" && opensFence(line):
			fence, code = strings.TrimSpace(line), nil
			indent = line[:len(line)-len(strings.TrimLeft(line, " "))]
		case fence == "":
			out = append(out, line)
		case closesFence(line, fence):
			out, fence = append(out, with(strings.Join(code, "\n"))), ""
		default:
			code = append(code, strings.TrimPrefix(line, indent))
		}
	}
	if fence != "" {
		out = append(out, with(strings.Join(code, "\n")))
	}
	return strings.Join(out, "\n")
}
