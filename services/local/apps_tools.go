package main

// The tools of the owner's apps, as an agent gets them: a second set beside
// Azaris' own (tools.go), over a socket of its own. This server makes every
// call, so a key never leaves it and an approval can't be skipped: the agent
// can only ask.

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	appsServer    = "apps" // what Hermes calls it: mcp__apps__github__create_issue
	appToolLength = 53     // 64 for the whole name
	checkTool     = "check_integration"

	// guestWait is how long somebody else's conversation is held up for the
	// owner's yes.
	guestWait = 10 * time.Minute
)

// appTools are the tools for the owner's own messages. For anyone else's
// (guests) nothing runs before the owner has seen that very call.
type appTools struct {
	s      *server
	guests bool
}

func (t appTools) name() string                  { return appsServer }
func (t appTools) watch(fn func()) (stop func()) { return t.s.agents.apps.onChange(fn) }
func (t appTools) list() []any {
	if !t.guests {
		return t.s.agents.apps.toolList(t.s, t.s.agents.apps.offers(t.s.id))
	}
	return t.s.agents.apps.toolList(t.s, t.s.agents.apps.guestOffers(t.s.id))[1:] // checkTool names the owner's accounts
}
func (t appTools) use(ctx context.Context, name string, args json.RawMessage) (any, bool) {
	return t.s.agents.apps.use(ctx, t.s, name, args, t.guests)
}

type appOffer struct {
	name    string
	account *appAccount
	tool    appTool
	rule    toolRule
	slug    string // the tool Composio runs, for one offered by its own name (apps_direct.go)
}

// offers are the tools one agent may use now.
func (h *appsHub) offers(agent string) []appOffer {
	h.mu.Lock()
	defer h.mu.Unlock()
	state := h.state.clone()
	var out []appOffer
	taken, prefixes := map[string]bool{checkTool: true}, map[string]bool{}
	for _, a := range state.Accounts {
		spec := appSpecs[a.App]
		if spec == nil || !a.Access.allows(agent) {
			continue
		}
		prefix := a.toolPrefix()
		if prefixes[prefix] {
			prefix = a.ID
		}
		prefixes[prefix] = true
		for _, tool := range h.tools[a.ID] {
			rule := toolFree
			switch {
			case a.App == appComposio:
				if a.composioAllows(agent, tool.Name, nil) != "" {
					rule = toolHidden
				} else if !composioLooks(tool.Name) {
					rule = toolAsks
				}
			case spec.Script: // it asks by itself
				if tool.Annotations.ReadOnly == nil && deedOf(tool.Name) != deedReads || tool.Annotations.ReadOnly != nil && !*tool.Annotations.ReadOnly {
					rule = toolAsks
				}
			default:
				rule = spec.rule(tool.Name, tool.Annotations, a.Allow)
			}
			if rule == toolHidden {
				continue
			}
			name := appToolName(prefix, a.ID == a.App, tool.Name)
			if taken[name] {
				name = shorten(name+"_"+a.ID+tool.Name, 0)
			}
			taken[name] = true
			out = append(out, appOffer{name: name, account: a, tool: tool, rule: rule})
		}
		if a.App == appComposio {
			for _, o := range h.directOffers(a, agent) {
				if taken[o.name] {
					o.name = shorten(o.name+"_"+a.ID, 0)
				}
				taken[o.name] = true
				out = append(out, o)
			}
		}
	}
	return out
}

// guestOffers are the same tools for a message somebody else wrote.
func (h *appsHub) guestOffers(agent string) []appOffer {
	offers := h.offers(agent)
	for i := range offers {
		offers[i].rule = toolAsks
	}
	// Their turns don't reach the agent's computer.
	return slices.DeleteFunc(offers, func(o appOffer) bool { return o.account.App == appEmail && o.tool.Name == mailSaveTool })
}

var (
	notInNames = regexp.MustCompile(`[^A-Za-z0-9_-]+`)
	dashes     = regexp.MustCompile(`_{2,}`)
)

// toolPrefix is what an account's tools are called in front.
func (a *appAccount) toolPrefix() string {
	switch a.App {
	case appComposio:
		return "composio"
	case appCustom:
		name := strings.Trim(notInNames.ReplaceAllString(strings.ToLower(a.Label), "_"), "_-")
		if len(name) >= 2 && len(name) <= 24 && appSpecs[name] == nil {
			return name
		}
	}
	return a.ID
}

