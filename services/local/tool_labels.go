package main

// A tool call in the owner's words: "Checking your email", not
// "GMAIL_FETCH_EMAILS". Built from the tool's name and, when the agent sends
// one, its preview.

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

type toolPhrase struct {
	tool   *regexp.Regexp
	phrase string
}

func phrase(pattern, text string) toolPhrase { return toolPhrase{regexp.MustCompile(pattern), text} }

// The first match wins, so the specific comes before the broad.
var toolPhrases = []toolPhrase{
	phrase(`(?i)^clarify$|ask_?user|ask_?question`, "Asking you a question"),
	phrase(`^tool_call$`, "Working on it"),
	phrase(`^browser_(click|type|press|select|upload)$`, "Working on a website"),
	phrase(`^browser_`, "Looking at a website"),
	phrase(`(?i)^CHECK_INTEGRATION$`, "Checking your connected apps"),
	phrase(`(?i)^(LIST_AGENTS|CHECK_AGENT_TASK)$`, "Checking your team"),
	phrase(`(?i)^MESSAGE_AGENT$`, "Asking a teammate"),
	phrase(`^list_routines$`, "Checking your routines"),
	phrase(`^(create|update|run|delete)_routine$`, "Setting up a routine"),
	phrase(`^post_update$`, "Posting an update"),
	phrase(`^(list_chats|search_chats|read_chat)$`, "Looking through your chats"),
	phrase(`^start_chat$`, "Starting a chat"),
	phrase(`^message_owner$`, "Leaving you a note"),
	phrase(`^send_file$`, "Sending you a file"),
	phrase(`^request_secret$`, "Asking you for something private"),
	phrase(`^set_persona$`, "Saving how I talk to you"),
	phrase(`(?i)^CREATE_AGENT$`, "Setting up a new agent"),
	phrase(`^(SET_MY_DESCRIPTION|set_my_description)$`, "Saving what I do for you"),
	phrase(`^OPEN_PANEL$`, "Opening that for you"),
	phrase(`(?i)^GET_([A-Z_]*_)?USAGE$`, "Checking your usage"),
	phrase(`(?i)^REVIEW_`, "Preparing a draft for you to review"),
	phrase(`^todo(_list)?$`, "Planning the steps"),
	phrase(`^delegate_task$`, "Handing part of this to a helper"),
	phrase(`^session_search$`, "Looking through past conversations"),
	phrase(`^send_message$`, "Sending a message"),
	phrase(`^text_to_speech$`, "Recording a voice note"),
	phrase(`(?i)^MOTIVE_SEND_MESSAGE$`, "Messaging your drivers"),
	phrase(`(?i)^MOTIVE_`, "Checking your fleet in Motive"),
	phrase(`(?i)^SAMSARA_`, "Checking your fleet in Samsara"),
	phrase(`(?i)^FULLBAY_`, "Checking your shop in Fullbay"),
	phrase(`(?i)^RFMS_(ADD_NOTES|UPDATE_ORDER|EXPORT_QUOTE|SET_JOB_STATUS|SET_JOB_NOTES|CREATE_REMARK|RECORD_PAYMENT|ADD_ATTACHMENT)$`, "Updating RFMS"),
	phrase(`(?i)^RFMS_`, "Checking RFMS"),
	phrase(`(?i)^FIKEN_UPLOAD_TO_INBOX$`, "Filing a document in Fiken"),
	phrase(`(?i)^FIKEN_(CREATE_PURCHASE_DRAFT|ATTACH_TO_PURCHASE_DRAFT)$`, "Preparing a draft in Fiken"),
	phrase(`(?i)^FIKEN_`, "Checking your Fiken books"),
	phrase(`(?i)^APPLE_CALENDAR_CREATE_EVENT$`, "Adding it to your calendar"),
	phrase(`(?i)^APPLE_CALENDAR_UPDATE_EVENT$`, "Updating your calendar"),
	phrase(`(?i)^APPLE_CALENDAR_DELETE_EVENT$`, "Removing it from your calendar"),
	phrase(`(?i)^APPLE_CALENDAR_FREE_BUSY$`, "Finding free time"),
	phrase(`(?i)^GMAIL_(SEND|REPLY|FORWARD)_`, "Sending an email"),
	phrase(`(?i)^GMAIL_(CREATE_EMAIL|UPDATE)_DRAFT$`, "Writing an email draft"),
	phrase(`(?i)^GMAIL_(CREATE_LABEL|BATCH_MODIFY_MESSAGES|MOVE_TO_TRASH)$`, "Sorting your email"),
	phrase(`(?i)^GMAIL_SEARCH_PEOPLE$`, "Looking up a contact"),
	phrase(`(?i)^GMAIL_`, "Checking your email"),
	phrase(`(?i)calendar|event|GOOGLECALENDAR`, "Checking your calendar"),
	phrase(`(?i)GMAIL|mail|email|inbox|message_?thread`, "Checking your email"),
	phrase(`(?i)GOOGLEDRIVE|drive|GOOGLEDOCS|docs?_|sheets?_|GOOGLESHEETS`, "Looking through your Google files"),
	phrase(`(?i)^GOOGLESUPER_`, "Working in Google Workspace"),
	phrase(`(?i)^INSTAGRAM_|^FACEBOOK_|^META_`, "Checking your social inbox"),
	phrase(`(?i)^SLACK_`, "Working in Slack"),
	phrase(`(?i)^NOTION_`, "Working in Notion"),
	phrase(`(?i)^HUBSPOT_`, "Working in HubSpot"),
	phrase(`(?i)^SHOPIFY_`, "Checking your store"),
	phrase(`(?i)^N8N_`, "Working in n8n"),
	phrase(`(?i)^THRIVECART_`, "Checking your ThriveCart sales"),
	phrase(`(?i)^KARTRA_`, "Working in Kartra"),
	phrase(`(?i)^TOAST_SCHEDULED_SHIFTS$`, "Checking your Toast schedule"),
	phrase(`(?i)^TOAST_`, "Checking your Toast sales"),
	phrase(`(?i)^VELOCE_`, "Checking your Veloce sales"),
	phrase(`(?i)^WOOCOMMERCE_`, "Checking your WooCommerce store"),
	phrase(`(?i)^WALMART_`, "Checking your Walmart sales"),
	phrase(`(?i)^EBAY_`, "Checking your eBay sales"),
	phrase(`(?i)^SPOTIFY_(PLAY|PLAYER_CONTROL|ADD_TO_QUEUE)$`, "Using Spotify"),
	phrase(`(?i)^SPOTIFY_(CREATE|UPDATE|ADD_TO|REMOVE_FROM|REORDER)_PLAYLIST$`, "Working on your Spotify playlists"),
	phrase(`(?i)^SPOTIFY_(SAVE_TO|REMOVE_FROM)_LIBRARY$`, "Working on your Spotify library"),
	phrase(`(?i)^SPOTIFY_`, "Checking Spotify"),
	phrase(`(?i)^KALSHI_PLACE_ORDER$`, "Placing your Kalshi order"),
	phrase(`(?i)^KALSHI_CANCEL_ORDER$`, "Cancelling your Kalshi order"),
	phrase(`(?i)^KALSHI_(BALANCE|POSITIONS|ORDERS|FILLS|SETTLEMENTS)$`, "Checking your Kalshi account"),
	phrase(`(?i)^KALSHI_`, "Checking the markets on Kalshi"),
	phrase(`(?i)^TIDYCAL_CREATE_BOOKING$`, "Booking it in TidyCal"),
	phrase(`(?i)^TIDYCAL_CANCEL_BOOKING$`, "Cancelling the booking"),
	phrase(`(?i)^TIDYCAL_RESCHEDULE_BOOKING$`, "Moving the booking"),
	phrase(`(?i)^TIDYCAL_ADD_BOOKING_GUEST$`, "Inviting the guest"),
	phrase(`(?i)^TIDYCAL_(ACCOUNT|LIST_|GET_|AVAILABLE_TIMES|API_REQUEST)`, "Checking your TidyCal"),
	phrase(`(?i)^TIDYCAL_`, "Updating TidyCal"),
	phrase(`(?i)^LETSBOOK_CREATE_BOOKING$`, "Booking it in Let's Book"),
	phrase(`(?i)^LETSBOOK_CANCEL_BOOKING$`, "Cancelling the booking"),
	phrase(`(?i)^LETSBOOK_CONFIRM_BOOKING$`, "Confirming the booking"),
	phrase(`(?i)^LETSBOOK_UPDATE_BOOKING$`, "Changing the booking"),
	phrase(`(?i)^LETSBOOK_(ACCOUNT|LIST_|GET_|FIND_|AVAILABILITY|API_REQUEST)`, "Checking Let's Book"),
	phrase(`(?i)^LETSBOOK_`, "Updating Let's Book"),
	phrase(`(?i)^PIKZELS_(GENERATE|RECREATE|EDIT)_THUMBNAIL$`, "Working on your thumbnail"),
	phrase(`(?i)^PIKZELS_SCORE_THUMBNAIL$`, "Checking your thumbnail's score"),
	phrase(`(?i)^PIKZELS_GENERATE_TITLES$`, "Writing title ideas"),
	phrase(`(?i)^PIKZELS_`, "Working in Pikzels"),
	phrase(`(?i)^CRAYO_AUTOCLIP$`, "Working on your clips"),
	phrase(`(?i)^CRAYO_(GET_AUTOCLIP|LIST_AUTOCLIPS)$`, "Checking your clips"),
	phrase(`(?i)^CRAYO_EXPORT_PROJECT$`, "Working on your video"),
	phrase(`(?i)^CRAYO_(GET_EXPORT|LIST_EXPORTS)$`, "Checking your video"),
	phrase(`(?i)^CRAYO_(UPLOAD_FILE|IMPORT_ASSET)$`, "Sending your file to Crayo"),
	phrase(`(?i)^CRAYO_DOWNLOAD$`, "Saving your file from Crayo"),
	phrase(`(?i)^CRAYO_VOICEOVER$`, "Recording a voiceover"),
	phrase(`(?i)^CRAYO_IMAGE$`, "Working on an image"),
	phrase(`(?i)^CRAYO_`, "Working in Crayo"),
	phrase(`(?i)^DEPUTY_(CREATE_SHIFT|APPROVE_TIMESHEETS)$`, "Updating your Deputy roster"),
	phrase(`(?i)^DEPUTY_`, "Checking your Deputy roster"),
	phrase(`^GetLiveContext$`, "Checking your home"),
	phrase(`^Hass[A-Z]`, "Controlling your home"),
	phrase(`(?i)^STRIPE_|^QUICKBOOKS_`, "Checking your finances"),
	phrase(`(?i)^SQUARE_|^AZARIS_SQUARE_`, "Checking your Square sales"),
	phrase(`(?i)^GITHUB_|^LINEAR_|^ASANA_`, "Checking your projects"),
	phrase(`(?i)^ZOOM_|^CALENDLY_`, "Checking your meetings"),
	phrase(`(?i)^WIX_MCP_`, "Working on your site"),
	phrase(`(?i)browser|browse|navigate|click|screenshot`, "Using the browser"),
	phrase(`(?i)web[_.]?search|web[_.]?tools|tavily|keenable`, "Searching the web"),
	phrase(`(?i)fetch|http|url|scrape|read_?page`, "Reading a web page"),
	phrase(`(?i)terminal|shell|bash|exec|command|process`, "Running a command"),
	phrase(`(?i)write[_.]?file|edit|create[_.]?file|patch`, "Writing a file"),
	phrase(`(?i)read[_.]?file|file|fs[_.]|glob|grep|list_?dir`, "Reading files"),
	phrase(`(?i)memory|honcho|recall|remember`, "Going through memory"),
	phrase(`(?i)image|photo|vision|render|generate`, "Working on an image"),
	phrase(`(?i)cron|schedule|remind`, "Setting up a schedule"),
	phrase(`(?i)phone|call`, "Placing a call"),
	phrase(`(?i)search|query|lookup|find`, "Looking something up"),
}

