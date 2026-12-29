package main

// The apps an agent can use, apart from Composio's own list: what each needs
// to connect, how it is reached, and which of its tools wait for the owner.
// apps_catalog.json holds the facts; this file reads them.
//
//   key     the owner's own key, sent to the app's MCP server or given to
//           integrations/provider_tools.py for one call
//   oauth   sign-in with the app in the owner's browser
//   device  sign-in with a code (Microsoft 365)
//   custom  a server the owner names
//   email, apple_calendar, composio  have their own files

import (
	"cmp"
	_ "embed"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

//go:embed apps_catalog.json
var appCatalogJSON []byte

type appField struct {
	Key          string   `json:"key"`
	Label        string   `json:"label"`
	Placeholder  string   `json:"placeholder,omitempty"`
	Help         string   `json:"help,omitempty"`
	Secret       bool     `json:"secret,omitempty"`
	Optional     bool     `json:"optional,omitempty"`
	Multiline    bool     `json:"multiline,omitempty"`
	URL          bool     `json:"url,omitempty"`
	Checkbox     bool     `json:"checkbox,omitempty"` // saved as yes or no
	Advanced     bool     `json:"advanced,omitempty"`
	Options      []string `json:"options,omitempty"`
	OptionLabels []string `json:"optionLabels,omitempty"`
	OptionHelp   []string `json:"optionHelp,omitempty"`
	On           bool     `json:"on,omitempty"`      // a checkbox that is ticked for a new account
	HelpOff      string   `json:"helpOff,omitempty"` // under one that isn't ticked
	When         string   `json:"when,omitempty"`    // other_field=value: only then does it apply
}

type appLink struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

type appSwitch struct {
	Label string `json:"label"`
	On    string `json:"on"`
	Off   string `json:"off"`
}

type appCheck struct {
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
	Allow   []int             `json:"allow,omitempty"` // other answers that prove the key works
}

type appOAuth struct {
	Resource   string            `json:"resource,omitempty"`
	Scopes     []string          `json:"scopes,omitempty"`
	Authorize  string            `json:"authorize,omitempty"` // when the app publishes nothing itself
	Token      string            `json:"token,omitempty"`
	Params     map[string]string `json:"params,omitempty"`
	Loopback   bool              `json:"loopback,omitempty"`   // it only returns to this computer
	IPLoopback bool              `json:"ipLoopback,omitempty"` // and calls it 127.0.0.1, not localhost
	Basic      bool              `json:"basic,omitempty"`      // the token endpoint wants Basic auth
	Document   bool              `json:"document,omitempty"`   // it knows Azaris by azarisDocument
}

type appSpec struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Kind        string            `json:"kind"`
	About       string            `json:"about"`
	How         []string          `json:"how,omitempty"`    // here and in steps, [words](https://…) is a link
	Steps       []string          `json:"steps,omitempty"`  // {return} is the address a sign-in comes back to
	Scopes      []string          `json:"scopes,omitempty"` // what the owner has to tick at the app
	Link        *appLink          `json:"link,omitempty"`
	Fields      []appField        `json:"fields,omitempty"`
	Max         int               `json:"max,omitempty"` // accounts; 1 when missing
	Noun        string            `json:"noun,omitempty"`
	Example     string            `json:"example,omitempty"`
	More        string            `json:"more,omitempty"`
	Label       string            `json:"label,omitempty"` // the field that names an account
	Switch      *appSwitch        `json:"switch,omitempty"`
	OwnApp      bool              `json:"ownApp,omitempty"`
	Toolkit     string            `json:"toolkit,omitempty"` // its name at Composio
	Script      bool              `json:"script,omitempty"`
	MCP         string            `json:"mcp,omitempty"`
	MCPAllowed  string            `json:"mcpAllowed,omitempty"` // with the switch on
	Headers     map[string]string `json:"headers,omitempty"`
	Check       *appCheck         `json:"check,omitempty"`
	OAuth       *appOAuth         `json:"oauth,omitempty"`
	Deny        []string          `json:"deny,omitempty"`  // never offered
	Gated       []string          `json:"gated,omitempty"` // only with the switch on, and asked each time
	Ask         []string          `json:"ask,omitempty"`   // a name, or /a pattern/
	AskWrites   bool              `json:"askWrites,omitempty"`
	GuardDelete bool              `json:"guardDeletes,omitempty"` // deletes need the switch
	PerAgent    bool              `json:"perAgent,omitempty"`     // each agent connects its own
	Money       bool              `json:"money,omitempty"`        // no "always" for what it asks
}

