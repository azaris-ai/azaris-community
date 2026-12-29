package main

// What a command does, in words for someone who can't read it. This only says
// what the command itself shows, and only for commands and options it knows.
// Anything else makes the whole command unclear: the card then shows the
// command itself. It never says that a command is safe.

import (
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
)

// What a command can be found to do, from what matters most.
var commandDeeds = []struct{ does, says string }{
	{"delete", "delete files"},
	{"uninstall", "remove software"},
	{"install", "install software from the internet"},
	{"piped", "download a program from {site} and run it right away"},
	{"send", "send information to {site}"},
	{"away", "connect to another computer"},
	{"fetch", "download something from {site}"},
	{"rights", "change who can use some files"},
	{"off", "turn off or restart its computer"},
	{"stop", "stop programs that are running"},
	{"change", "change or write files"},
	{"run", "run a program"},
	{"read", "look at files or settings"},
	{"print", "show some text"},
}

// simpleCommands do the same whatever their options are.
var simpleCommands = wordMap(map[string]string{
	"delete": "rm rmdir unlink shred trash",
	"change": "mv cp tee touch mkdir ln truncate",
	"rights": "chmod chown chgrp setfacl",
	"off":    "shutdown reboot halt poweroff",
	"stop":   "kill pkill killall",
	"read":   "cat ls head tail grep egrep fgrep wc stat du df cut diff cmp md5sum sha1sum sha256sum whoami id uname ps env printenv which column tr jq",
	"print":  "echo printf pwd basename dirname",
	"":       "cd true false sleep test [",
})

// riskyOptions make a command that only reads do something else.
var riskyOptions = map[string]*regexp.Regexp{
	"sort": regexp.MustCompile(`^-[^-]*[oST]|^--(o|c|t|f)`),
	"tree": regexp.MustCompile(`^-[^-]*[oR]|^--(o|f)`),
	"file": regexp.MustCompile(`^-[^-]*[Cm]|^--(c|m)`),
	"rg":   regexp.MustCompile(`^--(pre|hostname-bin)`),
	"date": regexp.MustCompile(`^[^+]`), // a date sets the clock
}

