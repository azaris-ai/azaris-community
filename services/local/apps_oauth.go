package main

// Signing in to an app in the owner's browser: OAuth 2.1 with discovery,
// automatic registration and PKCE, for the apps in the catalog and for the
// owner's own MCP servers. Microsoft 365 uses a code instead (apps_device.go).

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	appCallback     = "/oauth/callback"
	loopbackReturn  = "http://127.0.0.1:45313" + appCallback // for apps that only return to this computer
	signInLife      = 15 * time.Minute
	appAnswerLimit  = 1 << 20
	tokenRenewEarly = 120 // seconds

	// Azaris's own description, for apps that look it up there instead of
	// having each sign-in register a new app. Its source is
	// integrations/oauth-client.json.
	azarisDocument = "https://azaris.ai/oauth/client.json"
)

type appSignIn struct {
	app, account               string // account is "" for a new one
	label                      string
	values                     map[string]string
	grant                      appGrant
	verifier, redirect, issuer string
	expires                    time.Time
}

type authServer struct {
	Issuer       string `json:"issuer"`
	Authorize    string `json:"authorization_endpoint"`
	Token        string `json:"token_endpoint"`
	Registration string `json:"registration_endpoint"`

	refused string // why a sign-in the server names isn't used
}

func randomToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func (h *appsHub) do(ctx context.Context, method, address string, headers map[string]string, body []byte) (int, http.Header, []byte, error) {
	if _, err := parseStrictHTTPSURL(address, h.insecure()); err != nil {
		return 0, nil, nil, plainError(err.Error())
	}
	req, err := http.NewRequestWithContext(ctx, method, address, bytes.NewReader(body))
	if err != nil {
		return 0, nil, nil, plainError("This address doesn't work.")
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "azaris-community/1.0")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := h.client(20 * time.Second).Do(req)
	if err != nil {
		return 0, nil, nil, reachError(ctx, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, appAnswerLimit))
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return 0, nil, nil, plainError("The app answered with a redirect, which isn't followed because the key would go with it.")
	}
	return resp.StatusCode, resp.Header, data, nil
}

func (h *appsHub) getJSON(ctx context.Context, address string, out any) bool {
	status, _, data, err := h.do(ctx, http.MethodGet, address, nil, nil)
	return err == nil && status == 200 && json.Unmarshal(data, out) == nil
}

