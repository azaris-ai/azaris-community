package main

// Sign in with ChatGPT, the way OpenAI offers it to apps that run on their
// owner's computer:
// https://developers.openai.com/siwc/token-sharing-open-source
//
// The owner signs in at OpenAI in the browser, which comes back to
// /auth/callback here. OpenAI registers this copy of Azaris under an ID of its
// own the first time. The session is this server's alone: it is sealed on the
// disk, renewed in one place, and no agent ever holds it. Agents reach the
// plan through chatgpt_relay.go.

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/mail"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	chatgptID       = "chatgpt"
	chatgptCallback = "/auth/callback"
	chatgptSaved    = "chatgpt.json" // under the state folder
	chatgptAPI      = "https://api.openai.com/v1"
	chatgptIssuer   = "https://auth.openai.com"
	chatgptNew      = "dynamic_agent_client" // asks OpenAI to register this copy
	chatgptScope    = "chatgpt.tokens.use.direct"
	chatgptUsage    = "https://chatgpt.com/settings/usage"
	chatgptTryLife  = 15 * time.Minute
	chatgptEarly    = 5 * time.Minute    // renewed this long before it ends
	chatgptIdle     = 7 * 24 * time.Hour // renewed when unused, long before the 30 days are over

	msgChatGPTAgain = "OpenAI ended this sign-in. Sign in to ChatGPT again."
	msgChatGPTOpen  = "This sign-in isn't open anymore. Start again."
)

// chatgptProvider is what an agent on a ChatGPT plan runs on: this server's
// relay, through the provider in chatgpt_plugin.py. It has no KeyEnv, since
// its key isn't the owner's.
var chatgptProvider = managedProvider{ID: chatgptID, Name: "ChatGPT plan", Hermes: "azaris-chatgpt", Model: "gpt-6.1-sol"}

var errChatGPTEnded = errors.New("your ChatGPT sign-in has expired")

// chatgptSession is what is kept. Host and Client outlast a sign-out, so the
// next sign-in doesn't register another app at OpenAI.
type chatgptSession struct {
	Host    string `json:"host"` // this installation, made once
	Client  string `json:"client,omitempty"`
	Subject string `json:"subject,omitempty"`
	Email   string `json:"email,omitempty"`
	Access  string `json:"access,omitempty"`
	Refresh string `json:"refresh,omitempty"`
	Expires int64  `json:"expires,omitempty"` // Unix seconds, of Access
	Renewed int64  `json:"renewed,omitempty"`
	Ended   bool   `json:"ended,omitempty"` // OpenAI takes neither token any more
}

type chatgptTry struct {
	state, nonce, verifier, redirect, client, subject string
	link                                              string
	until                                             time.Time
	busy                                              bool // the browser came back
}

type chatgptLogin struct {
	path string // "" makes the feature unavailable
	ctx  context.Context

	issuer, api string // fixed; tests swap them
	client      *http.Client
	retry       time.Duration // the first wait when OpenAI can't be told of a sign-out

	onChange func(connected bool) // may run while a renewal is held, so it asks for no token
	leave    func() error         // moves every agent off the plan before it is signed out

	opMu sync.Mutex // one sign-out or finished sign-in at a time

	mu      sync.Mutex // guards the fields below
	now     chatgptSession
	unsaved bool // the disk took no change
	try     *chatgptTry
	lastErr string // for the owner

	renewMu sync.Mutex // a refresh token works once, so one renewal at a time
	models  chatgptModels
}

func newChatGPTLogin(ctx context.Context, path string) *chatgptLogin {
	c := &chatgptLogin{path: path, ctx: ctx, issuer: chatgptIssuer, api: chatgptAPI, client: chatgptHTTP, retry: 500 * time.Millisecond}
	if path == "" {
		return c
	}
	raw, err := readSecret(path)
	if err == nil {
		err = json.Unmarshal(raw, &c.now)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Printf("chatgpt: the saved sign-in can't be read (%T)", err)
	}
	return c
}

// No total time limit: a reply streams for as long as it takes.
var chatgptHTTP = &http.Client{
	Transport: &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 10 * time.Minute,
		IdleConnTimeout:       90 * time.Second,
		MaxIdleConnsPerHost:   8,
	},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (c *chatgptLogin) available() bool { return c != nil && c.path != "" }