// appOfTool takes apart what offers put together: github_2__create_issue is
// create_issue in github.
func appOfTool(name string) (app, tool string) {
	if prefix, tool, ok := strings.Cut(name, "__"); ok {
		if prefix == "composio" {
			return appComposio, tool
		}
		return appOfAccount(prefix), tool
	}
	for id := range appSpecs {
		if len(id) > len(app) && strings.HasPrefix(strings.ToLower(name), id+"_") {
			app = id
		}
	}
	return app, name
}

// appOfAccount is the app an account ID belongs to.
func appOfAccount(id string) string {
	if at := strings.LastIndexByte(id, '_'); at > 0 && appSpecs[id] == nil && appSpecs[id[:at]] != nil && strings.Trim(id[at+1:], "0123456789") == "" {
		return id[:at]
	}
	return id
}

func appToolName(prefix string, first bool, tool string) string {
	tool = strings.Trim(dashes.ReplaceAllString(notInNames.ReplaceAllString(tool, "_"), "_"), "_")
	if first && strings.HasPrefix(strings.ToLower(tool), prefix+"_") {
		return shorten(tool, appToolLength)
	}
	return shorten(prefix+"__"+tool, appToolLength)
}

// shorten keeps a long name apart from others that begin the same way.
func shorten(name string, limit int) string {
	if limit > 0 && len(name) <= limit {
		return name
	}
	sum := sha256.Sum256([]byte(name))
	return name[:min(len(name), appToolLength-7)] + "_" + hex.EncodeToString(sum[:3])
}

type wireTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
}

func (h *appsHub) toolList(s *server, offers []appOffer) []any {
	list := []any{checkIntegrationTool}
	for _, o := range offers {
		schema, about := o.tool.InputSchema, o.account.name()+": "+o.tool.Description
		if o.slug != "" {
			schema, _ = withAccount(schema)
			if about = o.tool.Description; o.account.ID != o.account.App {
				about = o.account.name() + ", " + about
			}
		}
		if o.rule == toolAsks {
			schema, _ = withChatID(schema)
			if o.account.tradesAlone() {
				about = strings.TrimSuffix(about, " Your owner is asked before it runs.") + o.account.tradeRule()
			} else {
				about += " (Azaris asks your owner first when this needs their yes.)"
			}
		}
		if len(schema) == 0 || schema[0] != '{' {
			schema = json.RawMessage(`{"type":"object","properties":{}}`)
		}
		list = append(list, wireTool{o.name, about, schema})
	}
	return list
}

// withChatID adds the argument that says which chat to ask the owner in.
func withChatID(schema json.RawMessage) (json.RawMessage, string) {
	return withArgument(schema, "chat_id", "azaris_chat_id", "The ID of the chat you are answering in, from your instructions. Your owner is asked there first when this needs their yes.")
}

// withArgument adds a text argument under key, or under other if the tool has
// one called that.
func withArgument(schema json.RawMessage, key, other, about string) (json.RawMessage, string) {
	var m map[string]any
	if json.Unmarshal(schema, &m) != nil || m == nil {
		m = map[string]any{"type": "object"}
	}
	fields, _ := m["properties"].(map[string]any)
	if fields == nil {
		fields = map[string]any{}
	}
	if _, taken := fields[key]; taken {
		key = other
	}
	fields[key] = map[string]any{"type": "string", "description": about}
	m["properties"] = fields
	raw, _ := json.Marshal(m)
	return raw, key
}

// use runs one of the tools for an agent. guest says the call came over the
// connection that only answers to other people have.
func (h *appsHub) use(ctx context.Context, s *server, name string, raw json.RawMessage, guest bool) (any, bool) {
	args := map[string]any{}
	if len(raw) > 0 && json.Unmarshal(raw, &args) != nil {
		return notDone("These arguments don't fit the tool. Check their names and types."), true
	}
	if name == checkTool && !guest {
		query, _ := args["query"].(string)
		return jsonResult(h.lookUp(s, query)), true
	}
	offers := h.offers(s.id)
	if guest {
		offers = h.guestOffers(s.id)
	}
	i := slices.IndexFunc(offers, func(o appOffer) bool { return o.name == name })
	if i < 0 {
		return nil, false
	}
	o := offers[i]
	chat := ""
	if o.rule == toolAsks {
		_, key := withChatID(o.tool.InputSchema)
		chat, _ = args[key].(string)
		delete(args, key)
	}
	if o.slug != "" {
		var err error
		if args, err = directCall(o, args); err != nil {
			return notDone(plainText(err)), true
		}
	}
	run := h.run
	if guest {
		run = h.runForGuest
	}
	result, err := run(ctx, s, o, chat, args)
	switch {
	case ctx.Err() != nil:
		return notDone("This was stopped."), true
	case err != nil:
		return notDone(plainText(err)), true
	case result.IsError:
		// Hermes pauses all of these tools after three such answers in a row.
		result.IsError = false
		result.Content = append([]json.RawMessage{textResult("Not done. The app said:").Content[0]}, result.Content...)
	}
	if result.Content == nil {
		result.Content = []json.RawMessage{}
	}
	return result, true
}