// discover follows the MCP authorization spec: what the server says about
// itself, then what its sign-in service publishes. What the catalog knows is
// the fallback. Anyone can write a server of their own (stranger), so what one
// of those says about its sign-in is checked.
func (h *appsHub) discover(ctx context.Context, endpoint string, o appOAuth, stranger bool) (meta authServer, resource string, scopes []string) {
	resource, scopes = h.rewrite(o.Resource), o.Scopes
	issuer := ""
	if u, err := url.Parse(endpoint); err == nil && endpoint != "" {
		origin := u.Scheme + "://" + u.Host
		var places []string
		hello := []byte(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"Azaris","version":"1"}}}`)
		if status, hdr, _, err := h.do(ctx, http.MethodPost, endpoint, map[string]string{"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}, hello); err == nil && status == 401 {
			if m := authParam(hdr.Get("WWW-Authenticate"), "resource_metadata"); m != "" {
				places = append(places, m)
			}
		}
		places = append(places, origin+"/.well-known/oauth-protected-resource"+strings.TrimSuffix(u.Path, "/"), origin+"/.well-known/oauth-protected-resource")
		for _, place := range places {
			var about struct {
				Resource string   `json:"resource"`
				Servers  []string `json:"authorization_servers"`
				Scopes   []string `json:"scopes_supported"`
			}
			// Only the server itself may say who signs people in to it.
			if hostOf(place) != u.Hostname() || !h.getJSON(ctx, place, &about) || len(about.Servers) == 0 {
				continue
			}
			issuer = about.Servers[0]
			if len(scopes) == 0 {
				scopes = about.Scopes
			}
			if resource == "" && hostOf(about.Resource) == u.Hostname() {
				resource = about.Resource
			}
			break
		}
		if issuer == "" && o.Authorize == "" {
			issuer = origin
		}
		if resource == "" {
			resource = endpoint
		}
	}
	if issuer == "" && o.Authorize != "" {
		u, _ := url.Parse(h.rewrite(o.Authorize))
		issuer = u.Scheme + "://" + u.Host
	}
	refused := ""
	if u, err := url.Parse(issuer); err == nil && u.Host != "" {
		base, path := u.Scheme+"://"+u.Host, strings.TrimSuffix(u.Path, "/")
		for _, place := range []string{base + "/.well-known/oauth-authorization-server" + path, base + "/.well-known/openid-configuration" + path, base + path + "/.well-known/openid-configuration"} {
			if h.getJSON(ctx, place, &meta) && meta.Authorize != "" && meta.Token != "" {
				if !stranger || meta.honest(issuer) {
					return meta, resource, scopes
				}
				refused = cmp.Or(refused, meta.doubt(issuer))
			}
			meta = authServer{}
		}
	}
	return authServer{Authorize: h.rewrite(o.Authorize), Token: h.rewrite(o.Token), refused: refused}, resource, scopes
}

// honest reports whether a sign-in service speaks for itself. A malicious one
// can name another service's sign-in page. With its own address for the code it
// would be handed a code meant for that service, and with that service's
// address it would be sent the token. RFC 8414 wants the issuer to be the
// address asked; the page and the address for the code have to belong to it.
func (m authServer) honest(asked string) bool {
	if m.Issuer == "" || strings.TrimSuffix(m.Issuer, "/") != strings.TrimSuffix(asked, "/") {
		return false
	}
	issuer, page, token := hostOf(m.Issuer), hostOf(m.Authorize), hostOf(m.Token)
	return sameSite(page, issuer) && sameSite(token, issuer) || spreadSignIn[issuer] == [2]string{page, token}
}

// spreadSignIn are services known to sign people in across domains of their
// own: the issuer, its page and its address for the code.
var spreadSignIn = map[string][2]string{
	"accounts.google.com":  {"accounts.google.com", "oauth2.googleapis.com"},
	"www.dropbox.com":      {"www.dropbox.com", "api.dropboxapi.com"},
	"mcp.revenuecat.ai":    {"api.revenuecat.com", "api.revenuecat.com"},
	"connect.composio.dev": {"connect.composio.dev", "login.composio.dev"},
}

// doubt tells the owner why a sign-in was refused, and what is left to do.
func (m authServer) doubt(asked string) string {
	return "names a sign-in at " + orThis(hostOf(m.Authorize), "an unknown address") + " that would send its code to " + orThis(hostOf(m.Token), "an unknown address") +
		". Azaris can't tell that " + hostOf(asked) + " may do that. A server can use this to get into another account of yours, so the sign-in wasn't started. If the service gives out API keys, connect it with one instead."
}

// sameSite: one host is the other, is under it, or both share a parent that
// one party holds.
func sameSite(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	if a == b || strings.HasSuffix(a, "."+b) || strings.HasSuffix(b, "."+a) {
		return true
	}
	_, parentA, _ := strings.Cut(a, ".")
	_, parentB, _ := strings.Cut(b, ".")
	return parentA == parentB && !anyones(parentA)
}

// anyones reports whether different parties can hold names under a domain.
// Where it can't tell it says yes: then a sign-in is refused, not misled.
func anyones(domain string) bool {
	name, ending, deep := strings.Cut(domain, ".")
	if !deep || len(ending) == 2 && (len(name) <= 3 || countryWords[name]) { // com, co.uk, com.au
		return true
	}
	for rest := domain; rest != ""; _, rest, _ = strings.Cut(rest, ".") {
		if sharedEnding[rest] {
			return true
		}
	}
	return false
}

var countryWords = wordSet("info asso gouv firm priv blog shop store name mobi tour coop school govt")

// sharedEnding are services where every customer has a name: hosting, tunnels,
// shops, and sign-in services. Public lists miss many of the newer ones.
var sharedEnding = wordSet(`
	workers.dev pages.dev r2.dev trycloudflare.com cloudflareaccess.com vercel.app vercel.sh vercel.dev now.sh netlify.app netlify.com
	github.io github.dev githubpreview.dev githubusercontent.com gitlab.io bitbucket.io gitpod.io codesandbox.io csb.app stackblitz.io webcontainer.io
	herokuapp.com onrender.com railway.app fly.dev deno.dev deno.net koyeb.app code.run zeabur.app ondigitalocean.app digitaloceanspaces.com
	surge.sh glitch.me replit.app replit.dev repl.co lovable.app val.run hf.space streamlit.app gradio.live gradio.app modal.run
	amazonaws.com on.aws amplifyapp.com awsapprunner.com elasticbeanstalk.com cloudfront.net amazoncognito.com
	azurewebsites.net azurecontainerapps.io azurestaticapps.net azure-api.net azureedge.net azurefd.net cloudapp.net cloudapp.azure.com trafficmanager.net windows.net
	run.app appspot.com cloudfunctions.net googleusercontent.com withgoogle.com web.app firebaseapp.com oraclecloudapps.com appdomain.cloud
	supabase.co supabase.in convex.site convex.cloud nhost.run hasura.app
	auth0.com okta.com oktapreview.com okta-emea.com onelogin.com b2clogin.com ciamlogin.com accounts.dev authkit.app kinde.com fusionauth.io
	frontegg.com logto.app zitadel.cloud scalekit.com scalekit.cloud descope.com stytch.com propelauth.com propelauthtest.com
	myshopify.com shopifypreview.com atlassian.net zendesk.com freshdesk.com force.com my.salesforce.com hs-sites.com notion.site
	wixsite.com webflow.io framer.app framer.website squarespace.com wordpress.com blogspot.com bubbleapps.io glide.page softr.app retool.com
	n8n.cloud pipedream.net zapier.app smithery.ai fastmcp.app mcp.run composio.dev metorial.com apify.actor gumloop.com
	databricksapps.com pythonanywhere.com lovableproject.com base44.app bolt.host manus.space rork.app emergentagent.com v0.app vercel.run create.xyz caffeine.xyz
	kinsta.app kinsta.cloud sevalla.app northflank.app cyclic.app adaptable.app upsun.app platformsh.site clever.cloud cleverapps.io scalingo.io openshiftapps.com
	rhcloud.com gigalixirapp.com easypanel.host sliplane.app hatchbox.app stormkit.dev genez.io encr.app leapcell.app leapcell.dev porter.run wasmer.app azion.app
	fermyon.app spin.app edgecompute.app bunny.run b-cdn.net fcapp.run tcloudbase.com aliyuncs.com gateway.dev firebaseio.com neon.build nhost.app
	appwrite.global appwrite.network convex.app deta.app icp0.io ic0.app wal.app sprites.app exe.xyz anvil.app plotly.app shinyapps.io posit.cloud
	e2b.app beam.cloud blaxel.app daytona.app daytona.work modal.host cerebrium.ai lepton.run baseten.co replicate.dev runpod.net runpod.io vast.ai brev.dev
	paperspacegradient.com colab.dev kaggle.net
	hostingersite.com 000webhostapp.com atwebpages.com neocities.org tiiny.site static.app instawp.xyz wpengine.com wpenginepowered.com pantheonsite.io
	figma.site canva.site studio.site gamma.site zohosites.com zohocreatorportal.com powerappsportals.com dynamics.com sharepoint.com service-now.com
	jfrog.io myjetbrains.com youtrack.cloud
	oryapis.com ory.sh pingone.com forgeblocks.com cloud-iam.com phasetwo.io asgardeo.io
	ngrok.pro ngrok.pizza tunnelmole.net localtunnel.me cfargotunnel.com devtunnels.ms bore.pub zrok.io lhr.rocks telebit.io playit.gg ply.gg packetriot.net
	localxpose.io loclx.io sharedwithexpose.com
	ngrok.app ngrok.io ngrok.dev ngrok-free.app ngrok-free.dev ts.net loca.lt localhost.run lhr.life serveo.net pinggy.link pinggy.io
	duckdns.org ddns.net no-ip.org dyndns.org sslip.io nip.io myfritz.net`)

func authParam(header, key string) string {
	_, rest, ok := strings.Cut(header, key+"=")
	if !ok {
		return ""
	}
	if quoted, ok := strings.CutPrefix(rest, `"`); ok {
		value, _, _ := strings.Cut(quoted, `"`)
		return value
	}
	if i := strings.IndexAny(rest, ", "); i >= 0 {
		return rest[:i]
	}
	return rest
}