func (c *chatgptLogin) session() chatgptSession {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

// Connected stays true for a sign-in that ended: the owner renews it, and the
// agents that use it wait for that.
func (c *chatgptLogin) Connected() bool { return c.available() && c.session().Refresh != "" }

func (c *chatgptLogin) account() planAccount {
	now := c.session()
	if now.Refresh == "" {
		return planAccount{}
	}
	return planAccount{Account: now.Email, Expired: now.Ended}
}

// saveLocked writes the session. Caller holds mu. The one in memory counts
// when the disk is full, and keep tries again.
func (c *chatgptLogin) saveLocked() {
	raw, _ := json.Marshal(c.now)
	err := writeSecret(c.path, raw)
	if err != nil && !c.unsaved {
		log.Printf("chatgpt: could not save the sign-in, and a restart would end it: %v", err)
	}
	c.unsaved = err != nil
}

// --- signing in ---

// start gives the address where the owner signs in. again renews a sign-in,
// other is for a different ChatGPT account.
func (c *chatgptLogin) start(host string, again, other bool) (int, string) {
	if c.ctx.Err() != nil {
		return 503, "Azaris is closing."
	}
	_, port, _ := net.SplitHostPort(host)
	if port == "" {
		port = "80"
	}
	redirect := "http://127.0.0.1:" + port + chatgptCallback
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.now.Refresh != "" && !c.now.Ended && !again && !other {
		return 0, ""
	}
	if c.now.Host == "" {
		c.now.Host = "urn:uuid:" + newUUID()
		c.saveLocked()
	}
	t := &chatgptTry{state: randomToken(32), nonce: randomToken(32), verifier: randomToken(48), redirect: redirect, until: time.Now().Add(chatgptTryLife)}
	sum := sha256.Sum256([]byte(t.verifier))
	q := url.Values{
		"response_type": {"code"}, "redirect_uri": {redirect}, "resource": {chatgptAPI},
		"scope":             {"openid profile email offline_access resource.invoke " + chatgptScope},
		"ext_agent_host_id": {c.now.Host}, "state": {t.state}, "nonce": {t.nonce},
		"code_challenge_method": {"S256"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])},
	}
	if c.now.Client != "" && !other {
		t.client, t.subject = c.now.Client, c.now.Subject
		q.Set("client_id", t.client)
		if c.now.Email != "" {
			q.Set("login_hint", c.now.Email)
		}
	} else {
		q.Set("client_id", chatgptNew)
		q.Set("agent_name_hint", "Azaris")
	}
	t.link = c.issuer + "/api/accounts/authorize?" + q.Encode()
	c.try, c.lastErr = t, ""
	return 0, ""
}

func (c *chatgptLogin) cancel() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.try, c.lastErr = nil, ""
}

// finish takes what OpenAI sent the browser back with. state is a secret made
// for this one sign-in, and works once.
func (c *chatgptLogin) finish(q url.Values) error {
	c.mu.Lock()
	t := c.try
	if t == nil || t.busy || time.Now().After(t.until) || subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(t.state)) != 1 {
		c.mu.Unlock()
		return plainError(msgChatGPTOpen)
	}
	t.busy = true
	c.mu.Unlock()

	// It goes on when the browser tab is closed.
	ctx, cancel := context.WithTimeout(c.ctx, time.Minute)
	defer cancel()
	fresh, err := c.exchange(ctx, t, q)
	c.opMu.Lock()
	defer c.opMu.Unlock()
	c.mu.Lock()
	if c.try != t {
		c.mu.Unlock()
		if err == nil {
			go c.revoke(fresh)
		}
		return plainError(msgChatGPTOpen)
	}
	c.try = nil
	if err != nil {
		c.lastErr = plainText(err)
		c.mu.Unlock()
		return err
	}
	c.mu.Unlock()

	c.renewMu.Lock() // the old session is not being renewed while it goes
	c.mu.Lock()
	old := c.now
	fresh.Host = old.Host
	c.now, c.lastErr = fresh, ""
	c.saveLocked()
	c.mu.Unlock()
	c.renewMu.Unlock()
	c.models.forget()
	if old.Refresh != "" && !old.Ended && old.Client != fresh.Client {
		go c.revoke(old)
	}
	if c.onChange != nil {
		c.onChange(true)
	}
	return nil
}

