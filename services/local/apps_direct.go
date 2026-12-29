package main

// The apps in the owner's Composio account, by their own tools. Composio's
// server offers tools that search for and run other tools, never the apps'
// own. Their names ship with Azaris, Composio describes them, and they are
// offered here one by one, so an agent uses TRELLO_ADD_CARDS in one step.
// Each call goes out as Composio's "multi execute", in the form the agent
// would write itself: the owner's switches and questions apply to it as they
// do to any other.

import (
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	composioExecute  = "COMPOSIO_MULTI_EXECUTE_TOOL"
	composioBash     = "COMPOSIO_REMOTE_BASH_TOOL"
	composioDescribe = "COMPOSIO_GET_TOOL_SCHEMAS"

	describeAtOnce = 100
	statusAtOnce   = 400
	directLimit    = 4000 // tools of one account's apps; Composio's search reaches the rest
	syncTime       = 3 * time.Minute
)

// apps_composio_tools.txt has a line for each app Composio has, with tabs
// between: its name there, what people call it, and its tools without the first
// name in front. scripts/refresh_toolkits.py writes it.
//
//go:embed apps_composio_tools.txt
var composioToolList string

// composioTools are an app's tools, and composioNames what the app is called.
var composioTools, composioNames = func() (tools, names map[string]string) {
	tools, names = map[string]string{}, map[string]string{}
	for line := range strings.Lines(composioToolList) {
		if part := strings.Split(strings.TrimSpace(line), "\t"); len(part) == 3 {
			names[part[0]], tools[part[0]] = part[1], " "+part[2]+" "
		}
	}
	return
}()

// toolsOfKit are the tools an app has at Composio.
func toolsOfKit(kit string) []string {
	names := strings.Fields(composioTools[kit])
	for i := range names {
		names[i] = strings.ToUpper(kit) + "_" + names[i]
	}
	return names
}

// kitHas says a tool is one of an app's, by its name in lower case.
func kitHas(kit, slug string) bool {
	return len(slug) > len(kit)+1 && strings.Contains(composioTools[kit], " "+strings.ToUpper(slug[len(kit)+1:])+" ")
}

func kitTools(account, kit string) string { return account + "/" + kit }

func has(tools []appTool, name string) bool {
	return slices.ContainsFunc(tools, func(t appTool) bool { return t.Name == name })
}

// --- finding them ---

// syncApps finds out which apps are connected in a Composio account and gets
// their tools. fresh asks for the ones it has again.
func (h *appsHub) syncApps(id string, fresh bool) {
	ctx, cancel := context.WithTimeout(context.Background(), syncTime)
	defer cancel()
	h.syncing.Lock()
	defer h.syncing.Unlock()
	a := h.account(id)
	if a == nil || a.App != appComposio || a.Reconnect {
		return
	}
	// Servers that know no actions would start a connection instead.
	if h.composioActs(id) {
		for kits := range slices.Chunk(sortedNames(composioTools), statusAtOnce) {
			ask := make([]any, len(kits))
			for i, kit := range kits {
				ask[i] = map[string]string{"name": kit, "action": "list"}
			}
			result, _, err := h.call(ctx, a, composioManage, map[string]any{"toolkits": ask}, true)
			if err != nil || result.IsError {
				log.Printf("apps: Composio didn't say which apps are connected (%T)", err)
				break
			}
			seen, _ := readToolkits(result.text())
			h.noteToolkits(id, seen)
		}
	}
	h.describe(ctx, id, fresh)
}

// describe gets the tools of the connected apps. h.syncing is held.
func (h *appsHub) describe(ctx context.Context, id string, fresh bool) {
	a := h.account(id)
	if a == nil || !has(h.toolsOf(id), composioDescribe) || !has(h.toolsOf(id), composioExecute) {
		return
	}
	news := false
	for _, kit := range sortedNames(a.Toolkits) {
		have := h.toolsOf(kitTools(id, kit))
		if !a.Toolkits[kit].Connected || have != nil && !fresh {
			continue
		}
		list, err := h.describeKit(ctx, a, kit)
		if err != nil {
			log.Printf("apps: Composio didn't describe the tools of %s (%T)", kit, err)
			continue
		}
		if len(list) > 0 && !sameTools(have, list) && h.account(id) != nil {
			h.setTools(kitTools(id, kit), list)
			news = true
		}
	}
	if news {
		h.changed()
	}
}