func notDone(text string) mcpResult { return textResult("Not done: " + text) }

func jsonResult(v any) mcpResult {
	raw, _ := json.Marshal(v)
	return textResult(string(raw))
}

func (h *appsHub) run(ctx context.Context, s *server, o appOffer, chat string, args map[string]any) (mcpResult, error) {
	a, tool := o.account, o.tool.Name
	if a.App == appComposio {
		if why := a.composioAllows(s.id, tool, args); why != "" {
			return mcpResult{}, plainError(why)
		}
	}
	if a.App == appEmail {
		if err := h.mailAttachments(ctx, s, args); err != nil {
			return mcpResult{}, err
		}
	}
	question := o.asks(args)
	if appSpecs[a.App].Script {
		result, asked, err := h.call(ctx, a, tool, args, false)
		if err == nil && asked == nil && result.file != nil {
			return h.keepMailFile(ctx, s, *result.file)
		}
		if asked == nil {
			return result, err
		}
		question = asked
		if a.tradesAlone() && asked.cost != nil && s.chats.ownersOwn(chat) {
			spend := ""
			if *asked.cost != 0 {
				if spend, err = h.reserve(a.ID, *asked.cost); err != nil {
					return mcpResult{}, err
				}
			}
			result, _, err = h.call(ctx, a, tool, args, true)
			if spend != "" {
				h.settleSpend(a.ID, spend, result.text(), err)
			}
			return result, err
		}
	}
	if question != nil {
		if o.slug != "" {
			if err := h.directQuestion(ctx, o, args, question); err != nil {
				return mcpResult{}, err
			}
		}
		if err := h.approve(ctx, s, a, chat, question.key(tool), *question, args); err != nil {
			return mcpResult{}, err
		}
		// The owner may have turned a switch off while the question was open.
		if a.App == appComposio {
			if now := h.account(a.ID); now == nil || now.composioAllows(s.id, tool, args) != "" {
				return mcpResult{}, plainError("This was switched off meanwhile, so nothing was sent.")
			}
		}
	}
	result, err := h.send(ctx, o, args)
	if err == nil && a.App == appComposio && o.slug == "" {
		h.learn(a.ID, result.text())
	}
	return result, err
}

// runForGuest is run for a message the owner did not write, or that follows
// one. Whatever the agent was talked into, the owner sees the call first,
// reads included.
func (h *appsHub) runForGuest(ctx context.Context, s *server, o appOffer, chat string, args map[string]any) (mcpResult, error) {
	a, tool := o.account, o.tool.Name
	t, err := s.chats.turnFor(chat)
	if err != nil {
		return mcpResult{}, err
	}
	if atComputer(t.saved.Access) {
		return mcpResult{}, plainError("That is not the chat you are answering in.")
	}
	if a.App == appEmail && args["attachments"] != nil {
		return mcpResult{}, plainError("You can attach files only while you work for your owner alone. Send it without them, or leave it to your owner.")
	}
	allowed := func(a *appAccount) error {
		if a == nil || a.App != appComposio {
			return nil
		}
		if why := a.composioAllows(s.id, tool, args); why != "" {
			return plainError(why)
		}
		return nil
	}
	if err := allowed(a); err != nil {
		return mcpResult{}, err
	}
	q := appQuestion{text: readable(tool) + "?"}
	if asked := o.asks(args); asked != nil {
		q = *asked
	}
	if o.slug != "" {
		q.text = readable(composioDeed(o.slug)) + " in " + toolkitName(toolkitOf(o.slug)) + "?"
		if err := h.directQuestion(ctx, o, args, &q); err != nil {
			return mcpResult{}, err
		}
	}
	q.each, q.who = true, "Other people wrote in this chat too. "
	if outsider(t.saved.Access) {
		q.who = guestTitle(t.saved.From) + " asked for this. "
	}
	if err := h.approve(ctx, s, a, chat, q.key(tool), q, args); err != nil {
		return mcpResult{}, err
	}
	if err := allowed(h.account(a.ID)); err != nil {
		return mcpResult{}, err
	}
	return h.send(ctx, o, args)
}

