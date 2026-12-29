package main

// The owner's own Composio account: one key, many apps. Composio runs the
// tools, so the agent names them inside a call. This file reads those names,
// to keep the owner's switches in force, and learns which apps are connected.

import (
	"cmp"
	_ "embed"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

// apps_directory.json is every app on the page, with its name at Composio.
//
//go:embed apps_directory.json
var appDirectoryJSON []byte

type directoryApp struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"`
	Tile     bool   `json:"tile,omitempty"` // the app has a place of its own on the page
	Toolkit  string `json:"toolkit,omitempty"`
	About    string `json:"about,omitempty"`
	Words    string `json:"words,omitempty"`
}

var appDirectory = func() []directoryApp {
	var list []directoryApp
	if err := json.Unmarshal(appDirectoryJSON, &list); err != nil {
		panic("apps_directory.json: " + err.Error())
	}
	return list
}()

var toolkitNames = func() map[string]string {
	out := map[string]string{}
	for _, a := range appDirectory {
		if a.Toolkit != "" && out[a.Toolkit] == "" {
			out[a.Toolkit] = a.Name
		}
	}
	for kit, name := range composioNames { // apps without a tile
		if out[kit] == "" {
			out[kit] = name
		}
	}
	return out
}()

// composioManage connects apps in the owner's account, and removes them.
const composioManage = "COMPOSIO_MANAGE_CONNECTIONS"

func toolkitName(slug string) string { return cmp.Or(toolkitNames[slug], slug) }

// Composio's tools that reach other tools from code the agent writes. The
// switches can't be checked there, so they come with "Allow deleting and
// clearing" for the whole account. A recipe is such code, saved.
var composioCode = regexp.MustCompile(`(?i)^COMPOSIO_.*(WORKBENCH|BASH|RECIPE)`)

var (
	slugShape = regexp.MustCompile(`^[A-Z0-9]+(_[A-Z0-9]+)+$`)
	losesData = regexp.MustCompile(`(^|_)(DELETE|TRASH|CLEAR|REMOVE|PURGE|EMPTY|ERASE|DESTROY|REVOKE)|^GOOGLEADS_(.*MUTATE|CREATE_CALLOUT|INGEST)|^METAADS_(CREATE|RESUME|UPDATE)|^WHATSAPP_(REGISTER_PHONE|SET_TWO_STEP)`)
	// Everyday work, although the name sounds like more.
	keepsData = regexp.MustCompile(`_(DELETE_EVENT|GET_TRASH|LIST_TRASH|UNTRASH)|_(GET|LIST)_[A-Z_]*REMOVED|REMOVE_[A-Z_]*(TAG|FOLLOWER|LABEL)`)
)

func guardedSlug(slug string) bool {
	slug = strings.ToUpper(slug)
	return losesData.MatchString(slug) && !keepsData.MatchString(slug)
}

// toolkitOf is the app a Composio tool belongs to: the one that lists it, or
// the longest known name the tool starts with.
func toolkitOf(slug string) string {
	slug = strings.ToLower(slug)
	for end := len(slug); end > 0; end = strings.LastIndexByte(slug[:end], '_') {
		if kitHas(slug[:end], slug) {
			return slug[:end]
		}
	}
	for end := len(slug); end > 0; end = strings.LastIndexByte(slug[:end], '_') {
		if toolkitNames[slug[:end]] != "" {
			return slug[:end]
		}
	}
	first, _, _ := strings.Cut(slug, "_")
	return first
}

// composioSlugs finds the tools a call would run, wherever the call names
// them. What goes to a tool ("arguments") isn't a tool's name.
func composioSlugs(tool string, args any) []string {
	var out []string
	if !strings.HasPrefix(strings.ToUpper(tool), "COMPOSIO_") {
		out = append(out, tool)
	}
	var walk func(any)
	walk = func(v any) {
		switch v := v.(type) {
		case map[string]any:
			for key, inner := range v {
				if key != "arguments" && key != "thought" {
					walk(inner)
				}
			}
		case []any:
			for _, inner := range v {
				walk(inner)
			}
		case string:
			if name := strings.ToUpper(strings.TrimSpace(v)); slugShape.MatchString(name) && !strings.HasPrefix(name, "COMPOSIO_") {
				out = append(out, name)
			}
		}
	}
	walk(args)
	return out
}