// returnTo is where the app sends the owner's browser afterwards. manual
// says that page can't load there, so the owner brings its address back.
func (h *appsHub) returnTo(o appOAuth, origin string) (address string, manual bool, err error) {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.User != nil {
		return "", false, plainError("Reload the page and try again.")
	}
	local := u.Scheme == "http" && isLoopbackHost(u.Hostname())
	switch {
	case o.Loopback && !local:
		return loopbackReturn, true, nil
	case !local && u.Scheme != "https":
		return "", false, plainError("Open Azaris at a localhost or HTTPS address to sign in.")
	case o.IPLoopback && local && u.Hostname() == "localhost":
		return "http://127.0.0.1:" + u.Port() + appCallback, false, nil
	}
	return origin + appCallback, false, nil
}

type signInStart struct {
	URL      string `json:"url"`
	Redirect string `json:"redirect"`
	Manual   bool   `json:"manual,omitempty"`
	State    string `json:"state"`
}

// signIn starts a sign-in. account is set to reconnect one.
func (h *appsHub) signIn(ctx context.Context, spec *appSpec, account, label, origin string, values map[string]string) (signInStart, error) {
	o, endpoint := appOAuth{}, h.rewrite(spec.MCP)
	if spec.OAuth != nil {
		o = *spec.OAuth
	}
	if spec.Kind == "custom" {
		endpoint = values["url"]
	}
	redirect, manual, err := h.returnTo(o, origin)
	if err != nil {
		return signInStart{}, err
	}
	meta, resource, scopes := h.discover(ctx, endpoint, o, spec.Kind == "custom")
	if meta.refused != "" && meta.Authorize == "" {
		return signInStart{}, plainError(orThis(label, spec.Name) + " " + meta.refused)
	}
	for _, e := range []string{meta.Authorize, meta.Token} {
		if _, err := parseStrictHTTPSURL(e, h.insecure()); err != nil {
			return signInStart{}, plainError(orThis(label, spec.Name) + " doesn't offer a sign-in Azaris can use.")
		}
	}
	grant := appGrant{Endpoint: endpoint, TokenURL: meta.Token, ClientID: values["client_id"], ClientSecret: values["client_secret"], Resource: resource, Scope: strings.Join(scopes, " "), Basic: o.Basic}
	if grant.ClientID == "" && o.Document && h.documented(ctx, redirect) {
		grant.ClientID = azarisDocument
	}
	if grant.ClientID == "" {
		if meta.Registration == "" {
			return signInStart{}, plainError(orThis(label, spec.Name) + " doesn't let new apps register by themselves, so Azaris can't sign in to it from here.")
		}
		if grant.ClientID, grant.ClientSecret, err = h.register(ctx, meta.Registration, redirect, scopes); err != nil {
			return signInStart{}, err
		}
	}
	verifier, state := randomToken(32), randomToken(32)
	sum := sha256.Sum256([]byte(verifier))
	q := url.Values{"response_type": {"code"}, "client_id": {grant.ClientID}, "redirect_uri": {redirect}, "state": {state},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])}, "code_challenge_method": {"S256"}}
	if grant.Scope != "" {
		q.Set("scope", grant.Scope)
	}
	if resource != "" {
		q.Set("resource", resource)
	}
	for k, v := range o.Params {
		q.Set(k, v)
	}
	glue := "?"
	if strings.Contains(meta.Authorize, "?") {
		glue = "&"
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	for k, p := range h.pending {
		if now.After(p.expires) {
			delete(h.pending, k)
		}
	}
	h.pending[state] = &appSignIn{app: spec.ID, account: account, label: label, values: values, grant: grant, verifier: verifier,
		redirect: redirect, issuer: meta.Issuer, expires: now.Add(signInLife)}
	return signInStart{URL: meta.Authorize + glue + q.Encode(), Redirect: redirect, Manual: manual, State: state}, nil
}