var (
	assignment  = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*\+?=`)
	knownFolder = regexp.MustCompile(`^(/usr(/local)?|/opt/homebrew)?/s?bin/[^/]+$`)
	safeVar     = regexp.MustCompile(`^\$(\{(HOME|PWD|USER|TMPDIR)\}|(HOME|PWD|USER|TMPDIR)\b)`)
	runsScript  = regexp.MustCompile(`^-[a-z]*c$`)
	sedPrint    = regexp.MustCompile(`^(\d+(,(\d+|\$))?)?[pdq]$`)
	sedSwap     = regexp.MustCompile(`^s(/[^/\n]*/[^/\n]*/|\|[^|\n]*\|[^|\n]*\|)[gIip0-9]*$`)
	safeHeader  = regexp.MustCompile(`(?i)^(accept|content-type|user-agent)[a-z-]*:`)
	curlQuiet   = wordSet("silent show-error location fail fail-with-body remote-header-name compressed head include insecure verbose progress-bar create-dirs ipv4 ipv6 http1.1 http2 get no-progress-meter")
	curlValued  = wordSet("output-dir max-time connect-timeout retry retry-delay retry-max-time user-agent write-out range")
	wgetQuiet   = wordSet("-q -c -N -nv -nc -S -v --quiet --continue --timestamping --no-verbose --no-clobber --spider --no-check-certificate --show-progress")
	wgetValued  = wordSet("-O -P -T -t -U --output-document --directory-prefix --timeout --tries --user-agent")
	shellNames  = wordSet("sh bash zsh dash ksh")
	otherRuns   = wordSet("python python3 node ruby perl php deno bun npx uvx make eval source .")
	installers  = wordSet("pip pip3 npm pnpm yarn apt apt-get brew gem cargo uv go apk dnf")
	keywords    = wordSet("if then elif else while until do ! { time")
	closers     = wordSet("fi done } esac")
)

func wordSet(words string) map[string]bool {
	set := map[string]bool{}
	for w := range strings.FieldsSeq(words) {
		set[w] = true
	}
	return set
}

func wordMap(groups map[string]string) map[string]string {
	all := map[string]string{}
	for what, words := range groups {
		for w := range strings.FieldsSeq(words) {
			all[w] = what
		}
	}
	return all
}

// shellCommand is one command of a line, its quotes taken off.
type shellCommand struct {
	words   []string
	writes  bool // sends its output into a file
	piped   bool // reads what the command before it wrote
	unclear bool // holds something only the shell can work out
}

// shellCommands takes a command line apart. What it can't be sure of marks
// that command as unclear.
func shellCommands(line string) (all []shellCommand) {
	var now shellCommand
	var word strings.Builder
	begun, heredoc, redirect := false, false, ""
	endWord := func() {
		if !begun {
			return
		}
		w := word.String()
		word.Reset()
		begun = false
		switch {
		case redirect == "":
			now.words = append(now.words, w)
		case w == "/dev/null" || w == "/dev/stdout" || w == "/dev/stderr" || redirect == ">&" && strings.Trim(w, "0123456789-") == "":
		case strings.HasPrefix(w, "/dev/"):
			now.unclear = true // it can be a connection
		case strings.Contains(redirect, ">"):
			now.writes = true
		}
		redirect = ""
	}
	endCommand := func(piped bool) {
		endWord()
		if redirect != "" {
			now.unclear = true
		}
		if len(now.words) > 0 || now.unclear || now.writes {
			all = append(all, now)
		}
		now, redirect = shellCommand{piped: piped}, ""
	}
	for i := 0; i < len(line); i++ {
		c := line[i]
		next := byte(0)
		if i+1 < len(line) {
			next = line[i+1]
		}
		switch {
		case c == '\\':
			if i++; next != '\n' && next != 0 {
				word.WriteByte(next)
				begun = true
			}
		case c == '\'':
			end := strings.IndexByte(line[i+1:], '\'')
			if end < 0 {
				now.unclear = true
				end = len(line) - i - 1
			}
			word.WriteString(line[i+1 : i+1+end])
			begun = true
			i += end + 1
		case c == '"':
			begun = true
			for i++; i < len(line) && line[i] != '"'; i++ {
				if line[i] == '\\' && i+1 < len(line) && strings.IndexByte("\\\"$`", line[i+1]) >= 0 {
					i++
				} else if line[i] == '`' || line[i] == '$' && !safeVar.MatchString(line[i:]) {
					now.unclear = true
				}
				word.WriteByte(line[i])
			}
			if i >= len(line) {
				now.unclear = true
			}
		case c == '#' && !begun:
			for i+1 < len(line) && line[i+1] != '\n' {
				i++
			}
		case c == '$' && next == '(' || c == '`' || (c == '<' || c == '>') && next == '(':
			// What it runs is read like any other command. It is part of this
			// one, so neither is clear.
			now.unclear = true
			endCommand(false)
			now.unclear = true
			if c != '`' {
				i++
			}
		case c == '$':
			if !safeVar.MatchString(line[i:]) {
				now.unclear = true
			}
			word.WriteByte(c)
			begun = true
		case c == '&' && next == '>':
			endWord()
			redirect = ">"
			for i++; i+1 < len(line) && line[i+1] == '>'; i++ {
			}
		case c == '<' || c == '>':
			if begun && strings.Trim(word.String(), "0123456789") == "" {
				word.Reset() // the number of what is sent on
				begun = false
			}
			endWord()
			redirect = string(c)
			for i+1 < len(line) && (line[i+1] == c || line[i+1] == '&' || line[i+1] == '|' || line[i+1] == '>') {
				i++
				redirect += string(line[i])
			}
			if redirect == "<<" {
				now.unclear, heredoc = true, true
			}
		case c == '\n' && heredoc:
			endCommand(false)
			return all // what follows is text, and then more that isn't read
		case c == '|':
			endCommand(next != '|')
			if next == '|' || next == '&' {
				i++
			}
		case c == ';' || c == '&' || c == '\n' || c == '(' || c == ')':
			endCommand(false)
		case c == ' ' || c == '\t' || c == '\r':
			endWord()
		default:
			word.WriteByte(c)
			begun = true
		}
	}
	endCommand(false)
	return all
}