func (h *appsHub) describeKit(ctx context.Context, a *appAccount, kit string) ([]appTool, error) {
	var list []appTool
	for slugs := range slices.Chunk(toolsOfKit(kit), describeAtOnce) {
		result, _, err := h.call(ctx, a, composioDescribe, map[string]any{"tool_slugs": slugs}, true)
		if err != nil {
			return nil, err
		}
		type described struct {
			Tools map[string]struct {
				About  string          `json:"description"`
				Schema json.RawMessage `json:"input_schema"`
			} `json:"tool_schemas"`
		}
		var got struct {
			described
			Data described `json:"data"`
		}
		if json.Unmarshal([]byte(result.text()), &got) != nil {
			return nil, plainError("This answer can't be read.")
		}
		if got.Tools == nil {
			got.Tools = got.Data.Tools
		}
		if got.Tools == nil {
			return nil, plainError("This answer has no tools in it.")
		}
		for _, slug := range slugs { // one that is gone at Composio isn't in the answer
			if t, ok := got.Tools[slug]; ok {
				list = append(list, appTool{Name: slug, Description: t.About, InputSchema: t.Schema})
			}
		}
	}
	return list, nil
}

// --- offering them ---

var asksGuests = regexp.MustCompile(`(?i)"(attendees|guests|invitees)"\s*:`)

// directOffer is one app's tool for an agent, unless it is switched off.
func (a *appAccount) directOffer(agent, slug string, schema json.RawMessage) (appOffer, bool) {
	if a.composioAllows(agent, slug, nil) != "" {
		return appOffer{}, false
	}
	rule := toolFree
	if composioAsks(a, composioExecute, composioCall(slug, "", nil)) != nil || deedOf(composioDeed(slug)) != deedReads && asksGuests.Match(schema) {
		rule = toolAsks
	}
	return appOffer{name: shorten(slug, appToolLength), account: a, tool: appTool{Name: composioExecute, InputSchema: schema}, rule: rule, slug: slug}, true
}

// directOffers are the tools of a Composio account's apps. h.mu is held.
func (h *appsHub) directOffers(a *appAccount, agent string) []appOffer {
	if !has(h.tools[a.ID], composioExecute) {
		return nil
	}
	out, instead := a.mailOffers(agent)
	for _, kit := range sortedNames(a.Toolkits) {
		tools := h.tools[kitTools(a.ID, kit)]
		if !a.Toolkits[kit].Connected || len(out)+len(tools) > directLimit {
			continue
		}
		for _, t := range tools {
			if instead[t.Name] {
				continue
			}
			if o, ok := a.directOffer(agent, t.Name, t.InputSchema); ok {
				o.tool.Description = toolkitName(kit) + ": " + t.Description
				out = append(out, o)
			}
		}
	}
	return out
}

// startWith says how an agent finds the tools of a connected app, or "".
func (h *appsHub) startWith(a *appAccount, agent, kit string, mail bool) string {
	h.mu.Lock()
	offers := h.directOffers(a, agent)
	h.mu.Unlock()
	prefix := strings.ToUpper(kit) + "_"
	own := slices.ContainsFunc(offers, func(o appOffer) bool { return strings.HasPrefix(o.name, prefix) })
	mail = mail && slices.ContainsFunc(offers, func(o appOffer) bool { return strings.HasPrefix(o.name, gmailPrefix) })
	start := "your tools whose names start with mcp__" + appsServer + "__"
	switch {
	case own && mail:
		return start + prefix + ", and for email mcp__" + appsServer + "__" + gmailPrefix
	case mail:
		return "for email, " + start + gmailPrefix
	case own:
		return start + prefix
	}
	return ""
}

