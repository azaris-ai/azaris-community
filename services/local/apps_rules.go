package main

// Which calls wait for the owner, and what the question shows them. The
// question is made from what will really be sent, never by the agent.

import (
	"cmp"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

type deed int

const (
	deedUnknown deed = iota
	deedReads
	deedWrites
	deedSends // it reaches other people, or spends the owner's money
	deedLoses // it deletes, cancels or moves money
)

var (
	// What sends when it is what the tool does: send_draft, postMessage.
	sendVerbs = wordSet("send sends post publish publishes reply forward invite share tweet broadcast respond submit announce notify dial call book launch unpause pay buy")
	// What is sent when a tool makes it: create_message, schedule_post.
	sendNouns = wordSet("send post reply message email mail sms mms whatsapp dm tweet retweet broadcast invite invitation share sharing permission permissions collaborator announcement notification call payment charge refund payout transfer purchase checkout order trade subscription")
	makeVerbs = wordSet("create creates add adds make start schedule schedules place run execute trigger initiate new generate confirm set perform complete")
	// Starting one of these spends money or reaches people.
	campaigns = wordSet("campaign campaigns ad ads adset adgroup sequence broadcast")
	goLive    = wordSet("launch start schedule resume activate enable")
	// A message that isn't one: create_email_draft, add_message_label.
	notASend   = wordSet("draft drafts template templates label labels tag tags field fields folder log logs note notes schema webhook setting settings type status list lists address filter filters")
	notCalls   = wordSet("tool api function endpoint action method")
	moneyWords = wordSet("pay payment charge refund payout transfer purchase buy withdraw checkout order trade subscription")
	joins      = wordSet("and then")
)

func toolWords(tool string) []string {
	words := nameWord.FindAllString(tool, -1)
	for i := range words {
		words[i] = strings.ToLower(words[i])
	}
	return words
}

// deedOf says what a tool does, going by its name.
func deedOf(tool string) deed {
	words := toolWords(tool)
	has := func(set map[string]bool) bool {
		return slices.ContainsFunc(words, func(w string) bool { return set[w] })
	}
	at := slices.IndexFunc(words, func(w string) bool { return verbs[w] != "" || sendVerbs[w] })
	lead, kind := "", ""
	if at >= 0 {
		lead, kind = words[at], verbs[words[at]]
	}
	if kind == "read" && !has(joins) {
		return deedReads
	}
	if slices.ContainsFunc(words, func(w string) bool { return verbs[w] == "lose" }) {
		return deedLoses
	}
	switch {
	case lead == "call" && at+1 < len(words) && notCalls[words[at+1]]:
	case sendVerbs[lead] && words[0] != "draft":
		return deedSends
	case has(goLive) && has(campaigns), kind == "read" && has(sendVerbs):
		return deedSends
	case has(notASend):
	case (lead == "" || makeVerbs[lead]) && has(sendNouns):
		return deedSends
	}
	if kind == "" {
		return deedUnknown
	}
	return deedWrites
}

func movesMoney(tool string) bool {
	return slices.ContainsFunc(toolWords(tool), func(w string) bool { return moneyWords[w] })
}

// runsOthers says a tool runs whatever it is told to, so its own name says
// nothing about what will happen.
func runsOthers(tool string) bool {
	words := toolWords(tool)
	return slices.ContainsFunc(words, func(w string) bool { return w == "run" || w == "execute" || w == "call" || w == "invoke" }) &&
		slices.ContainsFunc(words, func(w string) bool {
			return notCalls[w] || slices.Contains([]string{"tools", "actions", "code", "command", "script", "sql", "request", "workflow"}, w)
		})
}

// --- Cloudways ---

// Cloudways puts the verb first (list_servers), last (app_web_rules_get) or
// between (wp_manager_dashboard_list_sites), and has reads that hand out a
// password or a login link. Only what is plainly a read runs without a yes.
const (
	appCloudways     = "cloudways"
	cloudwaysExecute = "execute_tool" // runs the tool named in its arguments
)

var (
	cloudwaysReads = wordSet(`list_available_toolsets get_toolset_tools get_write_tools wp_manager_update_history_list
		wp_manager_site_available_updates wp_manager_site_performance security_check_blacklisted_ip server_disk_usage_fetch`)
	cloudwaysNotRead = wordSet(`accept ack acknowledge activate add allow apply assign attach ban block bulk
		cancel change clean clear clone connect convert create deactivate delete deploy destroy detach disable
		disconnect dismiss download edit enable execute export flush force generate grant import install invite kill
		launch manage mark merge migrate modify move optimize pause pay promote protect publish pull purge push quarantine
		reboot rebuild refund register regenerate reload remind remove rename renew replace request reset resize resolve
		restart restore resume retry revert revoke rollback rotate run save scale send set setup start stop
		subscribe suspend swap switch sync terminate toggle trigger unban unblock uninstall unsubscribe update
		upgrade upload write
		credential credentials login password passwords secret secrets sso token tokens`)
)

func cloudwaysIsRead(tool string) bool {
	tool = strings.ToLower(strings.TrimSpace(tool))
	if cloudwaysReads[tool] {
		return true
	}
	words := strings.FieldsFunc(tool, func(r rune) bool { return r == '_' || r == '-' })
	if len(words) < 2 || slices.ContainsFunc(words, func(w string) bool { return cloudwaysNotRead[w] }) {
		return false
	}
	return slices.Contains(words, "get") || slices.Contains(words, "list") || words[0] == "analytics" || words[0] == "monitoring" || words[len(words)-1] == "status"
}

// namedInside are the tools a call to a runner may name: every plain text
// next to the arguments, since runners don't agree on what they call it.
func namedInside(args map[string]any) []string {
	var out []string
	for _, key := range sortedNames(args) {
		text, _ := args[key].(string)
		text = strings.TrimSpace(text)
		if lower := strings.ToLower(key); text != "" && len(text) <= 200 && text[0] != '{' && !strings.Contains(lower, "toolset") && !strings.Contains(lower, "category") {
			out = append(out, text)
		}
	}
	return out
}

// --- Composio ---

// Composio's own tools that only look, or connect an app in the owner's
// browser. The rest can reach any tool.
func composioLooks(tool string) bool {
	tool = strings.ToUpper(tool)
	return strings.HasPrefix(tool, "COMPOSIO_") && !composioCode.MatchString(tool) &&
		(tool == composioManage || deedOf(strings.TrimPrefix(tool, "COMPOSIO_")) == deedReads || strings.HasPrefix(tool, "COMPOSIO_WAIT_"))
}

// composioDeed is what is left of a slug without its app's name.
func composioDeed(slug string) string {
	return strings.TrimPrefix(strings.TrimPrefix(strings.ToUpper(slug), strings.ToUpper(toolkitOf(slug))), "_")
}

var (
	// Who can get in: insert_acl, update_permission, patch_member.
	lettingIn = wordSet("acl acls permission permissions access role roles member members membership memberships collaborator collaborators owner owners ownership delegate delegates admin admins sharing password passwords credential credentials secret secrets token tokens sso mfa")
	// What an ad account spends.
	adWords = wordSet("ad ads adset adsets adgroup adgroups campaign campaigns budget budgets bid bids bidding")
	// These act, whatever comes after them: mutate_customer_list is no list.
	actsFirst = wordSet(`mutate ingest enroll unenroll finalize void reset rotate regenerate pause resume activate deactivate suspend terminate
		block unblock register unregister subscribe unsubscribe replace manage perform process deploy rollback revert push sync accept decline
		request claim release assign unassign reassign associate disassociate configure setup install uninstall upgrade downgrade switch toggle bulk`)
	// Verbs the other lists leave out that change nothing, or only the thing
	// they name in an everyday way.
	everyday = wordSet(`autocomplete geocode geolocate aggregate compare compute convert translate transcribe summarize classify detect extract parse
		scrape crawl research discover explore suggest recommend render ping poll watch wait who scan evaluate simulate screenshot
		append save draft format sort resize reorder complete reopen pin unpin snooze star unstar unarchive untrash undelete hide unhide unmerge quick log`)
	// A tool that does whatever its arguments say.
	anything  = wordSet("sql graphql query command commands script scripts shell code request requests batch")
	runVerbs  = wordSet("run execute call invoke")
	mutations = wordSet("mutate mutation mutations")
)

// composioCareful says a tool waits for the owner, going by its name without
// the app's: it sends, loses, spends or lets someone in, or nobody can tell.
func composioCareful(name string) bool {
	words := toolWords(name)
	has := func(set map[string]bool) bool {
		return slices.ContainsFunc(words, func(w string) bool { return set[w] })
	}
	does := deedOf(name)
	first := len(words) > 0 && actsFirst[words[0]]
	switch {
	case does == deedSends || does == deedLoses:
		return true
	case does == deedReads:
		return first
	case has(lettingIn), has(adWords):
		return true
	case has(anything) && (has(runVerbs)), has(mutations):
		return true
	case does == deedUnknown:
		return first || len(words) == 0 || !everyday[words[0]] && words[len(words)-1] != "append"
	}
	return first
}

// composioAsks says what the owner must allow in a call, or nil.
func composioAsks(a *appAccount, tool string, args map[string]any) *appQuestion {
	if strings.EqualFold(tool, composioManage) {
		return composioUnlinks(args)
	}
	if composioLooks(tool) {
		return nil
	}
	if composioCode.MatchString(tool) {
		return &appQuestion{text: "Run code in " + a.name() + "? It can use every app connected there.", scope: "code"}
	}
	slugs := composioSlugs(tool, args)
	if len(slugs) == 0 || oddSlugs(args) {
		return &appQuestion{text: "Use " + a.name() + "? Azaris can't tell which tool this runs.", money: true}
	}
	var asks, says []string
	q := &appQuestion{}
	for _, slug := range slugs {
		slug = strings.ToUpper(slug)
		name := composioDeed(slug)
		does := deedOf(name)
		if slices.Contains(asks, slug) || !composioCareful(name) && !guardedSlug(slug) && !(does != deedReads && hasGuests(args)) {
			continue
		}
		asks = append(asks, slug)
		says = append(says, readable(name)+" in "+toolkitName(toolkitOf(slug)))
		q.money = q.money || movesMoney(name)
	}
	if len(asks) == 0 {
		return nil
	}
	slices.Sort(asks)
	q.text, q.scope = strings.Join(says, ", ")+"?", strings.Join(asks, ", ")
	return q
}

// composioUnlinks is the question before a call that takes an account out of
// Composio. Adding, listing and renaming don't. What this can't read asks too.
func composioUnlinks(args map[string]any) *appQuestion {
	replaces, _ := args["reinitiate_all"].(bool)
	list, plain := args["toolkits"].([]any)
	asks := replaces || !plain && args["toolkits"] != nil
	var names []string
	for _, one := range list {
		kit, named := one.(string)
		safe := named && !strings.ContainsAny(kit, "{[")
		if one, ok := one.(map[string]any); ok {
			kit, _ = one["name"].(string)
			does, text := one["action"].(string)
			safe = one["action"] == nil || text && slices.Contains([]string{"add", "list", "rename"}, does)
		}
		if safe && !replaces {
			continue
		}
		asks = true
		if name := toolkitNames[strings.ToLower(kit)]; name != "" && !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	if !asks {
		return nil
	}
	what := cmp.Or(strings.Join(names, ", "), "an app")
	return &appQuestion{text: "Disconnect " + what + " in Composio? Your agents lose that account until you connect it again.", each: true}
}

// oddSlugs says that a call names a tool in a way this file can't read.
func oddSlugs(v any) bool {
	switch v := v.(type) {
	case map[string]any:
		for key, inner := range v {
			text, plain := inner.(string)
			switch key = strings.ToLower(key); {
			case key == "arguments" || key == "thought":
			case plain && (key == "tool" || key == "tool_name" || key == "slug" || key == "tool_slug"):
				if !slugShape.MatchString(strings.ToUpper(strings.TrimSpace(text))) {
					return true
				}
			case oddSlugs(inner):
				return true
			}
		}
	case []any:
		return slices.ContainsFunc(v, oddSlugs)
	}
	return false
}

// hasGuests: a calendar event with guests mails each of them.
func hasGuests(v any) bool {
	switch v := v.(type) {
	case map[string]any:
		for key, inner := range v {
			switch strings.ToLower(key) {
			case "attendees", "guests", "invitees":
				if list, ok := inner.([]any); !ok && inner != nil && inner != "" || len(list) > 0 {
					return true
				}
			}
			if hasGuests(inner) {
				return true
			}
		}
	case []any:
		return slices.ContainsFunc(v, hasGuests)
	}
	return false
}

// --- the question ---

// asks says what the owner must allow before a call, or nil. Apps with a
// script of their own say it themselves.
func (o appOffer) asks(args map[string]any) *appQuestion {
	a, spec := o.account, appSpecs[o.account.App]
	tool := o.tool.Name
	switch {
	case a.App == appComposio:
		return composioAsks(a, tool, args)
	case o.rule != toolAsks:
		return nil
	}
	q := &appQuestion{text: readable(tool) + " in " + a.name() + "?", money: spec.Money || named(spec.Gated, tool) || movesMoney(tool)}
	if a.App == appCloudways && strings.EqualFold(tool, cloudwaysExecute) || a.App == appCustom && runsOthers(tool) {
		inside := namedInside(args)
		if a.App == appCloudways && len(inside) > 0 && !slices.ContainsFunc(inside, func(name string) bool { return !cloudwaysIsRead(name) }) {
			return nil
		}
		q.scope = oneLine(strings.Join(inside, ", "), 200)
		if a.App == appCloudways && len(inside) > 0 {
			q.text = readable(inside[0]) + " in " + a.name() + "?"
		}
	}
	return q
}

// key is what an "always" is kept under: the same tool, asked the same way,
// for the same kind of thing.
func (q appQuestion) key(tool string) string {
	key := tool
	if q.kept {
		key += "|" + q.text
	}
	if q.scope != "" {
		key += "|" + q.scope
	}
	return key
}

// yesName shows such a key to the owner.
func yesName(key string) string {
	parts := strings.Split(key, "|")
	if strings.HasPrefix(parts[0], "COMPOSIO_") && len(parts) > 1 && parts[1] != "code" {
		var out []string
		for slug := range strings.SplitSeq(parts[1], ", ") {
			out = append(out, readable(composioDeed(slug))+" in "+toolkitName(toolkitOf(slug)))
		}
		return strings.Join(out, ", ")
	}
	if len(parts) > 2 {
		return readable(parts[0]) + ": " + parts[2]
	}
	return readable(parts[0])
}

const (
	approvalValue  = 1500  // characters of one value that are shown
	approvalDetail = 20000 // and of a whole request
)

// What the owner has to see first: who gets it, then how much it is.
var (
	whoWords = wordSet("to cc bcc recipient recipients attendee attendees guest guests invitee invitees email emails phone phones number numbers channel audience member members username user customer payee destination")
	sumWords = wordSet("amount amounts total price prices currency quantity qty cost budget count value size sum")
)

func argumentRank(key string, v any) int {
	words := toolWords(key)
	is := func(set map[string]bool) bool {
		return slices.ContainsFunc(words, func(w string) bool { return set[w] })
	}
	rank := 2
	switch text, plain := v.(string); {
	case is(whoWords):
		return 0
	case is(sumWords):
		return 1
	case plain && len(text) > 200:
		rank = 3
	}
	switch v := v.(type) {
	case map[string]any:
		for name, inner := range v {
			rank = min(rank, argumentRank(name, inner))
		}
	case []any:
		for _, inner := range v {
			rank = min(rank, argumentRank("", inner))
		}
	}
	return rank
}

// argumentText shows a request the way a person reads it: people and amounts
// first, long texts last, and nothing inside a value can pass for a field.
func argumentText(args map[string]any) string {
	var b strings.Builder
	var write func(v any, indent string)
	write = func(v any, indent string) {
		switch v := v.(type) {
		case map[string]any:
			names := sortedNames(v)
			slices.SortStableFunc(names, func(x, y string) int { return cmp.Compare(argumentRank(x, v[x]), argumentRank(y, v[y])) })
			for _, key := range names {
				b.WriteString("\n" + indent + oneLine(key, 80) + ": ")
				write(v[key], indent+"  ")
			}
		case []any:
			for i, inner := range v {
				b.WriteString("\n" + indent + strconv.Itoa(i+1) + ". ")
				write(inner, indent+"  ")
			}
		case string:
			text := clipped(plainLines(v), approvalValue)
			b.WriteString(strings.ReplaceAll(text, "\n", "\n"+indent+"  │ "))
		default:
			raw, _ := json.Marshal(v)
			b.Write(raw)
		}
	}
	write(args, "")
	return strings.TrimPrefix(b.String(), "\n")
}

// plainLines drops what a screen would hide or show in another order.
func plainLines(text string) string {
	text = strings.NewReplacer("\r\n", "\n", "\r", "\n", " ", "\n", " ", "\n", "\u0085", "\n", "\t", " ").Replace(text)
	return strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '‍': // the second one joins emoji
			return r
		case unicode.IsControl(r) || unicode.Is(unicode.Cf, r):
			return -1
		}
		return r
	}, text)
}

func oneLine(text string, limit int) string {
	return clipped(strings.Join(strings.Fields(plainLines(text)), " "), limit)
}

func clipped(text string, limit int) string {
	if all := []rune(text); len(all) > limit {
		return string(all[:limit]) + "… (" + strconv.Itoa(len(all)-limit) + " more characters aren't shown)"
	}
	return text
}