// commandWords is what a command line was found to do.
type commandWords struct {
	does    map[string]bool
	sites   []string
	loaded  bool // something was downloaded
	unclear bool
}

func (c *commandWords) site(address string) {
	if !strings.Contains(address, "://") {
		address = "http://" + address
	}
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" || u.Scheme != "http" && u.Scheme != "https" {
		c.unclear = true
		return
	}
	if u.RawQuery != "" || u.User != nil {
		c.does["send"] = true
	}
	if site := strings.TrimPrefix(u.Hostname(), "www."); !slices.Contains(c.sites, site) {
		c.sites = append(c.sites, site)
	}
}

func (c *commandWords) readLine(line string, depth int) {
	for _, cmd := range shellCommands(line) {
		c.unclear = c.unclear || cmd.unclear
		if cmd.writes {
			c.does["change"] = true
		}
		c.read(cmd.words, cmd.piped, depth)
	}
}

// read adds what one command does. depth is how many commands it is inside.
func (c *commandWords) read(words []string, piped bool, depth int) {
	for len(words) > 0 {
		w := words[0]
		switch {
		case closers[w] || w == "for" || w == "case" || w == "select" || w == "function":
			c.unclear = c.unclear || !closers[w] && w != "for"
			return
		case assignment.MatchString(w):
			c.unclear = true // it can change what the command does
		case slices.Contains([]string{"sudo", "nohup", "command", "exec", "env"}, w) && len(words) > 1:
			c.unclear = c.unclear || strings.HasPrefix(words[1], "-")
		case keywords[w]:
		default:
			c.command(words, piped, depth)
			return
		}
		words = words[1:]
	}
}

func (c *commandWords) command(words []string, piped bool, depth int) {
	name, rest := words[0], words[1:]
	if strings.Contains(name, "/") {
		if !knownFolder.MatchString(name) {
			c.does["run"], c.unclear = true, true
			return
		}
		name = path.Base(name)
	}
	some := func(match func(string) bool) bool { return slices.ContainsFunc(rest, match) }
	starts := func(leads ...string) bool {
		return some(func(w string) bool {
			return slices.ContainsFunc(leads, func(lead string) bool { return strings.HasPrefix(w, lead) })
		})
	}
	plain := slices.DeleteFunc(slices.Clone(rest), func(w string) bool { return strings.HasPrefix(w, "-") })
	first := ""
	if len(plain) > 0 {
		first = plain[0]
	}
	if what, ok := simpleCommands[name]; ok {
		if what != "" {
			c.does[what] = true
		}
		return
	}
	if risky := riskyOptions[name]; risky != nil {
		if some(risky.MatchString) {
			c.unclear = true
			return
		}
		c.does["read"] = true
		return
	}
	switch {
	case shellNames[name]:
		if i := slices.IndexFunc(rest, runsScript.MatchString); i == 0 && len(rest) == 2 && depth < 3 {
			c.readLine(rest[1], depth+1)
			return
		}
		if piped && c.loaded && len(plain) == 0 {
			c.does["piped"] = true
		} else {
			c.does["run"] = true
		}
		c.unclear = true
	case otherRuns[name]:
		if piped && c.loaded && len(plain) == 0 {
			c.does["piped"] = true
		} else {
			c.does["run"] = true
		}
		c.unclear = true
	case installers[name]:
		if name == "uv" && first == "pip" && len(plain) > 1 {
			first = plain[1]
		}
		switch first {
		case "install", "i", "add", "upgrade", "update", "get", "ci":
			c.does["install"] = true
		case "remove", "uninstall", "purge":
			c.does["uninstall"] = true
		default:
			c.unclear = true
		}
	case name == "uniq" && len(plain) < 2:
		c.does["read"] = true
	case name == "sed":
		what, ok := "read", len(rest) > 0
		if ok && (strings.HasPrefix(rest[0], "-i") || rest[0] == "--in-place") {
			what, rest = "change", rest[1:]
			ok = len(rest) > 0
		}
		for i, w := range rest {
			script := i == 0 || i == 1 && strings.HasPrefix(rest[0], "-")
			ok = ok && (w == "-n" || w == "-E" || w == "-r" || !strings.HasPrefix(w, "-") && (!script || sedPrint.MatchString(w) || sedSwap.MatchString(w)))
		}
		c.known(what, ok)
	case name == "find":
		c.find(rest, depth)
	case name == "xargs":
		c.xargs(rest, depth)
	case name == "curl":
		c.curl(rest)
	case name == "wget":
		c.wget(rest)
	case name == "git":
		if len(rest) > 1 && rest[0] == "-C" {
			rest = rest[2:]
		}
		if len(rest) == 0 || starts("--ou", "--ex", "--up", "--rec", "--open", "--conf", "--tem", "-O") || some(func(w string) bool { return strings.Contains(w, "::") }) {
			c.unclear = true
			return
		}
		sub, options := rest[0], rest[1:]
		switch sub {
		case "status", "log", "diff", "show":
			c.does["read"] = true
		case "branch":
			c.known("read", !slices.ContainsFunc(options, func(w string) bool { return !slices.Contains([]string{"-a", "-r", "-v", "-vv", "--all", "--list"}, w) }))
		case "add", "commit", "init":
			c.does["change"] = true
		case "rm", "clean":
			c.does["delete"] = true
		case "push", "clone", "pull", "fetch":
			if sub == "push" {
				c.does["send"] = true
			} else {
				c.does["fetch"] = true
			}
			if sub == "pull" {
				c.does["change"] = true
			}
			if i := slices.IndexFunc(options, func(w string) bool { return strings.Contains(w, "://") }); i >= 0 {
				c.site(options[i])
			}
			c.unclear = c.unclear || slices.ContainsFunc(options, func(w string) bool { return strings.HasPrefix(w, "-u") && sub != "push" || strings.HasPrefix(w, "-c") })
		default:
			c.unclear = true
		}
	case slices.Contains([]string{"ssh", "scp", "sftp", "ftp", "nc", "ncat", "telnet", "rsync"}, name):
		if name != "rsync" || some(func(w string) bool { return strings.Contains(w, ":") }) {
			c.does["away"] = true
		}
		c.unclear = true // what happens there isn't told here
	default:
		c.unclear = true
	}
}