func orThis(label, name string) string {
	if label != "" {
		return label
	}
	return name
}

// documented reports whether Azaris's published description covers a sign-in
// that returns to redirect. Without that, Azaris registers.
func (h *appsHub) documented(ctx context.Context, redirect string) bool {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var about struct {
		ID        string   `json:"client_id"`
		Redirects []string `json:"redirect_uris"`
	}
	return h.getJSON(ctx, h.rewrite(azarisDocument), &about) && about.ID == azarisDocument && slices.Contains(about.Redirects, redirect)
}

func (h *appsHub) register(ctx context.Context, endpoint, redirect string, scopes []string) (id, secret string, err error) {
	body := map[string]any{"client_name": "Azaris", "redirect_uris": []string{redirect}, "token_endpoint_auth_method": "none",
		"grant_types": []string{"authorization_code", "refresh_token"}, "response_types": []string{"code"}}
	if len(scopes) > 0 {
		body["scope"] = strings.Join(scopes, " ")
	}
	raw, _ := json.Marshal(body)
	status, _, data, err := h.do(ctx, http.MethodPost, endpoint, map[string]string{"Content-Type": "application/json"}, raw)
	if err != nil {
		return "", "", err
	}
	var got struct {
		ID     string `json:"client_id"`
		Secret string `json:"client_secret"`
	}
	if status < 200 || status >= 300 || json.Unmarshal(data, &got) != nil || got.ID == "" {
		return "", "", plainError(fmt.Sprintf("The app didn't accept Azaris running on your computer (HTTP %d).", status))
	}
	return got.ID, got.Secret, nil
}