const (
	appGitHub   = "github"
	appCustom   = "custom_mcp"
	appEmail    = "email"
	appCalendar = "apple_calendar"
	appComposio = "composio_connect"
	appInkbox   = "inkbox"

	personalComposioEndpoint = "https://connect.composio.dev/mcp"
)

var appSpecs = func() map[string]*appSpec {
	var list []*appSpec
	if err := json.Unmarshal(appCatalogJSON, &list); err != nil {
		panic("apps_catalog.json: " + err.Error())
	}
	list = append(list,
		&appSpec{ID: appCustom, Name: "Custom MCP server", Kind: "custom", Max: 5, Noun: "server",
			About: "Connect your own app, or any service that runs an MCP server with a sign-in, a secret address or an API key."},
		&appSpec{ID: appComposio, Name: "Composio (your account)", Kind: "composio", MCP: personalComposioEndpoint,
			About: "Bring the apps you already connected in your own Composio account, without connecting them again.",
			How: []string{"Sign in with your Composio account, or make a free one on the way. Your agent can then use every app connected in that account and connect more from chat. Its calls run on your Composio plan. It shows you anything it would send, post, pay for or delete and waits for your yes.",
				"To use a key, open For You → AI Clients in Composio's dashboard, pick any client, and copy its consumer key (it starts with ck_). A Platform project API key won't work here. Azaris checks the key against your account."},
			// Composio gives a sign-in that lasts only to those who ask for it.
			OAuth:  &appOAuth{Scopes: []string{"openid", "profile", "email", "offline_access"}, Document: true},
			Link:   &appLink{"Open Composio's dashboard", "https://dashboard.composio.dev"},
			Fields: []appField{{Key: "api_key", Label: "Consumer key", Placeholder: "ck_…", Secret: true}}},
		&appSpec{ID: appInkbox, Name: "Inkbox", Kind: "key", MCP: "https://inkbox.ai/mcp", Max: agentUsers, Noun: "identity", PerAgent: true,
			About:   "An inbox and a phone number of its own for each agent.",
			Headers: map[string]string{"X-API-Key": "{api_key}"},
			Link:    &appLink{"Open the Inkbox console", "https://inkbox.ai/console"},
			Fields:  []appField{{Key: "api_key", Label: "Identity key", Placeholder: "ApiKey_…", Secret: true}}},
		emailSpec(), calendarSpec())
	out := map[string]*appSpec{}
	for _, a := range list {
		a.Max = max(a.Max, 1)
		out[a.ID] = a
	}
	return out
}()

var (
	nameWord = regexp.MustCompile(`[A-Z]?[a-z]+|[A-Z]+`)
	verbs    = func() map[string]string {
		out := map[string]string{}
		for kind, words := range map[string]string{
			"read":  "get list lists search find finds read fetch query describe lookup look view show check count export download preview whoami status help analyze retrieve browse inspect validate verify estimate calculate",
			"lose":  "delete deletes remove removes destroy purge erase trash wipe clear refund cancel charge pay purchase buy withdraw transfer payout",
			"write": "create creates add adds update edit set send post publish write insert upsert upload move rename schedule reply start stop run execute call invite share assign apply submit enable disable archive restore merge copy duplicate import generate book confirm place mark patch put modify change attach detach link unlink connect disconnect grant revoke approve reject close open tag untag invoke trigger",
		} {
			for word := range strings.FieldsSeq(words) {
				out[word] = kind
			}
		}
		return out
	}()
)

type toolRule int

const (
	toolFree toolRule = iota
	toolAsks
	toolHidden
)

var namePatterns = func() map[string]*regexp.Regexp {
	out := map[string]*regexp.Regexp{}
	for _, a := range appSpecs {
		for _, n := range slices.Concat(a.Deny, a.Gated, a.Ask) {
			if pattern, ok := strings.CutPrefix(n, "/"); ok {
				out[n] = regexp.MustCompile("(?i)" + strings.TrimSuffix(pattern, "/"))
			}
		}
	}
	return out
}()

func named(list []string, tool string) bool {
	for _, n := range list {
		if pattern := namePatterns[n]; pattern != nil {
			if pattern.MatchString(tool) {
				return true
			}
		} else if strings.EqualFold(n, tool) {
			return true
		}
	}
	return false
}

type toolHints struct {
	ReadOnly    *bool `json:"readOnlyHint,omitempty"`
	Destructive *bool `json:"destructiveHint,omitempty"`
}