// readable turns create_issue or createIssue into "Create issue".
func readable(tool string) string {
	words := nameWord.FindAllString(tool, -1)
	if len(words) == 0 {
		return "Use " + tool
	}
	text := strings.ToLower(strings.Join(words, " "))
	return strings.ToUpper(text[:1]) + text[1:]
}

// learn keeps what Composio says about which apps are connected.
func (h *appsHub) learn(id, text string) {
	seen, _ := readToolkits(text)
	h.learned(id, seen)
}

// learned keeps it and gets the tools of an app that is new.
func (h *appsHub) learned(id string, seen map[string]bool) {
	if !h.noteToolkits(id, seen) {
		return
	}
	for kit, on := range seen {
		if on && h.toolsOf(kitTools(id, strings.ToLower(kit))) == nil {
			h.later(func() {
				ctx, cancel := context.WithTimeout(context.Background(), syncTime)
				defer cancel()
				h.syncing.Lock()
				defer h.syncing.Unlock()
				h.describe(ctx, id, false)
			})
			return
		}
	}
}

// noteToolkits saves which apps are connected and says whether that is news.
func (h *appsHub) noteToolkits(id string, seen map[string]bool) bool {
	if a := h.account(id); a == nil || len(seen) == 0 || !a.learnToolkits(seen) {
		return false
	}
	if h.change(func(s *appsState) error {
		if a := s.find(id); a != nil {
			a.learnToolkits(seen)
			for kit, on := range seen {
				if on {
					s.dropRelink(kit)
				}
			}
		}
		return nil
	}) != nil {
		return false
	}
	h.changed() // its tools come and go with it
	h.publish(map[string]any{"type": "apps"})
	return true
}

// --- the owner's yes ---

// approve asks the owner in the chat the agent is answering in, and waits.
// The question and the request are written here, from what will really be
// sent, never by the agent. What the owner allowed for good counts for their
// own messages, never for somebody else's.
func (h *appsHub) approve(ctx context.Context, s *server, a *appAccount, chat, key string, q appQuestion, args map[string]any) error {
	owners := s.chats.ownersOwn(chat)
	if owners && !q.each && !q.money && slices.Contains(a.Always, appYes{s.id, key}) {
		return nil
	}
	t, err := s.chats.turnFor(chat)
	if err != nil {
		return err
	}
	remember := strings.Join([]string{s.id, t.chat, a.ID, key}, "|")
	h.mu.Lock()
	yes := h.yes[remember]
	h.mu.Unlock()
	if yes && owners && !q.each && !q.money {
		return nil
	}
	if owners && t.saved.Background && t.c.asker(t.saved.ID) == nil {
		return plainError("This needs your owner's yes, and nobody can give it in this conversation. Say what you would do, and ask them to have you do it in the Azaris web app.")
	}
	answers := make(chan string, 1)
	prompted := "app:" + newUUID()
	choices := []string{"once", "session", "always", "deny"}
	wait := promptTimeout * time.Second
	if !owners {
		wait = guestWait
	}
	if q.money || q.each || !owners {
		choices = []string{"once", "deny"}
	}
	said := q.text
	if !strings.Contains(said, a.name()) {
		said = a.name() + ": " + said
	}
	said = q.who + said
	t.request(prompt{key: prompted, approval: true, label: said, plain: said, open: true, detail: clipped(cmp.Or(q.detail, argumentText(args)), approvalDetail), choices: choices, later: !owners,
		respond: func(_ context.Context, answer string) bool {
			if answer == "always" && h.always(a.ID, appYes{s.id, key}) != nil {
				return false
			}
			answers <- answer
			return true
		}})
	timeout := time.NewTimer(wait)
	defer timeout.Stop()
	select {
	case answer := <-answers:
		// The owner may have changed their mind on the app's card meanwhile.
		if now := h.account(a.ID); answer != "deny" && (now == nil || !now.Access.allows(s.id)) {
			return plainError("This app was disconnected or switched off for you, so nothing was sent.")
		}
		switch answer {
		case "session":
			h.mu.Lock()
			h.yes[remember] = true
			h.mu.Unlock()
			return nil
		case "once", "always":
			return nil
		}
		return plainError("Your owner said no. Don't try it another way. Ask what they would like instead.")
	case <-timeout.C:
		err = plainError("Your owner hasn't answered, so nothing was sent. Finish what you can without it.")
	case <-ctx.Done():
		err = ctx.Err()
	case <-t.ctx.Done():
		err = t.ctx.Err()
	}
	t.withdraw(prompted)
	return err
}