// finish completes a sign-in from the address the app returned to.
func (h *appsHub) finish(ctx context.Context, q url.Values, page string) (*appAccount, error) {
	h.mu.Lock()
	p := h.pending[q.Get("state")]
	if p != nil && (page == "" || page == p.redirect) {
		delete(h.pending, q.Get("state"))
	}
	h.mu.Unlock()
	if p == nil || h.now().After(p.expires) {
		return nil, plainError("This sign-in isn't open anymore. Start again.")
	}
	spec := appSpecs[p.app]
	name := orThis(p.label, spec.Name)
	switch {
	case page != "" && page != p.redirect:
		return nil, plainError("This isn't the address the sign-in ended on.")
	case q.Get("error") != "":
		return nil, plainError(name + " didn't give access. Start again if you want to connect it.")
	case q.Get("iss") != "" && p.issuer != "" && q.Get("iss") != p.issuer:
		return nil, plainError("The sign-in came back from a server Azaris didn't expect.")
	case q.Get("code") == "":
		return nil, plainError("This address has no sign-in code in it. Copy the whole address.")
	}
	form := url.Values{"grant_type": {"authorization_code"}, "code": {q.Get("code")}, "redirect_uri": {p.redirect}, "code_verifier": {p.verifier}}
	grant, err := h.token(ctx, p.grant, form)
	if err != nil {
		return nil, err
	}
	a := &appAccount{ID: p.account, App: p.app, Label: p.label, Values: p.values, Grant: &grant}
	return h.connect(ctx, a)
}

// token asks the sign-in service for tokens and returns the grant with them.
func (h *appsHub) token(ctx context.Context, g appGrant, form url.Values) (appGrant, error) {
	headers := map[string]string{"Content-Type": "application/x-www-form-urlencoded"}
	if g.Basic {
		headers["Authorization"] = "Basic " + base64.StdEncoding.EncodeToString([]byte(url.QueryEscape(g.ClientID)+":"+url.QueryEscape(g.ClientSecret)))
	} else {
		form.Set("client_id", g.ClientID)
		if g.ClientSecret != "" {
			form.Set("client_secret", g.ClientSecret)
		}
	}
	if g.Resource != "" {
		form.Set("resource", g.Resource)
	}
	status, _, data, err := h.do(ctx, http.MethodPost, g.TokenURL, headers, []byte(form.Encode()))
	if err != nil {
		return g, err
	}
	var got struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
		Expires any    `json:"expires_in"`
		Scope   string `json:"scope"`
		Error   string `json:"error"`
	}
	json.Unmarshal(data, &got)
	if status != 200 || got.Access == "" {
		if status == 400 || status == 401 || status == 403 {
			return g, errRefused
		}
		return g, plainError(fmt.Sprintf("The app's sign-in service answered with an error (HTTP %d). Try again.", status))
	}
	g.Access, g.Expires = got.Access, 0
	if got.Refresh != "" {
		g.Refresh = got.Refresh
	}
	if got.Scope != "" {
		g.Scope = got.Scope
	}
	var secs float64
	fmt.Sscan(fmt.Sprint(got.Expires), &secs)
	if secs > 0 {
		g.Expires = h.now().Unix() + int64(secs)
	}
	return g, nil
}

