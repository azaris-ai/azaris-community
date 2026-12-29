package main

// Reaching an account: checking it, listing its tools and calling one.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"
)

// appQuestion is what the owner must allow before a call goes out.
type appQuestion struct {
	text   string
	detail string // what it is about; the arguments if empty
	money  bool
	scope  string // what kind of thing an "always" covers
	kept   bool   // and only for this very question
	cost   *float64
	who    string // whose words led to it, when not only the owner's
	each   bool   // no earlier yes counts, and this one counts once
}

// reach says where the account's MCP server is and how to sign in to it.
func (h *appsHub) reach(a *appAccount) (reach, error) {
	spec := appSpecs[a.App]
	address, headers := spec.server(a.Values, a.Allow)
	switch {
	case a.App == appCustom:
		address, headers = a.Values["url"], map[string]string{}
		if a.Values["token"] != "" {
			headers["Authorization"] = "Bearer " + a.Values["token"]
		}
	case a.App == appComposio && a.Values["endpoint"] != "" && a.Values["endpoint"] != personalComposioEndpoint:
		// The owner's own Composio server, set up in an earlier release.
		name, value, err := buildComposioHeader(a.Values["header"], a.Values["api_key"])
		if err != nil {
			return reach{}, err
		}
		address, headers = a.Values["endpoint"], map[string]string{name: value}
	case a.App == appComposio:
		address, headers = h.rewrite(personalComposioEndpoint), map[string]string{}
		if a.Grant == nil {
			headers["x-consumer-api-key"] = a.Values["api_key"]
		}
	case address == spec.MCP || address == spec.MCPAllowed || spec.MCP[0] != '{':
		address = h.rewrite(address)
	}
	if a.Grant != nil {
		if headers == nil {
			headers = map[string]string{}
		}
		headers["Authorization"] = "Bearer " + a.Grant.Access
	}
	if _, err := parseStrictHTTPSURL(address, h.insecure()); err != nil {
		return reach{}, plainError(err.Error())
	}
	return reach{address, headers}, nil
}

func (h *appsHub) link(id string) *mcpLink {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.links[id] == nil {
		h.links[id] = &mcpLink{}
	}
	return h.links[id]
}

func (h *appsHub) scriptFor(ctx context.Context, a *appAccount, command string, req scriptRequest) (scriptReply, error) {
	spec := appSpecs[a.App]
	req.Creds, req.Options = maps.Clone(a.Values), map[string]bool{"allow": a.Allow}
	if req.Creds == nil {
		req.Creds = map[string]string{}
	}
	if a.Grant != nil {
		delete(req.Creds, "client_secret")
		req.Creds["access_token"] = a.Grant.Access
	}
	return h.script(ctx, spec.scriptFile(), command, spec.ID, req)
}

// look signs in to an account and lists its tools. Nothing is saved.
func (h *appsHub) look(ctx context.Context, a *appAccount) ([]appTool, error) {
	ctx, cancel := context.WithTimeout(ctx, appCheckTime)
	defer cancel()
	spec := appSpecs[a.App]
	if spec == nil {
		return nil, plainError("This version of Azaris doesn't know this app.")
	}
	if spec.Script {
		reply, err := h.scriptFor(ctx, a, "check", scriptRequest{})
		if err != nil {
			return nil, err
		}
		if reply.Refused {
			return nil, refusal{plainError(reply.Message)}
		}
		if !reply.OK {
			return nil, plainError(reply.Message)
		}
		return reply.Tools, nil
	}
	if c := spec.Check; c != nil && a.Grant == nil {
		address, _ := fill(c.URL, a.Values, true)
		if spec.MCP[0] != '{' {
			address = h.rewrite(address)
		}
		status, _, body, err := h.do(ctx, http.MethodGet, address, fillHeaders(c.Headers, a.Values), nil)
		allowed := false
		for _, code := range c.Allow {
			allowed = allowed || code == status
		}
		switch {
		case err != nil:
			return nil, err
		case allowed || status >= 200 && status < 300:
		case status == 401 || status == 403:
			why := plainError(spec.Name + " refused this key. Check that you copied all of it and that it has the permissions above.")
			if status == 401 {
				return nil, refusal{why}
			}
			return nil, why
		case status == 429:
			return nil, plainError(spec.Name + " is getting too many requests. Try again in a minute.")
		default:
			return nil, plainError(fmt.Sprintf("%s answered with an error (HTTP %d). Try again shortly.", spec.Name, status))
		}
		// Whose token it is tells two accounts apart.
		var who struct{ Login string }
		if a.App == appGitHub && json.Unmarshal(body, &who) == nil && githubLogin.MatchString(who.Login) {
			a.Values["login"] = "@" + who.Login
		}
	}
	at, err := h.reach(a)
	if err != nil {
		return nil, err
	}
	list, err := new(mcpLink).list(ctx, h.client(appCheckTime), at)
	if err == errRefused {
		return nil, refusal{plainError(a.name() + " refused this key or sign-in. Check it and try again.")}
	}
	return list, err
}