var clientIDOK = func(id string) bool {
	return len(id) > 0 && len(id) <= 200 && id != chatgptNew && strings.IndexFunc(id, func(r rune) bool { return r <= ' ' || r > '~' }) < 0
}

func (c *chatgptLogin) exchange(ctx context.Context, t *chatgptTry, q url.Values) (s chatgptSession, err error) {
	switch code := q.Get("error"); code {
	case "":
	case "access_denied":
		return s, plainError("You didn't allow Azaris to use your ChatGPT plan, so nothing changed.")
	default:
		return s, plainError("OpenAI didn't finish the sign-in. Try again.")
	}
	client := q.Get("client_id")
	if t.client != "" { // a returning sign-in may leave it out, and can't change it
		if client != "" && client != t.client {
			return s, plainError("OpenAI answered for another app. Try again.")
		}
		client = t.client
	}
	code := q.Get("code")
	if !clientIDOK(client) || code == "" || len(code) > 4096 {
		return s, plainError("OpenAI didn't finish the sign-in. Try again.")
	}
	got, err := c.askToken(ctx, url.Values{"grant_type": {"authorization_code"}, "client_id": {client}, "code": {code},
		"code_verifier": {t.verifier}, "redirect_uri": {t.redirect}, "resource": {chatgptAPI}})
	if err != nil {
		var refused tokenRefused
		if errors.As(err, &refused) {
			log.Printf("chatgpt: the sign-in was refused (%s)", refused)
			return s, plainError("OpenAI didn't accept the sign-in. Try again.")
		}
		return s, plainError("Couldn't reach OpenAI. Check this computer's internet connection, then try again.")
	}
	who, err := c.checkID(ctx, got.ID, client, t.nonce)
	if err != nil {
		log.Printf("chatgpt: the sign-in could not be verified: %v", err)
		return s, plainError("Couldn't verify the sign-in with OpenAI. Check that this computer's clock is right, then try again.")
	}
	s = got.session(client)
	s.Subject, s.Email = who.Subject, who.Email
	switch {
	case !slices.Contains(strings.Fields(got.Scope), chatgptScope):
		err = plainError("ChatGPT didn't allow Azaris to use your plan. Sign in again and allow it, or use an API key.")
	case t.subject != "" && t.subject != who.Subject:
		err = plainError("That is another ChatGPT account. Choose “Use a different account” to switch to it.")
	case s.Refresh == "" || s.Access == "":
		err = plainError("OpenAI didn't finish the sign-in. Try again.")
	}
	if err != nil && s.Refresh != "" {
		go c.revoke(s)
	}
	return s, err
}

type tokenAnswer struct {
	Access  string `json:"access_token"`
	Refresh string `json:"refresh_token"`
	ID      string `json:"id_token"`
	Scope   string `json:"scope"`
	Lasts   int64  `json:"expires_in"`
}

func (a tokenAnswer) session(client string) chatgptSession {
	now := time.Now().Unix()
	return chatgptSession{Client: client, Access: a.Access, Refresh: a.Refresh, Expires: now + min(max(a.Lasts, 60), 24*3600), Renewed: now}
}

// tokenRefused is the code OpenAI turned a request down with. Anything else
// that goes wrong is trouble that may pass.
type tokenRefused string

func (e tokenRefused) Error() string { return string(e) }

