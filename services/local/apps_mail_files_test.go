package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestFilesOnEmail(t *testing.T) {
	s := liveServer(t, t.TempDir())
	m := s.backend.(*managedRuntime)
	h := s.agents.apps
	yes, no := true, false
	var got []scriptRequest
	h.script = func(_ context.Context, _, command, _ string, req scriptRequest) (scriptReply, error) {
		if command == "check" {
			return scriptReply{OK: true, Tools: []appTool{{Name: "email_send", Annotations: toolHints{ReadOnly: &no}}, {Name: mailSaveTool, Annotations: toolHints{ReadOnly: &yes}}}}, nil
		}
		got = append(got, req)
		if req.Tool == mailSaveTool {
			return scriptReply{OK: true, File: &mailFile{"../Q4: plan.txt", []byte("the plan")}}, nil
		}
		return scriptReply{Ask: "Send this email with its attachments?", Detail: "To: bo@example.com"}, nil
	}
	act(t, s, map[string]any{"action": "connect", "app": "email", "values": map[string]string{"provider": "fastmail", "email": "me@example.com", "password": "abcd-efgh"}}, 200)

	for name, text := range map[string]string{"report.pdf": "%PDF", "auth.json": "{}"} {
		if err := os.WriteFile(filepath.Join(m.hermesHome, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	useApp(s, "email_send", `{"to":"bo@example.com","attachments":["report.pdf","`+filepath.Join(m.hermesHome, "report.pdf")+`"]}`)
	if len(got) != 1 || got[0].Approved {
		t.Fatal("it went out without a yes:", got)
	}
	files, _ := got[0].Args["attachments"].([]mailFile)
	if len(files) != 2 || files[0].Name != "report.pdf" || !bytes.Equal(files[1].Data, []byte("%PDF")) {
		t.Fatal(files)
	}
	useApp(s, "email_send", `{"to":"bo@example.com","attachments":[]}`)
	if _, there := got[1].Args["attachments"]; there {
		t.Fatal(got[1].Args)
	}
	got = nil
	for args, said := range map[string]string{
		`["none.pdf"]`:              "There is no file at",
		`["auth.json"]`:             "There is no file at",
		`["/etc/hosts"]`:            "There is no file at",
		`[{"name":"a","data":"b"}]`: "a list of paths",
		`{"name":"a"}`:              "a list of paths",
		`["` + strings.Repeat(`a","`, mailFilesMost) + `a"]`: "up to 20 files",
	} {
		if text := useApp(s, "email_send", `{"to":"bo@example.com","attachments":`+args+`}`); !strings.Contains(text, said) {
			t.Fatal(args, text)
		}
	}
	big, err := os.Create(filepath.Join(m.hermesHome, "big.bin"))
	if err != nil {
		t.Fatal(err)
	}
	big.Truncate(mailFilesMax)
	big.Close()
	if text := useApp(s, "email_send", `{"to":"bo@example.com","attachments":["report.pdf","big.bin"]}`); !strings.Contains(text, "bigger than 25 MB") {
		t.Fatal(text)
	}
	if got != nil {
		t.Fatal("the mail script heard of it")
	}

	// Somebody else's words never reach the agent's files.
	if slices.ContainsFunc(h.guestOffers(s.id), func(o appOffer) bool { return o.tool.Name == mailSaveTool }) {
		t.Fatal("offered to others")
	}

	// A saved file lands on the computer, under a name both can use.
	if text := useApp(s, mailSaveTool, `{"uid":"1"}`); !strings.Contains(text, computerOffMessage) {
		t.Fatal(text)
	}
	bin := t.TempDir()
	saw := filepath.Join(bin, "saw")
	os.WriteFile(filepath.Join(bin, "ssh"), []byte(`#!/bin/sh
read -r line
case "$line" in
*'"op":"stat"'*) echo '{"error":"none","missing":true}' ;;
*) echo "$line" >> '`+saw+`'; cat >> '`+saw+`'; echo '{}' ;;
esac
`), 0o700)
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	m.computer, m.user = &agentComputer{host: "computer", keys: bin}, &agentUser{1}
	defer func() { m.computer, m.user = nil, nil }()
	if text := useApp(s, mailSaveTool, `{"uid":"1"}`); text != "Saved on your computer: "+m.home()+"/from-email/Q4_ plan.txt (8 bytes)." {
		t.Fatal(text)
	}
	if raw, _ := os.ReadFile(saw); !strings.Contains(string(raw), "the plan") {
		t.Fatal(string(raw))
	}
}