// Some servers' tool names don't say whose they are and read wrong on their own.
var serverPhrases = map[string]string{
	"metricool":            "Working in Metricool",
	"sandcastles":          "Working in Sandcastles",
	"tradingview":          "Working in TradingView",
	"flodesk":              "Working in Flodesk",
	"replit":               "Working in Replit",
	"lovable":              "Working in Lovable",
	"whop_mcp":             "Working in Whop",
	"structured":           "Working in Structured",
	"ubersuggest":          "Working in Ubersuggest",
	"twenty_mcp":           "Working in Twenty",
	"insightly":            "Working in Insightly",
	"ringcentral":          "Working in RingCentral",
	"zoom_phone":           "Working in Zoom Phone",
	"outscraper":           "Working in Outscraper",
	"commas":               "Working in Commas",
	"sprout_social":        "Working in Sprout Social",
	"blotato":              "Working in Blotato",
	"buffer":               "Working in Buffer",
	"netlify":              "Working in Netlify",
	"composio_connect":     "Working in Composio",
	"zapier":               "Working in Zapier",
	"songstats":            "Working in Songstats",
	"plaud":                "Checking your Plaud recordings",
	"fieldy":               "Checking your Fieldy conversations",
	"eztexting":            "Working in EZ Texting",
	"jotform_form_backend": "Working in Jotform",
	"shade":                "Working in Shade",
	"weweb":                "Working in WeWeb",
	"cognitoforms":         "Working in Cognito Forms",
	"creativeos":           "Working in CreativeOS",
	"opusclip":             "Working in OpusClip",
	"monarch":              "Working in Monarch",
	"assembly":             "Working in Assembly",
	"riverside":            "Working in Riverside",
	"justcall":             "Working in JustCall",
	"paypal":               "Working in PayPal",
	"kajabi":               "Working in Kajabi",
	"superwall":            "Working in Superwall",
	"revenuecat":           "Working in RevenueCat",
	"etoro":                "Working in eToro",
	"cloudways":            "Working in Cloudways",
	"docusign":             "Working in DocuSign",
	"oura":                 "Checking Oura",
	"whoop":                "Checking WHOOP",
}