func (c *chatgptLogin) askToken(ctx context.Context, form url.Values) (got tokenAnswer, err error) {
	resp, err := c.post(ctx, "/api/accounts/oauth/token", form)
	if err != nil {
		return got, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return got, err
	}
	if resp.StatusCode == 200 {
		if json.Unmarshal(raw, &got) != nil || got.Access == "" {
			return got, errors.New("unexpected answer")
		}
		return got, nil
	}
	// {"error":"invalid_grant"} or {"error":{"code":"refresh_token_expired"}}
	var said struct {
		Error json.RawMessage `json:"error"`
		Code  string          `json:"code"`
	}
	_ = json.Unmarshal(raw, &said)
	var code string
	if json.Unmarshal(said.Error, &code) != nil {
		var more struct{ Code, Type string }
		_ = json.Unmarshal(said.Error, &more)
		code = more.Code
		if code == "" {
			code = more.Type
		}
	}
	if code == "" {
		code = said.Code
	}
	if resp.StatusCode < 500 && resp.StatusCode != 429 && resp.StatusCode != 408 && plainCode(code) {
		return got, tokenRefused(code)
	}
	return got, fmt.Errorf("status %d", resp.StatusCode)
}

func plainCode(code string) bool {
	return code != "" && len(code) < 80 && strings.Trim(code, "abcdefghijklmnopqrstuvwxyz0123456789_") == ""
}

func (c *chatgptLogin) post(ctx context.Context, path string, form url.Values) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "POST", c.issuer+path, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Azaris")
	return c.client.Do(req)
}

type chatgptWho struct {
	Issuer  string          `json:"iss"`
	Aud     json.RawMessage `json:"aud"`
	Expires int64           `json:"exp"`
	Nonce   string          `json:"nonce"`
	Subject string          `json:"sub"`
	Email   string          `json:"email"`
}

// checkID verifies who signed in: OpenAI's signature, for this app, now, and
// for this very sign-in.
func (c *chatgptLogin) checkID(ctx context.Context, token, client, nonce string) (who chatgptWho, err error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return who, errors.New("no ID token")
	}
	part := func(i int) []byte { raw, _ := base64.RawURLEncoding.DecodeString(parts[i]); return raw }
	var head struct{ Alg, Kid string }
	if json.Unmarshal(part(0), &head) != nil || head.Alg != "RS256" {
		return who, errors.New("unexpected ID token")
	}
	key, err := c.signingKey(ctx, head.Kid)
	if err != nil {
		return who, err
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if rsa.VerifyPKCS1v15(key, crypto.SHA256, sum[:], part(2)) != nil {
		return who, errors.New("bad signature")
	}
	if json.Unmarshal(part(1), &who) != nil {
		return who, errors.New("unexpected ID token")
	}
	var one string
	var several []string
	if json.Unmarshal(who.Aud, &one) == nil {
		several = []string{one}
	} else {
		_ = json.Unmarshal(who.Aud, &several)
	}
	switch {
	case who.Issuer != c.issuer:
		return who, errors.New("another issuer")
	case !slices.Contains(several, client):
		return who, errors.New("for another app")
	case time.Now().Unix() > who.Expires+60:
		return who, errors.New("expired")
	case subtle.ConstantTimeCompare([]byte(who.Nonce), []byte(nonce)) != 1:
		return who, errors.New("for another sign-in")
	case who.Subject == "":
		return who, errors.New("no account")
	}
	if at, err := mail.ParseAddress(who.Email); err == nil && len(who.Email) <= 254 {
		who.Email = at.Address
	} else {
		who.Email = ""
	}
	return who, nil
}

func (c *chatgptLogin) signingKey(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", c.issuer+"/.well-known/jwks.json", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Azaris")
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var set struct {
		Keys []struct{ Kty, Kid, N, E string }
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&set); err != nil || resp.StatusCode != 200 {
		return nil, fmt.Errorf("signing keys: status %d", resp.StatusCode)
	}
	for _, k := range set.Keys {
		n, errN := base64.RawURLEncoding.DecodeString(k.N)
		e, errE := base64.RawURLEncoding.DecodeString(k.E)
		if k.Kty != "RSA" || k.Kid != kid || errN != nil || errE != nil || len(n) < 256 || len(e) == 0 || len(e) > 4 {
			continue
		}
		return &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}, nil
	}
	return nil, errors.New("unknown signing key")
}

// --- keeping the session ---

// These mean that the owner has to sign in again. Everything else may pass.
var chatgptOver = []string{"invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"}

