package main

// The apps that have no MCP server of their own go through small scripts in
// integrations/. One runs for each call, gets the account's key on stdin and
// ends. It runs as a Unix user of its own, so neither an agent nor the server
// can be reached from it, and no agent can look into it.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

const (
	scriptDir      = "/opt/azaris/integrations"
	providerScript = "provider_tools.py"
	mailScript     = "mail_calendar.py"
	scriptUser     = agentUserBase - 1 // nobody else's
)

type scriptRequest struct {
	Creds    map[string]string `json:"creds"`
	Options  map[string]bool   `json:"options"`
	Tool     string            `json:"tool,omitempty"`
	Args     map[string]any    `json:"args,omitempty"`
	Approved bool              `json:"approved"`
}

type scriptReply struct {
	OK      bool      `json:"ok"`
	Message string    `json:"message"`
	Text    string    `json:"text"`
	Tools   []appTool `json:"tools"`
	Ask     string    `json:"ask"` // the owner must say yes to this first
	Detail  string    `json:"detail"`
	Money   bool      `json:"money"`
	Scope   string    `json:"scope"`   // what kind of change it is
	Cost    *float64  `json:"cost"`    // the most a trade can cost, in dollars
	Down    bool      `json:"down"`    // the app answered that it did nothing
	Refused bool      `json:"refused"` // the app turned the saved key down
	File    *mailFile `json:"file"`
}

func runAppScript(ctx context.Context, file, command, app string, req scriptRequest) (scriptReply, error) {
	script := filepath.Join(scriptDir, file)
	if _, err := os.Stat(script); err != nil {
		return scriptReply{}, plainError("This app needs the Docker version of Azaris.")
	}
	raw, err := json.Marshal(req)
	if err != nil {
		return scriptReply{}, err
	}
	cmd := exec.CommandContext(ctx, "python3", "-I", script, command, app)
	setProcessGroup(cmd)
	if os.Geteuid() == 0 {
		setUser(cmd, scriptUser)
	}
	cmd.Cancel = func() error { signalGroup(cmd, true); return nil }
	cmd.WaitDelay = 5 * time.Second
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=/usr/local/bin:/usr/bin:/bin", "LANG=C.UTF-8"}
	for _, k := range []string{"SSL_CERT_FILE", "SSL_CERT_DIR"} {
		if v, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	limit := mcpAnswerLimit
	if req.Tool == mailSaveTool {
		limit = mailScriptLimit
	}
	out := &limitedBuffer{limit: limit}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(raw), out, io.Discard
	err = cmd.Run()
	switch {
	case errors.Is(ctx.Err(), context.Canceled):
		return scriptReply{}, ctx.Err()
	case ctx.Err() != nil:
		return scriptReply{}, plainError("The app took too long to answer. Try again.")
	}
	var reply scriptReply
	if err != nil || json.Unmarshal([]byte(out.String()), &reply) != nil {
		log.Printf("apps: %s %s failed (%T)", app, command, err)
		return scriptReply{}, plainError("The app didn't answer the way it should. Try again shortly.")
	}
	return reply, nil
}

func (a *appSpec) scriptFile() string {
	if a.ID == appEmail || a.ID == appCalendar {
		return mailScript
	}
	return providerScript
}