func (h *appsHub) always(id string, yes appYes) error {
	err := h.change(func(s *appsState) error {
		a := s.find(id)
		if a == nil {
			return errors.New("gone")
		}
		if !slices.Contains(a.Always, yes) {
			a.Always = append(a.Always, yes)
		}
		return nil
	})
	if err == nil {
		h.publish(map[string]any{"type": "apps"})
	}
	return err
}

// --- what is connected ---

var checkIntegrationTool = wireTool{checkTool,
	"Check whether one of your owner's apps is connected, before you say it isn't or tell them to set something up. Give an app's name, or nothing for what you can use now. Each match has the link that opens its card in Azaris: hand that link over instead of describing the steps.",
	json.RawMessage(`{"type":"object","properties":{"query":{"type":"string","description":"The app, such as Notion or Google Calendar. Leave it out to list what is connected."}}}`)}

type appMatch struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Use      string   `json:"use,omitempty"`
	Status   string   `json:"status"`
	Accounts []string `json:"accounts,omitempty"`
	Tools    string   `json:"tools,omitempty"`
	Problem  string   `json:"problem,omitempty"`
	Link     string   `json:"link"`
	Next     string   `json:"next,omitempty"`
}

const (
	appIsConnected = "connected"
	appNeedsAgain  = "needs reconnecting"
	appIsAvailable = "available"
	appIsOff       = "switched off for you"
)

func (h *appsHub) lookUp(s *server, query string) map[string]any {
	state := h.snapshot()
	seen, out := map[string]bool{}, []appMatch{}
	add := func(id string) {
		if m, ok := h.match(state, s.id, id); ok && !seen[m.ID] {
			seen[m.ID] = true
			out = append(out, m)
		}
	}
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" {
		for _, a := range state.Accounts {
			add(a.App)
			for _, kit := range sortedNames(a.Toolkits) {
				if a.Toolkits[kit].Connected {
					add(kit)
				}
			}
		}
		return map[string]any{"connected": out, "next": "Ask about an app by name to find out how to connect it."}
	}
	type hit struct {
		id    string
		score int
	}
	var hits []hit
	score := func(id, name, words string) {
		name = strings.ToLower(name)
		n := 0
		switch {
		case name == query || id == query:
			n = 5
		case strings.HasPrefix(name, query) || strings.Contains(query, name) && len(name) > 3:
			n = 4
		case strings.Contains(name, query):
			n = 3
		case hasWords(words, query):
			n = 2
		}
		if n > 0 {
			hits = append(hits, hit{id, n})
		}
	}
	for _, a := range state.of(appCustom) {
		score(a.ID, a.Label, "")
	}
	for _, a := range state.of(appComposio) {
		for _, kit := range sortedNames(a.Toolkits) {
			if a.Toolkits[kit].Connected && composioTools[kit] != "" && kitTile(kit) == kit {
				score(kit, toolkitName(kit), "")
			}
		}
	}
	for _, d := range appDirectory {
		words := d.Words
		if words == "" && !d.Tile {
			words = d.ID
		}
		score(d.ID, d.Name, words)
	}
	slices.SortStableFunc(hits, func(a, b hit) int { return cmp.Compare(b.score, a.score) })
	for _, hit := range hits {
		if len(out) == 5 || len(out) > 0 && hit.score < hits[0].score && hits[0].score > 4 {
			break
		}
		add(hit.id)
	}
	if len(out) == 0 {
		return map[string]any{"matches": out, "next": "Azaris has no card for this. It may still work through a server your owner adds under Custom MCP server: " + appLinkTo(appCustom)}
	}
	return map[string]any{"matches": out}
}