// --- calling one ---

// withAccount adds the argument that picks one of several accounts.
func withAccount(schema json.RawMessage) (json.RawMessage, string) {
	return withArgument(schema, "account", "composio_account", "Only when several accounts of this app are connected: which one, by its name or ID in Composio.")
}

func composioCall(slug, account string, args map[string]any) map[string]any {
	if args == nil {
		args = map[string]any{}
	}
	one := map[string]any{"tool_slug": slug, "arguments": args}
	if account != "" {
		one["account"] = account
	}
	return map[string]any{"tools": []any{one}, "sync_response_to_workbench": false}
}

// directCall turns what the agent asked one of these tools into Composio's call.
func directCall(o appOffer, args map[string]any) (map[string]any, error) {
	_, key := withAccount(o.tool.InputSchema)
	account, _ := args[key].(string)
	delete(args, key)
	if err := mailArguments(o.slug, args); err != nil {
		return nil, err
	}
	return composioCall(o.slug, account, args), nil
}

// directQuestion shows the owner what goes to the app, without what is around
// it for Composio. For a draft that is what it says, not its ID.
func (h *appsHub) directQuestion(ctx context.Context, o appOffer, args map[string]any, q *appQuestion) error {
	one := args["tools"].([]any)[0].(map[string]any)
	sent := one["arguments"].(map[string]any)
	account, _ := one["account"].(string)
	shown := map[string]any{}
	if kit := toolkitOf(o.slug); (kit == kitGmail || kit == kitGoogle) && strings.HasSuffix(o.slug, "_SEND_DRAFT") {
		draft, err := h.draftShown(ctx, o, account, sent["draft_id"])
		if err != nil {
			return err
		}
		shown = draft
	} else {
		for key, value := range sent {
			shown[key] = value
		}
	}
	if account != "" {
		_, key := withAccount(o.tool.InputSchema)
		shown[key] = account
	}
	q.detail = argumentText(shown)
	return nil
}

// send makes a call the owner has allowed.
func (h *appsHub) send(ctx context.Context, o appOffer, args map[string]any) (mcpResult, error) {
	result, _, err := h.call(ctx, o.account, o.tool.Name, args, true)
	if err != nil || o.slug == "" {
		return result, err
	}
	text, err := h.directAnswer(ctx, o.account, o.slug, result)
	if err != nil {
		return mcpResult{}, err
	}
	return textResult(text), nil
}

// savedAnswer is where Composio keeps an answer it finds too long to send.
var savedAnswer = regexp.MustCompile(`^/mnt/files(/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$`)