// token gives an access token that works for a while. refused is one that
// OpenAI just turned down, so it is replaced before its time.
func (c *chatgptLogin) token(ctx context.Context, refused string) (string, error) {
	good := func() (string, bool) {
		now := c.session()
		return now.Access, now.Access != "" && now.Access != refused && !now.Ended && time.Until(time.Unix(now.Expires, 0)) > chatgptEarly
	}
	if access, ok := good(); ok {
		return access, nil
	}
	c.renewMu.Lock()
	defer c.renewMu.Unlock()
	if access, ok := good(); ok { // somebody else renewed it
		return access, nil
	}
	now := c.session()
	if now.Refresh == "" || now.Ended {
		return "", errChatGPTEnded
	}
	err := c.renew(now)
	if errors.Is(err, errChatGPTEnded) {
		return "", err
	}
	if err != nil {
		if now.Access != refused && time.Until(time.Unix(now.Expires, 0)) > 10*time.Second {
			return now.Access, nil
		}
		return "", err
	}
	return c.session().Access, ctx.Err()
}

// renew trades the refresh token for the next pair. Caller holds renewMu. It
// doesn't stop when whoever asked goes away: the old one is used up then.
func (c *chatgptLogin) renew(now chatgptSession) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(c.ctx), 20*time.Second)
	defer cancel()
	got, err := c.askToken(ctx, url.Values{"grant_type": {"refresh_token"}, "client_id": {now.Client}, "refresh_token": {now.Refresh}, "resource": {chatgptAPI}})
	var refused tokenRefused
	over := errors.As(err, &refused) && slices.Contains(chatgptOver, string(refused))
	if err != nil && !over {
		return fmt.Errorf("couldn't renew the ChatGPT sign-in: %w", err)
	}
	c.mu.Lock()
	if c.now.Refresh != now.Refresh { // signed out, or in as somebody else
		c.mu.Unlock()
		return errChatGPTEnded
	}
	if over {
		c.now.Ended, c.now.Access = true, ""
	} else {
		next := got.session(now.Client)
		c.now.Access, c.now.Expires, c.now.Renewed = next.Access, next.Expires, next.Renewed
		if next.Refresh != "" {
			c.now.Refresh = next.Refresh
		}
	}
	c.saveLocked()
	c.mu.Unlock()
	if over {
		log.Printf("chatgpt: the sign-in has ended (%s)", refused)
		if c.onChange != nil {
			c.onChange(false)
		}
		return errChatGPTEnded
	}
	return nil
}

// keep renews a session nobody uses, so a month away doesn't end it.
func (c *chatgptLogin) keep() {
	for pause(c.ctx, time.Minute) {
		c.mu.Lock()
		if c.unsaved {
			c.saveLocked()
		}
		now := c.now
		c.mu.Unlock()
		if now.Refresh != "" && !now.Ended && time.Since(time.Unix(now.Renewed, 0)) > chatgptIdle {
			c.renewMu.Lock()
			if again := c.session(); again.Refresh == now.Refresh {
				_ = c.renew(again)
			}
			c.renewMu.Unlock()
		}
	}
}

// disconnect signs out here and at OpenAI. No agent runs on it any more.
func (c *chatgptLogin) disconnect() string {
	c.opMu.Lock()
	defer c.opMu.Unlock()
	c.renewMu.Lock()
	defer c.renewMu.Unlock()
	now := c.session()
	c.mu.Lock()
	c.try, c.lastErr = nil, ""
	c.mu.Unlock()
	if now.Refresh == "" {
		return ""
	}
	told := now.Ended || c.revoke(now)
	c.mu.Lock()
	c.now = chatgptSession{Host: now.Host, Client: now.Client, Subject: now.Subject, Email: now.Email}
	c.saveLocked()
	c.mu.Unlock()
	c.models.forget()
	if c.onChange != nil {
		c.onChange(false)
	}
	if !told {
		return "Signed out here, but OpenAI couldn't be told. To end it there too, disconnect Azaris in ChatGPT’s settings."
	}
	return ""
}