func (c *commandWords) known(what string, ok bool) {
	if ok {
		c.does[what] = true
	} else {
		c.unclear = true
	}
}

func (c *commandWords) find(words []string, depth int) {
	c.does["read"] = true
	for i := 0; i < len(words); i++ {
		switch w := words[i]; {
		case w == "-delete":
			c.does["delete"] = true
		case w == "-exec" || w == "-execdir":
			end := slices.IndexFunc(words[i:], func(w string) bool { return w == ";" || w == "+" })
			if end < 2 || depth > 2 {
				c.unclear = true
				return
			}
			c.read(words[i+1:i+end], false, depth+1)
			i += end
		case strings.HasPrefix(w, "-ok") || strings.HasPrefix(w, "-f") && w != "-follow" && w != "-false" && w != "-fstype":
			c.unclear = true
		}
	}
}

func (c *commandWords) xargs(words []string, depth int) {
	for len(words) > 0 && strings.HasPrefix(words[0], "-") {
		switch w := words[0]; {
		case w == "-0" || w == "-r" || w == "-t":
		case (w == "-n" || w == "-P" || w == "-L" || w == "-I") && len(words) > 1:
			words = words[1:]
		default:
			c.unclear = true
			return
		}
		words = words[1:]
	}
	if len(words) > 0 && depth < 3 {
		c.read(words, false, depth+1)
	}
}