// directAnswer takes the app's answer out of Composio's. What Composio found
// too long, which one newsletter can be, is fetched from where it was saved.
func (h *appsHub) directAnswer(ctx context.Context, a *appAccount, slug string, result mcpResult) (string, error) {
	type answer struct {
		Data struct {
			Results []struct {
				Response struct {
					Successful *bool `json:"successful"`
					Data       any   `json:"data"`
					Preview    any   `json:"data_preview"`
					Error      any   `json:"error"`
				} `json:"response"`
				Error any `json:"error"`
			} `json:"results"`
			File struct {
				Path string `json:"file_path"`
			} `json:"remote_file_info"`
		} `json:"data"`
		Error any `json:"error"`
	}
	kit := toolkitOf(slug)
	var got answer
	if json.Unmarshal([]byte(result.text()), &got) != nil || len(got.Data.Results) == 0 {
		if why := got.Error; why != nil {
			return "", plainError(toolkitName(kit) + " said: " + oneLine(fmt.Sprint(why), 600))
		}
		return "", plainError("Azaris couldn't read Composio's answer: " + oneLine(result.text(), 300))
	}
	one := got.Data.Results[0]
	why := one.Error
	if why == nil {
		why = one.Response.Error
	}
	if why != nil && why != "" || one.Response.Successful != nil && !*one.Response.Successful || result.IsError {
		said := oneLine(fmt.Sprint(why), 600)
		if strings.Contains(said, "No active connection") {
			h.learned(a.ID, map[string]bool{kit: false})
			return "", plainError(toolkitName(kit) + " isn't connected in Composio any more. Give your owner this link to connect it: " + toolkitLink(kit))
		}
		return "", plainError(toolkitName(kit) + " said: " + said)
	}
	data := one.Response.Data
	if data == nil && one.Response.Preview != nil {
		if whole, ok := h.wholeAnswer(ctx, a, got.Data.File.Path); ok {
			return whole, nil
		}
		data = map[string]any{"note": "This was too long to get in one piece, so texts and lists are cut short. Ask for less at a time.", "beginning": one.Response.Preview}
	}
	raw, err := json.Marshal(slim(data))
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// slim leaves out the raw form of an email, which repeats its text in base64,
// but for the headers that say something the rest doesn't.
func slim(v any) any {
	switch v := v.(type) {
	case map[string]any:
		_, email := v["messageId"]
		out := map[string]any{}
		for key, inner := range v {
			if key != "payload" || !email {
				out[key] = slim(inner)
			}
		}
		if !email {
			return out
		}
		payload, _ := v["payload"].(map[string]any)
		headers, _ := payload["headers"].([]any)
		for _, one := range headers {
			header, _ := one.(map[string]any)
			name, _ := header["name"].(string)
			if name = strings.ToLower(name); slices.Contains([]string{"cc", "bcc", "reply-to"}, name) && out[name] == nil {
				out[name] = header["value"]
			}
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, inner := range v {
			out[i] = slim(inner)
		}
		return out
	}
	return v
}

// readSaved does what slim does, where the answer is kept, and shortens the
// longest texts, then the longest lists, until the rest fits in one answer of
// Composio's shell. It says what it left out.
const readSaved = `import json,sys
def slim(v,n,m):
    if isinstance(v,str): return v if len(v)<=n else v[:n]+"... ("+str(len(v)-n)+" more characters)"
    if isinstance(v,list):
        out=[slim(x,n,m) for x in v[:m]]
        return out if len(v)<=m else out+["("+str(len(v)-m)+" more not shown)"]
    if not isinstance(v,dict): return v
    email="messageId" in v
    out={k:slim(x,n,m) for k,x in v.items() if k!="payload" or not email}
    for h in ((v.get("payload") or {}).get("headers") or []) if email else []:
        k=str(h.get("name","")).lower()
        if k in ("cc","bcc","reply-to"): out.setdefault(k,h.get("value"))
    return out
d=json.load(open(sys.argv[1]))["results"][0]["response"]["data"]
every=10**9
for n,m in [(24000,every),(12000,every),(6000,every),(3000,every),(1500,every),(700,every),(300,every),(300,100),(300,50),(300,20),(300,10),(200,5),(100,3),(50,1)]:
    s=json.dumps(slim(d,n,m),ensure_ascii=False)
    if len(s.encode("utf-8","replace"))<30000: break
sys.stdout.buffer.write(s.encode("utf-8","replace"))
`

// wholeAnswer reads an answer Composio saved. It is the one use of Composio's
// shell without the owner's switch for it: the code is the text above, and
// nothing the agent or an app says gets into it.
func (h *appsHub) wholeAnswer(ctx context.Context, a *appAccount, path string) (string, bool) {
	if !savedAnswer.MatchString(path) {
		return "", false
	}
	code := base64.StdEncoding.EncodeToString([]byte(readSaved))
	result, _, err := h.call(ctx, a, composioBash, map[string]any{"command": `python3 -c "import base64;exec(base64.b64decode('` + code + `'))" ` + path}, true)
	if err != nil || result.IsError {
		return "", false
	}
	var got struct {
		Data struct {
			Out string `json:"stdout"`
		} `json:"data"`
	}
	if json.Unmarshal([]byte(result.text()), &got) != nil {
		return "", false
	}
	out := strings.TrimSpace(got.Data.Out)
	return out, json.Valid([]byte(out))
}