// connect checks an account with its app and saves it.
func (h *appsHub) connect(ctx context.Context, a *appAccount) (*appAccount, error) {
	spec := appSpecs[a.App]
	if a.ID == "" {
		if n := len(h.snapshot().of(a.App)); n >= spec.Max {
			return nil, tooMany(spec)
		}
	}
	tools, err := h.look(ctx, a)
	if err != nil {
		return nil, err
	}
	var saved *appAccount
	err = h.change(func(s *appsState) error {
		if saved = s.find(a.ID); saved == nil {
			if a.ID != "" {
				return plainError("This app isn't connected anymore.")
			}
			if len(s.of(a.App)) >= spec.Max {
				return tooMany(spec)
			}
			if login := a.Values["login"]; a.App == appGitHub && a.Label == "" && slices.ContainsFunc(s.of(a.App), func(o *appAccount) bool { return o.Values["login"] == login }) {
				return plainError(strings.TrimSpace(login+" is already connected.") + " Edit it to change its token, or give this one a name.")
			}
			saved = &appAccount{ID: s.freeID(a.App), App: a.App, Access: a.Access}
			s.Accounts = append(s.Accounts, saved)
		}
		saved.Values, saved.Grant, saved.Allow = a.Values, a.Grant, a.Allow || saved.Allow
		if a.Label != "" {
			saved.Label = a.Label
		}
		saved.Checked, saved.Problem, saved.Reconnect = h.now().UnixMilli(), "", false
		if a.App == appComposio {
			saved.learnToolkits(directToolkits(tools))
		}
		s.dropRelink(a.App)
		return nil
	})
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	delete(h.links, saved.ID) // the open session belongs to the old key
	h.mu.Unlock()
	h.setTools(saved.ID, tools)
	h.changed()
	if saved.App == appComposio {
		h.later(func() { h.syncApps(saved.ID, false) })
	}
	h.publish(map[string]any{"type": "apps", "app": saved.App, "account": saved.ID})
	return saved, nil
}

func tooMany(spec *appSpec) error {
	if spec.Max == 1 {
		return plainError(spec.Name + " is already connected. Disconnect it to connect another one.")
	}
	return plainError("That's the most " + spec.Noun + "s you can connect. Disconnect one to add another.")
}

// recheck is the "Check connection" button, and what follows a change to
// what an account may do.
func (h *appsHub) recheck(ctx context.Context, id string) error {
	a := h.account(id)
	if a == nil {
		return plainError("This app isn't connected anymore.")
	}
	a, err := h.fresh(ctx, a, false)
	var tools []appTool
	if err == nil {
		tools, err = h.look(ctx, a)
		if refused(err) && a.Grant != nil {
			if a, err = h.fresh(ctx, a, true); err == nil {
				tools, err = h.look(ctx, a)
			}
		}
		if refused(err) {
			h.lost(id)
		}
	}
	if h.change(func(s *appsState) error {
		saved := s.find(id)
		if saved == nil {
			return plainError("This app isn't connected anymore.")
		}
		if saved.Checked = h.now().UnixMilli(); err != nil {
			if !saved.Reconnect {
				saved.Problem = plainText(err)
			}
			return nil
		}
		saved.Problem, saved.Reconnect = "", false
		if login := a.Values["login"]; login != "" && saved.App == appGitHub {
			saved.Values["login"] = login
		}
		if saved.App == appComposio {
			saved.learnToolkits(directToolkits(tools))
		}
		return nil
	}) == nil && err == nil {
		h.setTools(id, tools)
		h.changed()
		if a.App == appComposio {
			h.later(func() { h.syncApps(id, true) })
		}
	}
	h.publish(map[string]any{"type": "apps"})
	return err
}