// rule says what a tool of this app needs. allow is the switch on its card.
func (a *appSpec) rule(tool string, hints toolHints, allow bool) toolRule {
	does := deedOf(tool)
	reads := hints.ReadOnly != nil && *hints.ReadOnly || hints.ReadOnly == nil && does == deedReads
	if a.ID == appCloudways {
		reads = cloudwaysIsRead(tool)
	}
	loses := !reads && (does == deedLoses || hints.Destructive != nil && *hints.Destructive)
	switch {
	case named(a.Deny, tool):
		return toolHidden
	case named(a.Gated, tool) || a.GuardDelete && loses:
		if !allow {
			return toolHidden
		}
		return toolAsks
	case named(a.Ask, tool), loses:
		return toolAsks
	case !reads && (a.AskWrites || does == deedSends || a.Kind == "custom" && runsOthers(tool)):
		return toolAsks
	}
	return toolFree
}

// fill puts an account's values into a template such as "Bearer {token}".
// ok is false when one of them is empty.
func fill(template string, v map[string]string, escape bool) (text string, ok bool) {
	ok = true
	return holeRE.ReplaceAllStringFunc(template, func(hole string) string {
		value := v[hole[1:len(hole)-1]]
		if hole == "{uuid}" {
			value = newUUID()
		}
		if value == "" {
			ok = false
		}
		if escape && hole != "{url}" {
			return url.QueryEscape(value)
		}
		return value
	}), ok
}

var holeRE = regexp.MustCompile(`\{[a-z_]+\}`)

func fillHeaders(h, v map[string]string) map[string]string {
	out := map[string]string{}
	for name, template := range h {
		if value, ok := fill(template, v, false); ok {
			out[name] = value
		}
	}
	return out
}

// clean checks what the owner typed and brings it into the form that is
// saved. old holds the saved values: a field left blank keeps its own.
func (a *appSpec) clean(in, old map[string]string, insecure bool) (map[string]string, error) {
	v := map[string]string{}
	for key := range in {
		if !slices.ContainsFunc(a.Fields, func(f appField) bool { return f.Key == key }) {
			return nil, plainError("Unknown field.")
		}
	}
	for _, f := range a.Fields {
		value, typed := in[f.Key]
		value = strings.TrimSpace(strings.ReplaceAll(value, "\r\n", "\n"))
		// The card hides what only the switch brings, but its value stays.
		if key, want, ok := strings.Cut(f.When, "="); ok && key != "allow" && v[key] != want {
			continue
		}
		if f.Checkbox {
			if !typed {
				value = old[f.Key]
				if old == nil && f.On {
					value = "yes"
				}
			}
			if value != "yes" {
				value = "no"
			}
			v[f.Key] = value
			continue
		}
		if value == "" && (f.Secret || !typed) {
			value = old[f.Key]
		}
		if value == "" && len(f.Options) > 0 {
			value = f.Options[0]
		}
		if value == "" {
			if f.Optional {
				continue
			}
			return nil, plainError(f.Label + " is required.")
		}
		if err := f.check(value); err != nil {
			return nil, plainError(f.Label + " " + err.Error() + ".")
		}
		v[f.Key] = value
	}
	if fix := appFixes[a.ID]; fix != nil {
		if err := fix(v, insecure); err != nil {
			return nil, plainError(err.Error())
		}
	}
	return v, nil
}

func (f appField) check(value string) error {
	switch {
	case len(f.Options) > 0:
		if !slices.Contains(f.Options, value) {
			return errors.New("isn't one of the choices")
		}
	case f.Multiline:
		if len(value) > 8192 {
			return errors.New("is too long")
		}
		for _, r := range value {
			if (r < 0x20 && r != '\n') || r > 0x7e {
				return errors.New("has characters that don't belong in it. Copy it again")
			}
		}
	case f.Secret:
		if len(value) > 8192 {
			return errors.New("is too long")
		}
		for _, r := range value {
			if r < 0x20 || r > 0x7e || (r == ' ' && !strings.Contains(strings.ToLower(f.Label), "password") && !strings.HasPrefix(value, "FlyV1 ")) {
				return errors.New("has spaces or characters that don't belong in it. Copy it again")
			}
		}
	default:
		if utf8.RuneCountInString(value) > maxURLChars {
			return errors.New("is too long")
		}
		for _, r := range value {
			if r < 0x20 || r == 0x7f {
				return errors.New("has characters that don't belong in it")
			}
		}
	}
	return nil
}

func base(key string, insecure bool, v map[string]string, cut []string, keepPath bool) error {
	u, err := normalizeBaseURL(v[key], insecure, cut, keepPath)
	if err == nil {
		v[key] = u
	}
	return err
}

