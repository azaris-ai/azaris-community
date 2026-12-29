//go:build unix

package main

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

var testSigner = sync.OnceValue(func() *rsa.PrivateKey {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		panic(err)
	}
	return key
})

// fakeOpenAI answers as OpenAI's sign-in and API do.
type fakeOpenAI struct {
	*httptest.Server
	mu      sync.Mutex
	claims  map[string]any // over the usual ones of the next ID token
	scope   string
	refresh int               // how many tokens it gave out; the last ones work
	refuse  string            // the error of the next renewals
	down    bool              // nothing but 503
	revoked []string          //
	forms   []url.Values      // what the token endpoint was asked
	bodies  []map[string]any  // what the model was asked
	reply   http.HandlerFunc  // instead of the usual answer
	signer  *rsa.PrivateKey   //
	nonces  map[string]string // by code
}

func newFakeOpenAI(t *testing.T) *fakeOpenAI {
	f := &fakeOpenAI{scope: "openid email offline_access resource.invoke " + chatgptScope, signer: testSigner(), nonces: map[string]string{}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/jwks.json", func(w http.ResponseWriter, r *http.Request) {
		pub := testSigner().PublicKey
		writeJSON(w, 200, map[string]any{"keys": []any{map[string]string{"kty": "RSA", "kid": "k1", "alg": "RS256",
			"n": base64.RawURLEncoding.EncodeToString(pub.N.Bytes()), "e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(pub.E)).Bytes())}}})
	})
	mux.HandleFunc("POST /api/accounts/oauth/token", func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		f.mu.Lock()
		defer f.mu.Unlock()
		f.forms = append(f.forms, r.PostForm)
		if f.down {
			w.WriteHeader(503)
			return
		}
		if r.PostForm.Get("grant_type") == "refresh_token" && (f.refuse != "" || r.PostForm.Get("refresh_token") != fmt.Sprint("refresh-", f.refresh)) {
			code := f.refuse
			if code == "" {
				code = "refresh_token_reused"
			}
			writeJSON(w, 400, map[string]any{"error": map[string]string{"code": code}})
			return
		}
		f.refresh++
		answer := map[string]any{"access_token": fmt.Sprint("access-", f.refresh), "refresh_token": fmt.Sprint("refresh-", f.refresh), "expires_in": 3600, "scope": f.scope}
		if code := r.PostForm.Get("code"); code != "" {
			claims := map[string]any{"iss": f.URL, "aud": r.PostForm.Get("client_id"), "exp": time.Now().Add(time.Hour).Unix(), "nonce": f.nonces[code], "sub": "user-1", "email": "dana@example.com"}
			for k, v := range f.claims {
				claims[k] = v
			}
			answer["id_token"] = f.sign(claims)
		}
		writeJSON(w, 200, answer)
	})
	mux.HandleFunc("POST /api/accounts/oauth/revoke", func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.down {
			w.WriteHeader(503)
			return
		}
		f.revoked = append(f.revoked, r.PostForm.Get("client_id")+" "+r.PostForm.Get("token"))
	})
	allowed := func(r *http.Request) bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return r.Header.Get("Authorization") == fmt.Sprint("Bearer access-", f.refresh)
	}
	mux.HandleFunc("GET /v1/models", func(w http.ResponseWriter, r *http.Request) {
		if !allowed(r) {
			w.WriteHeader(401)
			return
		}
		io.WriteString(w, `{"models":[{"slug":"gpt-6.2-sol","visibility":"list","context_window":500000,"supported_reasoning_levels":[{"effort":"low"},{"effort":"max"},{"effort":"ultra"}],"service_tiers":[{"id":"priority"}]},
			{"slug":"gpt-6-sol","visibility":"list","context_window":272000,"supported_reasoning_levels":[{"effort":"low"}]},{"slug":"gpt-reserve","visibility":"hide"}]}`)
	})
	mux.HandleFunc("POST /v1/responses", func(w http.ResponseWriter, r *http.Request) {
		if !allowed(r) {
			writeJSON(w, 401, map[string]string{"detail": "Unauthorized"})
			return
		}
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		f.bodies = append(f.bodies, body)
		reply := f.reply
		f.mu.Unlock()
		if reply != nil {
			reply(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n")
	})
	f.Server = httptest.NewServer(mux)
	t.Cleanup(f.Close)
	return f
}

func (f *fakeOpenAI) sign(claims map[string]any) string {
	part := func(v any) string { raw, _ := json.Marshal(v); return base64.RawURLEncoding.EncodeToString(raw) }
	text := part(map[string]string{"alg": "RS256", "kid": "k1"}) + "." + part(claims)
	sum := sha256.Sum256([]byte(text))
	sig, _ := rsa.SignPKCS1v15(rand.Reader, f.signer, crypto.SHA256, sum[:])
	return text + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func (f *fakeOpenAI) serves(c *chatgptLogin) { c.issuer, c.api = f.URL, f.URL+"/v1" }

// allow is the owner saying yes at OpenAI: the address the browser goes to.
func (f *fakeOpenAI) allow(t *testing.T, link, client string) string {
	t.Helper()
	u, err := url.Parse(link)
	if err != nil || !strings.HasPrefix(link, f.URL+"/api/accounts/authorize?") {
		t.Fatal(link, err)
	}
	q := u.Query()
	code := randomToken(8)
	f.mu.Lock()
	f.nonces[code] = q.Get("nonce")
	f.mu.Unlock()
	back := url.Values{"code": {code}, "state": {q.Get("state")}}
	if client != "" {
		back.Set("client_id", client)
	}
	return q.Get("redirect_uri") + "?" + back.Encode()
}

func newTestChatGPT(t *testing.T) (*chatgptLogin, *fakeOpenAI) {
	f := newFakeOpenAI(t)
	c := newChatGPTLogin(t.Context(), filepath.Join(t.TempDir(), chatgptSaved))
	f.serves(c)
	return c, f
}

func chatgptDo(t *testing.T, c *chatgptLogin, body string) (int, chatgptStatus, string) {
	t.Helper()
	r := httptest.NewRequest("GET", "http://localhost:3212/api/subscriptions/chatgpt", nil)
	if body != "" {
		r = httptest.NewRequest("POST", "http://localhost:3212/api/subscriptions/chatgpt", strings.NewReader(body))
	}
	w := httptest.NewRecorder()
	c.ServeHTTP(w, r)
	var st chatgptStatus
	json.Unmarshal(w.Body.Bytes(), &st)
	return w.Code, st, w.Body.String()
}

// signedIn gives an account a ChatGPT plan at a fake OpenAI.
func signedIn(t *testing.T, plans *planSessions) *fakeOpenAI {
	t.Helper()
	f := newFakeOpenAI(t)
	f.serves(plans.chatgpt)
	f.refresh = 1
	plans.chatgpt.mu.Lock()
	defer plans.chatgpt.mu.Unlock()
	plans.chatgpt.now = chatgptSession{Host: "urn:uuid:x", Client: "oaiapp_1", Subject: "user-1", Email: "dana@example.com",
		Access: "access-1", Refresh: "refresh-1", Expires: time.Now().Add(time.Hour).Unix(), Renewed: time.Now().Unix()}
	plans.chatgpt.saveLocked()
	return f
}

func TestChatGPTSignIn(t *testing.T) {
	c, f := newTestChatGPT(t)
	changes := make(chan bool, 9)
	c.onChange = func(on bool) { changes <- on }
	if _, st, _ := chatgptDo(t, c, ""); !st.Available || st.Connected || st.State != "idle" {
		t.Fatalf("%+v", st)
	}
	_, st, _ := chatgptDo(t, c, `{"action":"start"}`)
	u, _ := url.Parse(st.URL)
	q := u.Query()
	if st.State != "pending" || q.Get("client_id") != chatgptNew || q.Get("agent_name_hint") != "Azaris" || q.Get("redirect_uri") != "http://127.0.0.1:3212/auth/callback" ||
		q.Get("resource") != chatgptAPI || q.Get("code_challenge_method") != "S256" || !strings.HasPrefix(q.Get("ext_agent_host_id"), "urn:uuid:") ||
		!strings.Contains(q.Get("scope"), chatgptScope) || !strings.Contains(q.Get("scope"), "offline_access") {
		t.Fatalf("%+v", st)
	}
	// Only OpenAI's own return, once, finishes it.
	back, _ := url.Parse(f.allow(t, st.URL, "oaiapp_1"))
	forged := back.Query()
	forged.Set("state", "x")
	if err := c.finish(forged); err == nil || c.Connected() {
		t.Fatal("a forged return signed in")
	}
	code, st, body := chatgptDo(t, c, `{"action":"finish","address":"`+back.String()+`"}`)
	if code != 200 || st.State != "connected" || st.Account != "dana@example.com" || st.URL != "" || !<-changes {
		t.Fatalf("%d %s", code, body)
	}
	for _, secret := range []string{"access-", "refresh-", "user-1", "oaiapp"} {
		if strings.Contains(body, secret) {
			t.Fatal("the answer holds", secret)
		}
	}
	form := f.forms[0]
	sum := sha256.Sum256([]byte(form.Get("code_verifier")))
	if form.Get("client_id") != "oaiapp_1" || form.Get("redirect_uri") != q.Get("redirect_uri") || base64.RawURLEncoding.EncodeToString(sum[:]) != q.Get("code_challenge") {
		t.Fatal(form)
	}
	if code, _, _ := chatgptDo(t, c, `{"action":"finish","address":"`+back.String()+`"}`); code != 409 || !c.Connected() {
		t.Fatal("a return worked twice", code)
	}
	if _, st, _ := chatgptDo(t, c, `{"action":"start"}`); st.State != "connected" {
		t.Fatalf("%+v", st)
	}

	// A restart keeps it, and the same installation renews the same app.
	host := q.Get("ext_agent_host_id")
	c = newChatGPTLogin(t.Context(), c.path)
	f.serves(c)
	_, st, _ = chatgptDo(t, c, `{"action":"start","again":true}`)
	u, _ = url.Parse(st.URL)
	if q = u.Query(); !st.Connected || q.Get("client_id") != "oaiapp_1" || q.Get("ext_agent_host_id") != host || q.Get("login_hint") != "dana@example.com" || q.Get("agent_name_hint") != "" {
		t.Fatalf("%+v", st)
	}
	back, _ = url.Parse(f.allow(t, st.URL, "oaiapp_2"))
	if err := c.finish(back.Query()); err == nil || c.session().Client != "oaiapp_1" {
		t.Fatal("another app took over", err)
	}
	f.claims = map[string]any{"sub": "user-2", "email": "someone@example.com"}
	_, st, _ = chatgptDo(t, c, `{"action":"start","again":true}`)
	back, _ = url.Parse(f.allow(t, st.URL, ""))
	if err := c.finish(back.Query()); err == nil || c.session().Subject != "user-1" {
		t.Fatal("another account took over", err)
	}
	// Unless that is what they want. The old session ends at OpenAI then.
	_, st, _ = chatgptDo(t, c, `{"action":"start","other":true}`)
	back, _ = url.Parse(f.allow(t, st.URL, "oaiapp_2"))
	before := c.session().Refresh
	if err := c.finish(back.Query()); err != nil || c.account().Account != "someone@example.com" {
		t.Fatal(err)
	}
	eventually(t, "the old session is revoked", func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return strings.Contains(strings.Join(f.revoked, "\n"), "oaiapp_1 "+before)
	})

	// Signing out ends it there too, and keeps what the next sign-in needs.
	before = c.session().Refresh
	if code, st, body := chatgptDo(t, c, `{"action":"disconnect"}`); code != 200 || st.Connected || st.Message != "" || st.Known != "someone@example.com" {
		t.Fatal(code, body)
	}
	if last := f.revoked[len(f.revoked)-1]; last != "oaiapp_2 "+before {
		t.Fatal(last)
	}
	if now := c.session(); now.Client != "oaiapp_2" || now.Host != host || now.Access != "" || now.Refresh != "" {
		t.Fatalf("%+v", now)
	}
	if raw, _ := os.ReadFile(c.path); strings.Contains(string(raw), "refresh-") {
		t.Fatalf("%s", raw)
	}
}

func TestChatGPTSignInIsVerified(t *testing.T) {
	stranger, _ := rsa.GenerateKey(rand.Reader, 2048)
	for name, change := range map[string]func(*fakeOpenAI){
		"signature": func(f *fakeOpenAI) { f.signer = stranger },
		"issuer":    func(f *fakeOpenAI) { f.claims = map[string]any{"iss": "https://elsewhere.test"} },
		"audience":  func(f *fakeOpenAI) { f.claims = map[string]any{"aud": []string{"oaiapp_9"}} },
		"nonce":     func(f *fakeOpenAI) { f.claims = map[string]any{"nonce": "old"} },
		"expiry":    func(f *fakeOpenAI) { f.claims = map[string]any{"exp": time.Now().Add(-time.Hour).Unix()} },
		"plan":      func(f *fakeOpenAI) { f.scope = "openid email" },
		"down":      func(f *fakeOpenAI) { f.down = true },
	} {
		c, f := newTestChatGPT(t)
		change(f)
		_, st, _ := chatgptDo(t, c, `{"action":"start"}`)
		back, _ := url.Parse(f.allow(t, st.URL, "oaiapp_1"))
		if err := c.finish(back.Query()); err == nil || c.Connected() {
			t.Errorf("%s: signed in", name)
		}
		if _, st, _ := chatgptDo(t, c, ""); st.State != "error" || st.Message == "" {
			t.Errorf("%s: %+v", name, st)
		}
		if _, st, _ := chatgptDo(t, c, `{"action":"cancel"}`); st.State != "idle" {
			t.Errorf("%s: %+v", name, st)
		}
	}
	c, f := newTestChatGPT(t)
	_, st, _ := chatgptDo(t, c, `{"action":"start"}`)
	u, _ := url.Parse(st.URL)
	if err := c.finish(url.Values{"state": {u.Query().Get("state")}, "error": {"access_denied"}}); err == nil || len(f.forms) != 0 {
		t.Fatal(err)
	}
	for _, body := range []string{`{"action":"nope"}`, `{"action":"start","x":1}`, `{}`, `x`, `{"action":"finish","address":"http://127.0.0.1:3212/auth/callback"}`, `{"action":"finish","address":"https://example.com/?state=x"}`} {
		if code, _, _ := chatgptDo(t, c, body); code != 400 {
			t.Error(body, code)
		}
	}
	if code, _, _ := chatgptDo(t, newChatGPTLogin(t.Context(), ""), `{"action":"start"}`); code != 409 {
		t.Error("a sign-in without a place to keep it", code)
	}
}

func TestChatGPTSessionIsRenewedOnce(t *testing.T) {
	c, f := newTestChatGPT(t)
	f.refresh = 1
	set := func(left time.Duration) {
		c.now = chatgptSession{Host: "h", Client: "oaiapp_1", Access: fmt.Sprint("access-", f.refresh), Refresh: fmt.Sprint("refresh-", f.refresh), Expires: time.Now().Add(left).Unix()}
	}
	set(time.Minute)
	var all sync.WaitGroup
	for range 8 {
		all.Go(func() {
			if token, err := c.token(t.Context(), ""); err != nil || token != "access-2" {
				t.Error(token, err)
			}
		})
	}
	all.Wait()
	if raw, _ := readSecret(c.path); len(f.forms) != 1 || !strings.Contains(string(raw), "refresh-2") {
		t.Fatalf("%d %s", len(f.forms), raw)
	}
	// Trouble that passes changes nothing, and a token that still works is used.
	f.down = true
	set(time.Minute)
	if token, err := c.token(t.Context(), ""); err != nil || token != "access-2" {
		t.Fatal(token, err)
	}
	if _, err := c.token(t.Context(), "access-2"); err == nil || c.session().Ended {
		t.Fatal("a refused token was used again", err)
	}
	f.down = false
	if token, err := c.token(t.Context(), "access-2"); err != nil || token != "access-3" {
		t.Fatal(token, err)
	}
	// One that OpenAI ended waits for the owner.
	f.refuse = "refresh_token_expired"
	set(0)
	if _, err := c.token(t.Context(), ""); err != errChatGPTEnded || !c.Connected() || !c.account().Expired {
		t.Fatal(err, c.session())
	}
	asked := len(f.forms)
	if _, err := c.token(t.Context(), ""); err != errChatGPTEnded || len(f.forms) != asked {
		t.Fatal("it was asked again", err)
	}
	if _, st, _ := chatgptDo(t, c, `{"action":"start"}`); st.State != "pending" {
		t.Fatalf("%+v", st)
	}
}

func TestChatGPTSignOutWithoutOpenAI(t *testing.T) {
	c, f := newTestChatGPT(t)
	f.down = true
	c.retry = time.Millisecond
	c.now = chatgptSession{Client: "oaiapp_1", Access: "a", Refresh: "r", Expires: time.Now().Add(time.Hour).Unix()}
	if code, st, body := chatgptDo(t, c, `{"action":"disconnect"}`); code != 200 || st.Connected || !strings.Contains(st.Message, "couldn't be told") {
		t.Fatal(code, body)
	}
}

func TestChatGPTReturnPage(t *testing.T) {
	s := liveServer(t, t.TempDir())
	plans := s.backend.(*managedRuntime).plans
	f := newFakeOpenAI(t)
	f.serves(plans.chatgpt)
	get := func(address string) *httptest.ResponseRecorder {
		return doIntegrationReq(t, s, "GET", address, "", func(r *http.Request) { r.RemoteAddr = "127.0.0.1:9" })
	}
	if w := get(chatgptCallback + "?code=c&state=s"); w.Code != 400 || !strings.Contains(w.Body.String(), "open anymore") {
		t.Fatal(w.Code, w.Body)
	}
	plans.chatgpt.start("127.0.0.1:3210", false, false)
	back, _ := url.Parse(f.allow(t, plans.chatgpt.status().URL, "oaiapp_1"))
	if w := get(back.RequestURI()); w.Code != 303 || w.Header().Get("Location") != chatgptCallback || !plans.connected(chatgptID) {
		t.Fatal(w.Code, w.Body)
	}
	if w := get(chatgptCallback); w.Code != 200 || !strings.Contains(w.Body.String(), "Signed in to ChatGPT") {
		t.Fatal(w.Code, w.Body)
	}
}

// --- the relay ---

func relayDo(t *testing.T, m *managedRuntime, key, method, path, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest(method, m.plans.relay.url+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(raw)
}

func TestRelayServesOnlyAgentsOnThePlan(t *testing.T) {
	m := newTestManaged(t, t.TempDir(), nil)
	f := signedIn(t, m.plans)
	m.settings = &managedSettingsFile{Provider: "openai", GatewayKey: "test-only-gateway-key"}
	key := relayKey("test-only-gateway-key")
	if code, _ := relayDo(t, m, key, "GET", "/models", ""); code != 401 {
		t.Fatal("an agent on a key used the plan", code)
	}
	m.settings.Provider = chatgptID
	for _, bad := range []string{"", "test-only-gateway-key", "access-1"} {
		if code, _ := relayDo(t, m, bad, "GET", "/models", ""); code != 401 {
			t.Fatal(bad, code)
		}
	}
	if code, body := relayDo(t, m, key, "GET", "/models", ""); code != 200 || !strings.Contains(body, `"context_length":500000`) || strings.Contains(body, "gpt-reserve") || strings.Contains(body, "ultra") {
		t.Fatal(code, body)
	}
	if code, _ := relayDo(t, m, key, "POST", "/chat/completions", "{}"); code != 404 {
		t.Fatal(code)
	}

	send := func(body string) map[string]any {
		t.Helper()
		if code, got := relayDo(t, m, key, "POST", "/responses", body); code != 200 || !strings.Contains(got, "response.completed") {
			t.Fatal(code, got)
		}
		return f.bodies[len(f.bodies)-1]
	}
	m.settings.Fast = true
	got := send(`{"model":"gpt-6.2-sol","store":true,"stream":false,"temperature":1,"prompt_cache_retention":"24h","max_output_tokens":9,"previous_response_id":"x","service_tier":"flex","metadata":{},"instructions":"i",
		"tools":[{"type":"function","name":"tool_search","parameters":{}},{"type":"image_generation"},{"type":"web_search"}],"tool_choice":{"type":"function","name":"tool_search"},"reasoning":{"effort":"max","summary":"auto"},
		"input":[{"role":"system","content":"s"},{"type":"reasoning","encrypted_content":"e"},{"type":"function_call","name":"tool_search","call_id":"c","arguments":"{}"},{"type":"function_call","name":"gone","call_id":"d","arguments":"{}"},{"type":"function_call_output","call_id":"c","output":"o"}]}`)
	raw, _ := json.Marshal(got)
	want := `{"input":[{"content":"s","role":"developer"},{"encrypted_content":"e","type":"reasoning"},{"arguments":"{}","call_id":"c","name":"tool_search","namespace":"azaris","type":"function_call"},{"arguments":"{}","call_id":"d","name":"gone","type":"function_call"},{"call_id":"c","output":"o","type":"function_call_output"}],"instructions":"i","model":"gpt-6.2-sol","reasoning":{"context":"all_turns","effort":"max","summary":"auto"},"service_tier":"priority","store":false,"stream":true,"tool_choice":"required","tools":[{"description":"The assistant's own tools.","name":"azaris","tools":[{"name":"tool_search","parameters":{},"type":"function"}],"type":"namespace"},{"type":"web_search"}]}`
	if string(raw) != want {
		t.Fatalf("%s\nwant\n%s", raw, want)
	}
	// Titles aren't waited for, and a model without a Fast mode has none.
	if got := send(`{"model":"gpt-6.2-sol","input":"hi","tool_choice":"auto","reasoning":{"effort":"none"}}`); got["service_tier"] != nil || fmt.Sprint(got["reasoning"]) != "map[context:all_turns effort:low]" || got["tool_choice"] != nil || fmt.Sprint(got["input"]) != "[map[content:hi role:user]]" {
		t.Fatal(got)
	}
	if got := send(`{"model":"gpt-6-sol","input":[],"tools":[{"type":"function","name":"a"}]}`); got["service_tier"] != nil {
		t.Fatal(got)
	}
	if code, _ := relayDo(t, m, key, "POST", "/responses", "x"); code != 400 {
		t.Fatal(code)
	}

	// OpenAI stopped taking the token early: it is renewed, and the owner sees nothing.
	f.mu.Lock()
	m.plans.chatgpt.mu.Lock()
	m.plans.chatgpt.now.Access = "access-0"
	m.plans.chatgpt.mu.Unlock()
	f.mu.Unlock()
	send(`{"model":"gpt-6-sol","input":"hi"}`)
	f.refuse = "invalid_grant"
	m.plans.chatgpt.now.Access = "access-0"
	code, body := relayDo(t, m, key, "POST", "/responses", `{"model":"gpt-6-sol","input":"hi"}`)
	if e := explainError(body); code != 401 || e.Code != "auth_invalid" || !strings.Contains(e.Message, "expired") {
		t.Fatal(code, body, e)
	}
}

func TestRelayWordsRefusals(t *testing.T) {
	m := newTestManaged(t, t.TempDir(), nil)
	f := signedIn(t, m.plans)
	m.settings = &managedSettingsFile{Provider: chatgptID, GatewayKey: "test-only-gateway-key"}
	ask := func(status int, answer string) (int, string) {
		f.mu.Lock()
		f.reply = func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status); io.WriteString(w, answer) }
		f.mu.Unlock()
		return relayDo(t, m, relayKey("test-only-gateway-key"), "POST", "/responses", `{"model":"gpt-6-sol","input":"hi"}`)
	}
	for _, c := range []struct {
		status       int
		answer, want string
	}{
		{429, `{"error":{"code":"subscription_sharing_usage_limit_exceeded","message":"no"}}`, "subscription_limit"},
		{200, "event: response.failed\ndata: {\"type\":\"response.failed\",\"response\":{\"error\":{\"code\":\"subscription_sharing_usage_limit_exceeded\",\"message\":\"no\"}}}\n\n", "subscription_limit"},
		{403, `{"error":{"code":"subscription_sharing_user_not_eligible","message":"no"}}`, "auth_invalid"},
		{503, `{"error":{"code":"subscription_sharing_usage_unavailable","message":"no"}}`, "provider_outage"},
		{403, `{"detail":"This region is not served"}`, ""},
		{502, `<html>`, ""},
	} {
		code, body := ask(c.status, c.answer)
		if code != c.status || c.want != "" && explainError(body).Code != c.want {
			t.Errorf("%s gave %d %s: %+v", c.answer, code, body, explainError(body))
		}
	}
	if _, body := ask(403, `{"detail":"This region is not served"}`); !strings.Contains(body, "This region is not served") {
		t.Error(body)
	}
	if e := explainError("The usage limit of your ChatGPT plan has been reached."); e.Action.Href != chatgptUsage {
		t.Errorf("%+v", e.Action)
	}
}