const summingUp = "This chat has gotten long, so I'm catching up on our earlier conversation"

var pastTense = [][2]string{
	{summingUp, "Caught up on our earlier conversation"},
	{"Using ", "Used "},
	{"Asking ", "Asked "},
	{"Checking ", "Checked "},
	{"Looking through ", "Looked through "},
	{"Looking up ", "Looked up "},
	{"Looking ", "Looked "},
	{"Working in ", "Worked in "},
	{"Working on an ", "Worked on an "},
	{"Working on your ", "Worked on your "},
	{"Searching ", "Searched "},
	{"Reading ", "Read "},
	{"Running ", "Ran "},
	{"Writing ", "Wrote "},
	{"Sorting ", "Sorted "},
	{"Going through ", "Went through "},
	{"Setting up ", "Set up "},
	{"Placing ", "Placed "},
	{"Saving ", "Saved "},
	{"Preparing ", "Prepared "},
	{"Planning ", "Planned "},
	{"Handing ", "Handed "},
	{"Sending ", "Sent "},
	{"Recording ", "Recorded "},
	{"Opening ", "Opened "},
	{"Leaving ", "Left "},
	{"Posting ", "Posted "},
	{"Starting ", "Started "},
}

var (
	mcpTool   = regexp.MustCompile(`(?i)^mcp__([a-z0-9_.-]+?)__(.+)$`)
	upperName = regexp.MustCompile(`^[A-Z0-9]+_[A-Z0-9_]+`) // a tool of an app behind Composio
	codeTool  = regexp.MustCompile(`(?i)^(terminal|execute_code|process|shell|bash)$`)
	// The agent looking up its own instructions is not work the owner asked for.
	plumbingTools = map[string]bool{"tool_search": true, "tool_describe": true, "tool_list": true, "skill_view": true, "skills_list": true}
)

