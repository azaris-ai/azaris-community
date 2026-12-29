package main

// Mailboxes over IMAP and SMTP, and Apple Calendar over CalDAV. Both sign in
// with an app password. integrations/mail_calendar.py does the talking.

import (
	"errors"
	"net"
	"slices"
	"strconv"
	"strings"
)

type mailServer struct{ host, port, security string }

// mailPresets are the servers of the providers on the card. zoho_eu and gmail
// were choices in earlier releases; their mailboxes go on working.
var mailPresets = map[string][2]mailServer{
	"icloud":    {{"imap.mail.me.com", "993", "tls"}, {"smtp.mail.me.com", "587", "starttls"}},
	"yahoo":     {{"imap.mail.yahoo.com", "993", "tls"}, {"smtp.mail.yahoo.com", "465", "tls"}},
	"aol":       {{"imap.aol.com", "993", "tls"}, {"smtp.aol.com", "465", "tls"}},
	"namecheap": {{"mail.privateemail.com", "993", "tls"}, {"mail.privateemail.com", "465", "tls"}},
	"fastmail":  {{"imap.fastmail.com", "993", "tls"}, {"smtp.fastmail.com", "465", "tls"}},
	"zoho":      {{"imap.zoho.com", "993", "tls"}, {"smtp.zoho.com", "465", "tls"}},
	"zoho_eu":   {{"imap.zoho.eu", "993", "tls"}, {"smtp.zoho.eu", "465", "tls"}},
	"gmail":     {{"imap.gmail.com", "993", "tls"}, {"smtp.gmail.com", "465", "tls"}},
}

func emailSpec() *appSpec {
	security := []string{"tls", "starttls"}
	labels := []string{"TLS (implicit)", "STARTTLS"}
	return &appSpec{ID: appEmail, Name: "Email (IMAP)", Kind: "email", Script: true, Max: 10, Noun: "mailbox", Label: "email",
		About: "iCloud, Yahoo, AOL, Namecheap Private Email, Fastmail, Zoho, or any IMAP mailbox.",
		Fields: []appField{
			{Key: "provider", Label: "Provider", Options: []string{"icloud", "yahoo", "aol", "namecheap", "fastmail", "zoho", "custom", "zoho_eu", "gmail", "privateemail"}},
			{Key: "email", Label: "Email address"},
			{Key: "password", Label: "App password", Secret: true},
			{Key: "name", Label: "Name on sent mail", Optional: true},
			{Key: "login", Label: "Login", Optional: true},
			{Key: "imap_host", Label: "IMAP server", Optional: true}, {Key: "imap_port", Label: "IMAP port", Optional: true},
			{Key: "imap_security", Label: "IMAP security", Options: security, OptionLabels: labels},
			{Key: "smtp_host", Label: "SMTP server", Optional: true}, {Key: "smtp_port", Label: "SMTP port", Optional: true},
			{Key: "smtp_security", Label: "SMTP security", Options: security, OptionLabels: labels},
		}}
}

func calendarSpec() *appSpec {
	return &appSpec{ID: appCalendar, Name: "Apple Calendar", Kind: "email", Script: true,
		About: "Your iCloud calendar, the one on your iPhone and Mac: see what's on, find free time, and add, move or delete events when you say so.",
		How: []string{
			"Apple has no sign-in button for calendars, so this uses an app-specific password: with two-factor authentication on, open account.apple.com → Sign-In and Security → App-Specific Passwords and create one. Azaris checks it with iCloud. It also opens your iCloud mail and contacts, and changing your Apple Account password cancels it (then make a new one here).",
			"Your agent can read every calendar in iCloud and find free time. Adding, changing and deleting events each wait for your OK, and changes show up on all your Apple devices. It can't send invitations.",
		},
		Link:   &appLink{"Open your Apple Account", "https://account.apple.com/account/manage"},
		Fields: []appField{{Key: "email", Label: "Apple Account email", Placeholder: "you@icloud.com"}, {Key: "password", Label: "App-specific password", Placeholder: "xxxx-xxxx-xxxx-xxxx", Secret: true}}}
}

// fixMailbox checks a mailbox and fills in its provider's servers.
func fixMailbox(v map[string]string, insecure bool) error {
	if err := validateAccountEmail(v["email"]); err != nil {
		return err
	}
	if err := validateAppPassword(v["password"]); err != nil {
		return err
	}
	if strings.ContainsAny(v["name"], "<>\"") || len(v["name"]) > 200 {
		return errors.New("Leave out <, > and quotes from the name.")
	}
	if v["provider"] == "privateemail" {
		v["provider"] = "namecheap"
	}
	preset, known := mailPresets[v["provider"]]
	if known {
		delete(v, "login")
	} else if v["provider"] != "custom" {
		return errors.New("Choose a mail provider.")
	}
	for i, kind := range []string{"imap", "smtp"} {
		if known {
			v[kind+"_host"], v[kind+"_port"], v[kind+"_security"] = preset[i].host, preset[i].port, preset[i].security
			continue
		}
		host, name := strings.ToLower(strings.TrimSuffix(v[kind+"_host"], ".")), strings.ToUpper(kind)
		if !isPublicHostname(host) && !(insecure && net.ParseIP(host) != nil) {
			return errors.New("Enter your provider's " + name + " server, such as " + kind + ".example.com.")
		}
		if v[kind+"_port"] == "" {
			v[kind+"_port"] = map[string]string{"imaptls": "993", "imapstarttls": "143", "smtptls": "465", "smtpstarttls": "587"}[kind+v[kind+"_security"]]
		}
		port, err := strconv.Atoi(v[kind+"_port"])
		if err != nil || port < 1 || port > 65535 {
			return errors.New("Enter the " + name + " port as a number.")
		}
		if !slices.Contains([]string{"tls", "starttls"}, v[kind+"_security"]) {
			return errors.New("Choose TLS or STARTTLS for " + name + ".")
		}
		v[kind+"_host"] = host
	}
	return nil
}

func validateAccountEmail(raw string) error {
	at := strings.IndexByte(raw, '@')
	domain := raw[at+1:]
	if len(raw) > 254 || at <= 0 || at != strings.LastIndexByte(raw, '@') || !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") ||
		strings.ContainsFunc(raw, func(r rune) bool { return r < 0x21 || r > 0x7e || strings.ContainsRune(`<>",;`, r) }) {
		return errors.New("Enter a valid email address.")
	}
	return nil
}

func validateAppPassword(raw string) error {
	if len(raw) < 4 || len(raw) > 256 || strings.ContainsFunc(raw, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
		return errors.New("Enter a valid app password.")
	}
	return nil
}