func toolkitOrAppLink(d directoryApp, id string) string {
	if d.ID != "" && d.ID == d.Toolkit {
		return toolkitLink(d.Toolkit)
	}
	return appLinkTo(cmp.Or(d.ID, id))
}

func (h *appsHub) toolsOf(id string) []appTool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.tools[id]
}

func hasWords(words, query string) bool {
	have := strings.Fields(strings.ToLower(words))
	for word := range strings.FieldsSeq(query) {
		if !slices.Contains(have, word) {
			return false
		}
	}
	return len(have) > 0
}

func (h *appsHub) match(state appsState, agent, id string) (appMatch, bool) {
	var d directoryApp
	for _, entry := range appDirectory {
		if entry.ID == id || d.ID == "" && entry.Toolkit == id {
			d = entry
		}
	}
	if d.Toolkit == "" && composioTools[id] != "" && slices.ContainsFunc(state.of(appComposio), func(c *appAccount) bool { return c.Toolkits[id] != nil && c.Toolkits[id].Connected }) {
		// Composio has it although its tile, if any, connects another way.
		d.Toolkit = id
		if d.ID == "" {
			d.ID, d.Name = id, toolkitName(id)
		}
	}
	m := appMatch{ID: id, Name: cmp.Or(d.Name, id), Use: d.About, Status: appIsAvailable, Link: toolkitOrAppLink(d, id)}
	accounts := state.of(id)
	if a := state.find(id); a != nil && a.App == appCustom {
		accounts, m.Name = []*appAccount{a}, a.name()
	}
	if spec := appSpecs[id]; spec != nil {
		m.Name, m.Use = spec.Name, spec.About
	} else if d.ID == "" && len(accounts) == 0 {
		return m, false
	}
	off, well := 0, false
	if appSpecs[id] == nil && d.ID == "" && (len(accounts) == 0 || accounts[0].App != appCustom) {
		return m, false // from a newer release
	}
	for _, a := range accounts {
		switch {
		case !a.Access.allows(agent):
			off++
		case a.Reconnect:
			if m.Status != appIsConnected {
				m.Status, m.Problem = appNeedsAgain, a.Problem
			}
		default:
			if well = well || a.Problem == ""; well {
				m.Problem = ""
			} else {
				m.Problem = a.Problem
			}
			m.Status = appIsConnected
			m.Accounts = append(m.Accounts, a.name())
			m.Tools = "your tools whose names start with mcp__" + appsServer + "__" + a.toolPrefix()
		}
	}
	if m.Status == appIsAvailable && off > 0 {
		m.Status = appIsOff
	}
	if m.Status != appIsConnected && d.Toolkit != "" {
		for _, c := range state.of(appComposio) {
			kit, called := d.Toolkit, m.Name
			t := c.Toolkits[kit]
			if (t == nil || !t.Connected) && inGoogle[kit] {
				kit, called = kitGoogle, toolkitName(kitGoogle)
				t = c.Toolkits[kit]
			}
			switch {
			case t == nil || !t.Connected || m.Status == appIsConnected:
			case c.Reconnect:
				m.Status, m.Problem, m.Link = appNeedsAgain, c.Problem, appLinkTo(appComposio)
			case !c.Access.allows(agent) || !t.Access.allows(agent):
				m.Status, m.Link = appIsOff, toolkitLink(kit)
			default:
				m.Status, m.Problem, m.Tools = appIsConnected, c.Problem, "COMPOSIO_SEARCH_TOOLS, naming "+called
				if c.ID != appComposio {
					m.Tools = "your tools whose names start with mcp__" + appsServer + "__" + c.ID + ", naming " + called
				}
				if d.Toolkit == kitGmail {
					kit = kitGmail // its tools have that name either way
				}
				if own := h.startWith(c, agent, kit, d.Toolkit == kitGoogle); own != "" {
					m.Tools = own + "; for anything those can't do, " + m.Tools
				}
			}
		}
	}
	switch m.Status {
	case appIsConnected:
		m.Next = "Use it. If a call says the app refused, check again."
		if m.Problem != "" {
			m.Next = "It is connected, but the last check failed. Try it once. If that fails too, tell your owner what the problem says and give them the link."
		}
	case appNeedsAgain:
		m.Next = "Give your owner the link to connect it again."
	case appIsOff:
		m.Next = "It is connected, but your owner switched it off for you. Give them the link if they want you to use it."
	default:
		m.Next = "Give your owner the link to connect it. You can use it from their next message."
	}
	return m, true
}