// appFixes bring pasted values into shape for one app.
var appFixes = map[string]func(v map[string]string, insecure bool) error{
	appGitHub: func(v map[string]string, _ bool) error {
		if !strings.HasPrefix(v["token"], "github_pat_") && !strings.HasPrefix(v["token"], "ghp_") {
			return errors.New("Paste a GitHub personal access token. It starts with ghp_ or github_pat_.")
		}
		return nil
	},
	"zapier": normalizeZapier,
	appKalshi: func(v map[string]string, _ bool) error {
		if v["trade_mode"] != "auto" {
			return nil
		}
		_, _, err := tradeLimits(v)
		return err
	},
	appEmail: fixMailbox,
	appCalendar: func(v map[string]string, _ bool) error {
		return cmp.Or(validateAccountEmail(v["email"]), validateAppPassword(v["password"]))
	},
	"revenuecat": func(v map[string]string, _ bool) error {
		if !strings.HasPrefix(v["api_key"], "sk_") {
			return errors.New("Use a RevenueCat secret key, API version 2. It starts with sk_.")
		}
		return nil
	},
	"stripe": func(v map[string]string, _ bool) error {
		if !strings.HasPrefix(v["token"], "rk_") {
			return errors.New("Use a restricted key. It starts with rk_.")
		}
		return nil
	},
	appComposio: func(v map[string]string, _ bool) error {
		if !strings.HasPrefix(v["api_key"], "ck_") {
			return errors.New("Paste a consumer key. It starts with ck_.")
		}
		return nil
	},
	appInkbox: func(v map[string]string, _ bool) error {
		if !strings.HasPrefix(v["api_key"], "ApiKey_") {
			return errors.New("Use an Inkbox identity key. It starts with ApiKey_.")
		}
		return nil
	},
	"home_assistant": func(v map[string]string, insecure bool) error { return base("url", insecure, v, nil, false) },
	"link":           func(v map[string]string, insecure bool) error { return validateCustomHTTPSURL(v["url"], insecure) },
	"kitchen": func(v map[string]string, insecure bool) error {
		if err := base("url", insecure, v, nil, false); err != nil {
			return err
		}
		if !insecure && !strings.HasSuffix(hostOf(v["url"]), ".kitchen.co") {
			return errors.New("Enter your Kitchen workspace address on kitchen.co.")
		}
		return nil
	},
	"deputy": func(v map[string]string, insecure bool) error {
		if err := base("url", insecure, v, nil, false); err != nil {
			return err
		}
		if !insecure && !strings.HasSuffix(hostOf(v["url"]), ".deputy.com") {
			return errors.New("Enter the address you use for Deputy, such as https://yourbusiness.au.deputy.com.")
		}
		return nil
	},
	"toast": func(v map[string]string, insecure bool) error {
		// Whatever was pasted, such as Toast's email, the locations are in it.
		found := toastPlaces.FindAllString(strings.ToLower(v["restaurant_guid"]), -1)
		slices.Sort(found)
		if found = slices.Compact(found); len(found) == 0 || len(found) > 50 {
			return errors.New("Paste 1 to 50 location GUIDs. One looks like 6f1c2b3a-1d2e-4f5a-9b8c-7d6e5f4a3b2c.")
		}
		v["restaurant_guid"] = strings.Join(found, "\n")
		if v["api_url"] == "" {
			return nil
		}
		if err := base("api_url", insecure, v, nil, false); err != nil {
			return err
		}
		// The client secret goes to this address.
		if !insecure && (!strings.HasSuffix(hostOf(v["api_url"]), ".toasttab.com") || !strings.Contains(hostOf(v["api_url"]), "api")) {
			return errors.New("Use the API access URL shown with your credentials in Toast, such as https://ws-api.toasttab.com.")
		}
		return nil
	},
	"woocommerce": func(v map[string]string, insecure bool) error {
		if !strings.HasPrefix(v["consumer_key"], "ck_") || !strings.HasPrefix(v["consumer_secret"], "cs_") {
			return errors.New("Use a WooCommerce REST key (ck_…) and secret (cs_…).")
		}
		return base("url", insecure, v, []string{"wp-admin", "wp-json", "wp-login.php"}, true)
	},
	"n8n": func(v map[string]string, insecure bool) error {
		return base("url", insecure, v, []string{"workflow", "workflows", "home", "api", "webhook", "webhook-test", "executions", "signin", "settings", "projects", "mcp-server"}, true)
	},
	"shopify": func(v map[string]string, _ bool) error {
		store := strings.ToLower(strings.TrimSpace(v["store_domain"]))
		if u, err := url.Parse(store); err == nil && u.Host != "" {
			store = u.Host
			if name, ok := strings.CutPrefix(u.Path, "/store/"); ok && u.Host == "admin.shopify.com" {
				store, _, _ = strings.Cut(name, "/")
			}
		}
		store = strings.TrimSuffix(strings.TrimSuffix(store, "/admin"), "/")
		if store != "" && !strings.Contains(store, ".") {
			store += ".myshopify.com"
		}
		if !shopDomain.MatchString(store) {
			return errors.New("Use your store's myshopify.com address, such as your-store.myshopify.com.")
		}
		if v["store_domain"] = store; v["access_token"] == "" && (v["client_id"] == "" || v["client_secret"] == "") {
			return errors.New("Paste the app's client ID and client secret.")
		}
		return nil
	},
	"frameio": func(v map[string]string, _ bool) error {
		if v["token"] == "" && (v["client_id"] == "" || v["client_secret"] == "") {
			return errors.New("Paste the Client ID and Client Secret, or a legacy developer token.")
		}
		return nil
	},
	"supabase": func(v map[string]string, _ bool) error {
		if !regexp.MustCompile(`^[a-z0-9]{10,40}$`).MatchString(v["project_ref"]) {
			return errors.New("Paste the project ref: the letters in your project's address, supabase.com/dashboard/project/….")
		}
		return nil
	},
	"m365": func(v map[string]string, _ bool) error {
		if (v["client_id"] == "") != (v["tenant_id"] == "") {
			return errors.New("Set both the client ID and the tenant ID, or neither.")
		}
		for _, id := range []string{v["client_id"], v["tenant_id"]} {
			if id != "" && !guid.MatchString(id) {
				return errors.New("The client ID and tenant ID look like 00000000-0000-0000-0000-000000000000.")
			}
		}
		if v["account_type"] == "gcc_high" && v["client_id"] == "" {
			return errors.New("GCC High needs an app registered in your own tenant.")
		}
		return nil
	},
}