// call sends one tool call. When the app's script wants the owner's yes
// first, it returns the question and nothing has happened.
func (h *appsHub) call(ctx context.Context, a *appAccount, tool string, args map[string]any, approved bool) (mcpResult, *appQuestion, error) {
	ctx, cancel := context.WithTimeout(ctx, appCallTime)
	defer cancel()
	a, err := h.fresh(ctx, a, false)
	if err != nil {
		return mcpResult{}, nil, err
	}
	for try := 0; ; try++ {
		result, question, err := h.callOnce(ctx, a, tool, args, approved)
		if err == nil {
			h.works(a.ID)
		}
		if err != errRefused {
			return result, question, err
		}
		if a.Grant == nil || try > 0 {
			return mcpResult{}, nil, h.lost(a.ID)
		}
		if a, err = h.fresh(ctx, a, true); err != nil {
			return mcpResult{}, nil, err
		}
	}
}

func (h *appsHub) callOnce(ctx context.Context, a *appAccount, tool string, args map[string]any, approved bool) (result mcpResult, _ *appQuestion, _ error) {
	if appSpecs[a.App].Script {
		reply, err := h.scriptFor(ctx, a, "call", scriptRequest{Tool: tool, Args: args, Approved: approved})
		switch {
		case err != nil:
			return result, nil, err
		case reply.Ask != "":
			return result, &appQuestion{text: reply.Ask, detail: reply.Detail, money: reply.Money, scope: reply.Scope, kept: true, cost: reply.Cost}, nil
		case reply.Refused:
			return result, nil, errRefused
		case reply.Down:
			return result, nil, turnedDown{plainError(reply.Message)}
		case !reply.OK:
			return result, nil, plainError(reply.Message)
		}
		result = textResult(reply.Text)
		result.file = reply.File
		return result, nil, nil
	}
	at, err := h.reach(a)
	if err != nil {
		return result, nil, err
	}
	err = h.link(a.ID).ask(ctx, h.client(appCallTime), at, "tools/call", map[string]any{"name": tool, "arguments": args}, &result)
	return result, nil, err
}

// works clears a problem once the app answers again.
func (h *appsHub) works(id string) {
	if a := h.account(id); a == nil || a.Problem == "" && !a.Reconnect {
		return
	}
	if h.change(func(s *appsState) error {
		if a := s.find(id); a != nil {
			a.Problem, a.Reconnect = "", false
		}
		return nil
	}) == nil {
		h.publish(map[string]any{"type": "apps"})
	}
}

// catchUp finds the tools of accounts that came from an earlier release, and
// the ones this release adds.
func (h *appsHub) catchUp(ctx context.Context) {
	h.catching.Lock()
	defer h.catching.Unlock()
	for _, a := range h.snapshot().Accounts {
		h.mu.Lock()
		have := h.tools[a.ID]
		h.mu.Unlock()
		switch {
		case ctx.Err() != nil:
			return
		case appSpecs[a.App] == nil: // from a newer release; it stays as it is
		case appSpecs[a.App].Script:
			reply, err := h.scriptFor(ctx, a, "tools", scriptRequest{})
			if err == nil && reply.OK && len(reply.Tools) > 0 && !sameTools(have, reply.Tools) && h.account(a.ID) != nil {
				h.setTools(a.ID, reply.Tools)
				h.changed()
			}
		case have == nil && !a.Reconnect:
			h.recheck(ctx, a.ID)
		case a.App == appComposio:
			h.syncApps(a.ID, false)
		}
	}
}

// keepFresh renews sign-ins before they run out, so an app that is seldom
// used doesn't drop out, and looks for new tools once a day. An app that
// had a problem is tried again every hour.
func (h *appsHub) keepFresh(ctx context.Context) {
	for pause(ctx, time.Hour) {
		for _, a := range h.snapshot().Accounts {
			if ctx.Err() != nil {
				return
			}
			if appSpecs[a.App] != nil && !a.Reconnect && (a.Problem != "" || h.now().UnixMilli()-a.Checked > 24*time.Hour.Milliseconds()) {
				h.recheck(ctx, a.ID)
			}
		}
	}
}

func sameTools(a, b []appTool) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return bytes.Equal(x, y)
}