func splitTool(tool string) (server, name string) {
	if m := mcpTool.FindStringSubmatch(tool); m != nil {
		if strings.EqualFold(m[1], appsServer) || strings.EqualFold(m[1], guestServer) {
			return appOfTool(m[2])
		}
		return strings.ToLower(m[1]), m[2]
	}
	return "", tool
}

func isPlumbing(tool string) bool {
	_, name := splitTool(tool)
	return plumbingTools[strings.ToLower(name)]
}

func toolLabel(tool, preview string) string {
	server, name := splitTool(tool)
	if text := serverPhrases[server]; text != "" {
		return text
	}
	spec, kit := appSpecs[server], ""
	if m := mcpTool.FindStringSubmatch(tool); m != nil && server == "" && upperName.MatchString(name) {
		kit = toolkitNames[toolkitOf(name)]
	}
	for _, p := range toolPhrases {
		// "search_code" in GitHub is work in GitHub, not a web search.
		if (spec != nil || kit != "") && !strings.HasPrefix(strings.TrimPrefix(p.tool.String(), "(?i)"), "^") {
			continue
		}
		if p.tool.MatchString(name) {
			return p.phrase
		}
	}
	if spec != nil {
		return "Working in " + strings.TrimSuffix(spec.Name, " (IMAP)")
	}
	if kit != "" {
		return "Working in " + kit
	}
	if text := toolDetail(tool, preview); text != "" {
		r, size := utf8.DecodeRuneInString(text)
		return limitText(string(unicode.ToUpper(r))+text[size:], 80)
	}
	return "Working on it"
}

// doneLabel is the same line once the step is over.
func doneLabel(label string) string {
	for _, p := range pastTense {
		if rest, ok := strings.CutPrefix(label, p[0]); ok {
			return p[1] + rest
		}
	}
	return label
}

// toolDetail is the agent's own words about a call. Code and commands say
// nothing to the owner, and a bare tool name repeats the label.
func toolDetail(tool, preview string) string {
	_, name := splitTool(tool)
	text := strings.TrimSpace(preview)
	if text == "" || codeTool.MatchString(name) || text == tool || text == name {
		return ""
	}
	return limitText(text, 2000)
}