var (
	shopDomain  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*\.myshopify\.com$`)
	githubLogin = regexp.MustCompile(`^[A-Za-z0-9-]{1,39}$`)
	toastPlaces = regexp.MustCompile(`[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}`)
	guid        = regexp.MustCompile(`(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
)

func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return strings.ToLower(u.Hostname())
}

// normalizeBaseURL turns a pasted dashboard link into an https origin plus an
// optional sub-path, cut at the first reserved segment.
func normalizeBaseURL(raw string, insecure bool, cut []string, keepPath bool) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw != "" && !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := parseStrictHTTPSURL(raw, insecure)
	if err != nil {
		return "", err
	}
	path := ""
	if keepPath {
		for seg := range strings.SplitSeq(strings.Trim(u.Path, "/"), "/") {
			if seg == "" || slices.Contains(cut, strings.ToLower(seg)) {
				break
			}
			path += "/" + seg
		}
	}
	return u.Scheme + "://" + strings.ToLower(u.Host) + path, nil
}

// normalizeZapier takes the token out of a pasted connection address. An
// address without one is itself the secret.
func normalizeZapier(v map[string]string, insecure bool) error {
	if !strings.HasPrefix(v["token"], "https://") {
		return validateSecretValue(v["token"], 8)
	}
	u, err := parseStrictHTTPSURL(v["token"], insecure)
	if err != nil {
		return err
	}
	if !insecure && hostOf(v["token"]) != "mcp.zapier.com" {
		return errors.New("Paste a token or Connection URL from mcp.zapier.com.")
	}
	if t := u.Query().Get("token"); t != "" {
		v["token"] = t
		return validateSecretValue(t, 8)
	}
	return nil
}

// settle fills in what an account saved by an earlier release lacks.
func (a *appAccount) settle() {
	if a.App == "shopify" && a.Values != nil && a.Values["auth_method"] == "" {
		a.Values["auth_method"] = "client_credentials"
		if a.Values["access_token"] != "" {
			a.Values["auth_method"] = "access_token"
		}
	}
}

// server is the MCP address and headers for an account.
func (a *appSpec) server(v map[string]string, allow bool) (string, map[string]string) {
	if a.ID == "zapier" && strings.HasPrefix(v["token"], "https://") {
		return v["token"], nil
	}
	address := a.MCP
	if allow && a.MCPAllowed != "" {
		address = a.MCPAllowed
	}
	address, _ = fill(address, v, true)
	return address, fillHeaders(a.Headers, v)
}