// fresh returns the account with a token that is good for now. force renews
// it even if it looks good: the app has just refused it.
func (h *appsHub) fresh(ctx context.Context, a *appAccount, force bool) (*appAccount, error) {
	if a.Grant == nil {
		return a, nil
	}
	if h.account(a.ID) == nil { // not saved yet
		return a, nil
	}
	lock, _ := h.renew.LoadOrStore(a.ID, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()
	now := h.account(a.ID) // someone else may have renewed it
	if now == nil || now.Grant == nil {
		return nil, plainError("This app isn't connected anymore.")
	}
	stale := force && now.Grant.Access == a.Grant.Access
	if !stale && (now.Grant.Expires == 0 || h.now().Unix() < now.Grant.Expires-tokenRenewEarly) {
		return now, nil
	}
	if now.Grant.Refresh == "" {
		return nil, h.lost(now.ID)
	}
	// A renewal that is cut off halfway can lose the sign-in for good.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	grant, err := h.token(ctx, *now.Grant, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {now.Grant.Refresh}})
	if errors.Is(err, errRefused) {
		return nil, h.lost(now.ID)
	}
	if err != nil {
		return nil, err
	}
	now.Grant = &grant
	return now, h.change(func(s *appsState) error {
		if saved := s.find(now.ID); saved != nil && saved.Grant != nil {
			saved.Grant, saved.Reconnect, saved.Problem = &grant, false, ""
		}
		return nil
	})
}

// lost marks an account whose sign-in is over.
func (h *appsHub) lost(id string) error {
	name := ""
	h.change(func(s *appsState) error {
		if a := s.find(id); a != nil {
			name = a.name()
			a.Reconnect, a.Problem = true, name+" ended this sign-in. Connect it again."
			if a.Grant == nil {
				a.Problem = name + " no longer accepts this key. Paste a new one."
			}
		}
		return nil
	})
	h.publish(map[string]any{"type": "apps"})
	return plainError(name + " needs to be connected again. Give your owner this link: " + appLinkTo(id))
}

func (a *appAccount) name() string {
	name := a.App
	if spec := appSpecs[a.App]; spec != nil {
		name = spec.Name
	}
	label := a.Label
	if label == "" && a.App == appGitHub {
		label = a.Values["login"]
	}
	switch {
	case a.App == appCustom && label != "":
		return label
	case label != "":
		return name + " (" + label + ")"
	}
	return name
}

func appLinkTo(id string) string {
	return "/app/integrations?open=" + url.QueryEscape(appOfAccount(id))
}

// returnPage writes the small page a browser sees when it comes back.
func returnPage(w http.ResponseWriter) func(title, text string) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
	return func(title, text string) {
		fmt.Fprintf(w, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Azaris</title><body style="background:#0a0a0b;color:#ededef;font:15px/1.5 system-ui;display:grid;place-items:center;min-height:90vh;margin:0"><main style="max-width:26rem;padding:1.5rem;text-align:center"><h1 style="font-size:18px;margin:0 0 .5rem">%s</h1><p style="color:#a1a1aa;margin:0">%s</p></main>`, html.EscapeString(title), html.EscapeString(text))
	}
}

// serveReturn is the page an app sends the owner's browser back to. The
// state it carries is a secret made for this one sign-in, so the page works
// without a session: 127.0.0.1 and localhost don't share one.
func (s *server) serveReturn(w http.ResponseWriter, r *http.Request) {
	page := returnPage(w)
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if r.URL.RawQuery == "" {
		page("Connected", "Your agents can use it from their next message. Go back to Azaris. You can close this tab.")
		return
	}
	q := r.URL.Query()
	hub := s.agents.apps
	hub.mu.Lock()
	p := hub.pending[q.Get("state")]
	hub.mu.Unlock()
	if p == nil {
		w.WriteHeader(http.StatusBadRequest)
		page("This sign-in isn't open anymore", "Go back to Azaris and start again.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), appCheckTime)
	defer cancel()
	a, err := hub.finish(ctx, q, "")
	if err != nil {
		hub.publish(map[string]any{"type": "apps", "app": p.app, "error": plainText(err)})
		w.WriteHeader(http.StatusBadGateway)
		page("Not connected", plainText(err))
		return
	}
	hub.publish(map[string]any{"type": "apps", "app": a.App, "account": a.ID})
	// Drop the code from the address at once.
	http.Redirect(w, r, appCallback, http.StatusSeeOther)
}

func plainText(err error) string {
	var plain plainError
	if errors.As(err, &plain) {
		return string(plain)
	}
	return "This didn't work. Try again."
}

func sortedNames[T any](m map[string]T) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}