// composioAllows says why an agent may not make a call, or "".
func (a *appAccount) composioAllows(agent, tool string, args map[string]any) string {
	if composioCode.MatchString(tool) && !a.composioCodeOK(agent) {
		return `This needs "Allow deleting and clearing" on the Composio card: ` + appLinkTo(appComposio)
	}
	if why := composioMisnames(tool, args); why != "" {
		return why
	}
	for _, slug := range composioSlugs(tool, args) {
		kit := toolkitOf(slug)
		t := a.Toolkits[kit]
		if t != nil && !t.Access.allows(agent) {
			return toolkitName(kit) + " is switched off for you. Your owner can switch it on: " + toolkitLink(kit)
		}
		if guardedSlug(slug) && !a.Allow && (t == nil || !t.Allow) {
			label, _ := guardSwitch(kit)
			return slug + ` is off until your owner turns on "` + label + `" for ` + toolkitName(kit) + ": " + toolkitLink(kit)
		}
	}
	return ""
}

// composioMisnames refuses a batch whose tools can't all be read, so none runs
// unseen beside one that is fine: a list that isn't plain, or one of Composio's
// own tools in it, which are called on their own. nil args is a question about
// the tool itself.
func composioMisnames(tool string, args map[string]any) string {
	if args == nil || !strings.EqualFold(tool, composioExecute) {
		return ""
	}
	list, ok := args["tools"].([]any)
	if !ok || len(list) == 0 {
		return `"tools" must be a list like [{"tool_slug": "GMAIL_FETCH_EMAILS", "arguments": {}}], not text.`
	}
	for _, one := range list {
		one, _ := one.(map[string]any)
		slug, _ := one["tool_slug"].(string)
		slug = strings.ToUpper(strings.TrimSpace(slug))
		if slug == "" { // a name that only looks odd is the owner's to allow (oddSlugs)
			return `Each of "tools" needs a "tool_slug" such as GMAIL_FETCH_EMAILS.`
		}
		if strings.HasPrefix(slug, "COMPOSIO_") {
			return slug + " can't run inside " + composioExecute + ". Call it on its own."
		}
		if in := one["arguments"]; in != nil {
			if _, ok := in.(map[string]any); !ok {
				return `"arguments" for ` + slug + " must be an object, not text."
			}
		}
	}
	return ""
}

func (a *appAccount) composioCodeOK(agent string) bool {
	for _, t := range a.Toolkits {
		if !t.Access.allows(agent) {
			return false
		}
	}
	return a.Allow
}

// guardSwitch is the name of an app's switch and what it turns on.
func guardSwitch(kit string) (label, what string) {
	switch kit {
	case "googleads":
		return "Allow campaign changes", "create, edit or remove campaigns, ad groups, ads, budgets, bids, assets and conversions, which can change ad spend"
	case "metaads":
		return "Allow campaign changes", "create, resume, edit or remove campaigns, ad sets and ads, which can start or change ad spend"
	case "whatsapp":
		return "Allow number setup", "register your number for the WhatsApp Cloud API or change its two-step PIN, which moves the number off the WhatsApp app on a phone, or delete message templates"
	}
	return "Allow deleting and clearing", "delete or clear data, such as trashing files, clearing a calendar, or emptying the trash"
}

func toolkitLink(kit string) string {
	tile := kitTile(kit)
	if !slices.ContainsFunc(appDirectory, func(d directoryApp) bool { return d.ID == tile }) {
		tile = appComposio
	}
	return appLinkTo(tile)
}

// learnToolkits updates what is connected and says whether anything changed.
func (a *appAccount) learnToolkits(seen map[string]bool) bool {
	changed := false
	for kit, on := range seen {
		kit = strings.ToLower(kit)
		t := a.Toolkits[kit]
		if t == nil {
			if !on || len(kit) > 80 {
				continue
			}
			if a.Toolkits == nil {
				a.Toolkits = map[string]*appToolkit{}
			}
			t = &appToolkit{}
			a.Toolkits[kit] = t
		}
		if t.Connected != on {
			t.Connected, changed = on, true
		}
	}
	return changed
}