// revoke ends a session at OpenAI, and says whether that is certain.
func (c *chatgptLogin) revoke(s chatgptSession) bool {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(c.ctx), 15*time.Second)
	defer cancel()
	for wait := c.retry; ; wait *= 3 {
		resp, err := c.post(ctx, "/api/accounts/oauth/revoke", url.Values{"token": {s.Refresh}, "token_type_hint": {"refresh_token"}, "client_id": {s.Client}})
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == 200 {
				return true
			}
			if resp.StatusCode < 500 && resp.StatusCode != 429 {
				return false
			}
		}
		if wait > 10*c.retry || !pause(ctx, wait) {
			return false
		}
	}
}

// --- what the app shows ---

type chatgptStatus struct {
	Available bool   `json:"available"`
	Connected bool   `json:"connected"`
	State     string `json:"state"` // idle | pending | connected | error
	URL       string `json:"url,omitempty"`
	Message   string `json:"message,omitempty"`
	// Known is the account it was signed in to before.
	Known string `json:"known,omitempty"`
	planAccount
}

func (c *chatgptLogin) status() chatgptStatus {
	if !c.available() {
		return chatgptStatus{State: "idle", Message: "ChatGPT sign-in is available only for agents running in Live mode."}
	}
	st := chatgptStatus{Available: true, Connected: c.Connected(), State: "idle", planAccount: c.account()}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.try != nil && !c.try.busy && time.Now().After(c.try.until) {
		c.try, c.lastErr = nil, "The sign-in timed out. Start again when you're ready."
	}
	st.Known = c.now.Email
	switch {
	case c.try != nil:
		st.State, st.URL = "pending", c.try.link
	case c.lastErr != "":
		st.State, st.Message = "error", c.lastErr
	case st.Connected:
		st.State = "connected"
		if st.Expired {
			st.Message = msgChatGPTAgain
		}
	}
	return st
}

// ServeHTTP handles GET and POST /api/subscriptions/chatgpt.
func (c *chatgptLogin) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, 200, c.status())
		return
	}
	var req struct {
		Action string `json:"action"`
		Again  bool   `json:"again"` // renew it while it is in use
		Other  bool   `json:"other"` // with a different ChatGPT account
		// Address is where the browser ended up, from an owner whose browser
		// runs on another computer than Azaris.
		Address string `json:"address"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF {
		writeError(w, 400, "Invalid sign-in request.")
		return
	}
	if !c.available() {
		writeJSON(w, 409, c.status())
		return
	}
	said := ""
	switch req.Action {
	case "start":
		if code, message := c.start(r.Host, req.Again, req.Other); code != 0 {
			writeError(w, code, message)
			return
		}
	case "cancel":
		c.cancel()
	case "finish":
		u, err := url.Parse(strings.TrimSpace(req.Address))
		if err != nil || u.Path != chatgptCallback || u.Query().Get("state") == "" {
			writeError(w, 400, "Paste the whole address. It starts with http://127.0.0.1 and has “/auth/callback” in it.")
			return
		}
		if err := c.finish(u.Query()); err != nil {
			writeError(w, 409, plainText(err))
			return
		}
	case "disconnect":
		if c.leave != nil {
			if err := c.leave(); err != nil {
				writeError(w, 500, err.Error())
				return
			}
		}
		said = c.disconnect()
	default:
		writeError(w, 400, "action must be start, cancel, finish or disconnect.")
		return
	}
	st := c.status()
	if said != "" {
		st.Message = said
	}
	writeJSON(w, 200, st)
}

// serveChatGPTReturn is the page OpenAI sends the owner's browser back to. It
// works without a session here: the sign-in may have been opened from the
// desktop app or from "localhost", which has other cookies.
func (s *server) serveChatGPTReturn(w http.ResponseWriter, r *http.Request) {
	page := returnPage(w)
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if r.URL.RawQuery == "" {
		page("Signed in to ChatGPT", "Your agents can use your plan now. Go back to Azaris. You can close this tab.")
		return
	}
	m, ok := s.backend.(*managedRuntime)
	if !ok || m.plans == nil {
		http.NotFound(w, r)
		return
	}
	if err := m.plans.chatgpt.finish(r.URL.Query()); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		page("Not signed in", plainText(err)+" Go back to Azaris to go on.")
		return
	}
	// Drop the code from the address at once.
	http.Redirect(w, r, chatgptCallback, http.StatusSeeOther)
}