// curl and wget name everything they send in their options, so one that isn't
// known makes the command unclear.
func (c *commandWords) curl(words []string) {
	sites, odd := 0, false
	for i := 0; i < len(words); i++ {
		w := words[i]
		take := func(rest string) string { // an option's value, in this word or the next
			if rest != "" || i+1 >= len(words) {
				return rest
			}
			i++
			return words[i]
		}
		header := func(value string) { c.unclear = c.unclear || !safeHeader.MatchString(value) }
		method := func(value string) {
			if value != "GET" && value != "HEAD" {
				c.does["send"] = true
			}
		}
		if !strings.HasPrefix(w, "-") || w == "-" {
			// After an option that isn't known this can be its value.
			if !odd || strings.Contains(w, "://") {
				c.site(w)
				sites++
			}
			continue
		}
		if long, ok := strings.CutPrefix(w, "--"); ok {
			long, value, _ := strings.Cut(long, "=")
			switch {
			case strings.HasPrefix(long, "data") || strings.HasPrefix(long, "form") || long == "json" || long == "upload-file" || long == "url-query":
				take(value)
				c.does["send"] = true
			case long == "remote-name":
				c.does["change"] = true
			case long == "output":
				c.saves(take(value))
			case curlQuiet[long]:
			case curlValued[long]:
				take(value)
			case long == "header":
				header(take(value))
			case long == "request":
				method(take(value))
			case long == "url":
				c.site(take(value))
				sites++
			default:
				c.unclear, odd = true, true
			}
			continue
		}
	short:
		for at := 1; at < len(w); at++ {
			rest := w[at+1:]
			switch w[at] {
			case 's', 'S', 'L', 'f', 'g', 'k', 'i', 'I', 'v', 'J', 'N', '4', '6', '#', 'G':
			case 'O':
				c.does["change"] = true
			case 'o':
				c.saves(take(rest))
				break short
			case 'm', 'A', 'r', 'w':
				take(rest)
				break short
			case 'd', 'F', 'T':
				take(rest)
				c.does["send"] = true
				break short
			case 'X':
				method(take(rest))
				break short
			case 'H':
				header(take(rest))
				break short
			default:
				c.unclear, odd = true, true
				break short
			}
		}
	}
	c.loads(sites)
}

func (c *commandWords) saves(file string) {
	if file != "-" && file != "/dev/null" {
		c.does["change"] = true
	}
}

// loads ends a download from this many addresses. Sending something says
// more than what comes back.
func (c *commandWords) loads(sites int) {
	c.loaded = true
	c.unclear = c.unclear || sites == 0
	if !c.does["send"] {
		c.does["fetch"] = true
	}
}

func (c *commandWords) wget(words []string) {
	sites := 0
	for i := 0; i < len(words); i++ {
		w := words[i]
		option, _, joined := strings.Cut(w, "=")
		switch {
		case !strings.HasPrefix(w, "-"):
			c.site(w)
			sites++
		case strings.HasPrefix(w, "--post") || strings.HasPrefix(w, "--body") || strings.HasPrefix(w, "--method"):
			c.does["send"] = true
			if !joined {
				i++
			}
		case wgetQuiet[w]:
		case wgetValued[option]:
			if !joined {
				i++
			}
		case w == "-qO-" || w == "-O-":
		case w == "-qO":
			i++
		default:
			c.unclear = true
		}
	}
	c.loads(sites)
}

// plainCommand says what a command does, and whether that is all of it. It
// says nothing when the part it can't tell is all that matters.
func plainCommand(command string) (text string, clear bool) {
	c := commandWords{does: map[string]bool{}}
	c.readLine(command, 0)
	site := "the internet"
	if len(c.sites) == 1 {
		site = c.sites[0]
	} else if len(c.sites) > 1 {
		site = c.sites[0] + " and other websites"
	}
	var says []string
	for _, d := range commandDeeds {
		weak := d.does == "read" || d.does == "print"
		if c.does[d.does] && !(d.does == "fetch" && c.does["piped"]) && !(weak && (len(says) > 0 || c.unclear)) {
			says = append(says, strings.ReplaceAll(d.says, "{site}", site))
		}
	}
	if len(says) == 0 {
		return "", false
	}
	text = says[0]
	if n := len(says); n > 1 {
		text = strings.Join(says[:n-1], ", ") + " and " + says[n-1]
	}
	text = "It will " + text + "."
	if c.does["delete"] {
		text += " Deleted files can’t be brought back."
	}
	if c.unclear {
		text += " It can do more than this, so look at the command first."
	}
	return text, !c.unclear
}