// directToolkits reads the apps from the tools of a Composio server that
// lists them one by one.
func directToolkits(tools []appTool) map[string]bool {
	out := map[string]bool{}
	for _, t := range tools {
		if name := strings.ToUpper(t.Name); slugShape.MatchString(name) && !strings.HasPrefix(name, "COMPOSIO_") {
			out[toolkitOf(name)] = true
		}
	}
	return out
}

// readToolkits looks in one of Composio's answers for which apps are
// connected, and for the page where the owner signs in to one that isn't. An
// app can have several accounts there: one that works is enough.
func readToolkits(text string) (seen map[string]bool, links map[string]string) {
	seen, links = map[string]bool{}, map[string]string{}
	var answer any
	if json.Unmarshal([]byte(text), &answer) != nil {
		return
	}
	var walk func(any, string)
	walk = func(v any, key string) {
		switch v := v.(type) {
		case []any:
			if toolkitNames[strings.ToLower(key)] == "" {
				key = ""
			}
			for _, inner := range v {
				walk(inner, key)
			}
		case map[string]any:
			kit := toolkitIn(v, key)
			link := ""
			for _, name := range []string{"redirect_url", "redirectUrl", "connect_url"} {
				if s, ok := v[name].(string); ok && strings.HasPrefix(s, "https://") && kit != "" {
					link, links[kit] = s, s
				}
			}
			if on, ok := v["has_active_connection"].(bool); ok && kit != "" {
				seen[kit] = seen[kit] || on && link == ""
			} else if on, ok := connectedIn(v); (ok || link != "") && toolkitNames[kit] != "" {
				seen[kit] = seen[kit] || on
			}
			for name, inner := range v {
				walk(inner, name)
			}
		}
	}
	walk(answer, "")
	return
}

// toolkitIn is the app a part of an answer is about, or the name it is under.
func toolkitIn(v map[string]any, key string) string {
	for _, name := range []string{"toolkit_slug", "toolkit"} {
		switch t := v[name].(type) {
		case string:
			if t != "" {
				return strings.ToLower(t)
			}
		case map[string]any:
			if slug, ok := t["slug"].(string); ok && slug != "" {
				return strings.ToLower(slug)
			}
		}
	}
	if name, ok := v["name"].(string); ok && toolkitNames[strings.ToLower(name)] != "" {
		return strings.ToLower(name)
	}
	return strings.ToLower(key)
}

// connectedIn reads an app's status and those of its accounts. known is false
// when there is neither.
func connectedIn(v map[string]any) (on, known bool) {
	status := func(v map[string]any) {
		if s, ok := v["status"].(string); ok {
			known = true
			on = on || slices.Contains([]string{"active", "connected", "already_connected"}, strings.ToLower(s))
		}
	}
	status(v)
	for name, inner := range v {
		list, ok := inner.([]any)
		if name = strings.ToLower(name); !ok || !strings.Contains(name, "account") && !strings.Contains(name, "connection") {
			continue
		}
		known = true
		for _, one := range list {
			if one, ok := one.(map[string]any); ok {
				status(one)
			}
		}
	}
	return
}

// outline is an answer's field names and statuses, without what is in it.
func outline(text string) string {
	var answer any
	if json.Unmarshal([]byte(text), &answer) != nil {
		return "not JSON"
	}
	found := map[string]bool{}
	var walk func(any, string)
	walk = func(v any, path string) {
		switch v := v.(type) {
		case []any:
			found[path+"[]"] = true
			for _, inner := range v {
				walk(inner, path+"[]")
			}
		case map[string]any:
			for name, inner := range v {
				walk(inner, path+"."+name)
			}
		default:
			if s, ok := v.(string); ok && strings.HasSuffix(path, ".status") && len(s) < 30 {
				path += "=" + s
			}
			found[path] = true
		}
	}
	walk(answer, "")
	all := strings.Join(sortedNames(found), " ")
	return all[:min(len(all), 1500)]
}
