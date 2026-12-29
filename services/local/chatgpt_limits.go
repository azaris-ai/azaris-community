package main

// How much of a ChatGPT plan is left. The sign-in that agents run on doesn't
// say (chatgpt_login.go). OpenAI tells it only to Codex, so whoever wants to
// see it here signs in a second time, to OpenAI's own Codex app-server:
//
//	https://developers.openai.com/codex/app-server
//
// It is for apps on the owner's own computer, never for a hosted service.
// Nothing runs on this sign-in. It reads the limits and spends a saved reset
// when the owner asks. The program runs for each question, in a folder in
// memory. Between them its sign-in is only on the disk, sealed.

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"maps"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	codexBin           = "/opt/codex/codex-app-server" // Dockerfile.live
	codexDir           = "codex"                       // under the plans folder
	chatgptLimitsID    = "chatgpt-limits"
	chatgptLimitsSaved = "chatgpt-limits.json"
	codexLoginWait     = 16 * time.Minute // OpenAI's code lasts 15
	codexAnswerWait    = 25 * time.Second
	// Where OpenAI asks for the code.
	codexDevicePage = "https://auth.openai.com/codex/device"
)

var errCodexEnded = errors.New("signed out")

type limitsSession struct {
	Auth    json.RawMessage `json:"auth,omitempty"` // Codex's own file, as it is
	Account string          `json:"account,omitempty"`
	Plan    string          `json:"plan,omitempty"`
}

type limitsTry struct {
	cancel    context.CancelFunc
	url, code string
}

type chatgptLimits struct {
	path, dir, bin string
	user           *agentUser
	ctx            context.Context
	plan           func() (planAccount, bool) // the sign-in that agents run on
	onChange       func()                     // called without locks held

	usage usageMemory
	runMu sync.Mutex // one program at a time has the sign-in: it renews itself. After usage.mu

	mu      sync.Mutex // guards the fields below
	now     limitsSession
	try     *limitsTry
	lastErr string // for the owner
}

func newChatGPTLimits(ctx context.Context, path, dir string, user *agentUser) *chatgptLimits {
	l := &chatgptLimits{path: path, dir: dir, bin: codexBin, user: user, ctx: ctx}
	raw, err := readSecret(path)
	if err == nil {
		err = json.Unmarshal(raw, &l.now)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Printf("chatgpt limits: the saved sign-in can't be read (%T)", err)
	}
	return l
}

func (l *chatgptLimits) available() bool {
	info, err := os.Stat(l.bin)
	return err == nil && info.Mode().IsRegular()
}

func (l *chatgptLimits) session() limitsSession {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.now
}

// connected is only true for the account that the agents run on.
func (l *chatgptLimits) connected() bool { return l.fits(l.session()) }

func (l *chatgptLimits) fits(now limitsSession) bool {
	plan, on := l.plan()
	return on && len(now.Auth) > 0 && isAccount(now.Account, plan.Account)
}

func isAccount(a, b string) bool { return a == "" || b == "" || strings.EqualFold(a, b) }

// set saves a session, or with none deletes it.
func (l *chatgptLimits) set(next limitsSession) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.now = next
	var err error
	if len(next.Auth) == 0 {
		if err = os.Remove(l.path); errors.Is(err, fs.ErrNotExist) {
			err = nil
		}
	} else {
		raw, _ := json.Marshal(next)
		err = writeSecret(l.path, raw)
	}
	if err != nil {
		log.Printf("chatgpt limits: could not save the sign-in: %v", err)
	}
}

// --- talking to Codex ---

type codexApp struct {
	in  io.Writer
	out *bufio.Scanner
	id  int
}

type codexSaid struct {
	ID     *int            `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (a *codexApp) next() (said codexSaid, err error) {
	for a.out.Scan() {
		if said = (codexSaid{}); json.Unmarshal(a.out.Bytes(), &said) == nil {
			return said, nil
		}
	}
	return said, cmp.Or(a.out.Err(), io.ErrUnexpectedEOF)
}

func (a *codexApp) send(v any) error {
	raw, err := json.Marshal(v)
	if err == nil {
		_, err = a.in.Write(append(raw, '\n'))
	}
	return err
}

func (a *codexApp) call(method string, params, result any) error {
	a.id++
	body := map[string]any{"id": a.id, "method": method}
	if params != nil {
		body["params"] = params
	}
	if err := a.send(body); err != nil {
		return err
	}
	for {
		said, err := a.next()
		if err != nil {
			return err
		}
		if said.ID == nil || *said.ID != a.id || said.Method != "" {
			continue
		}
		if said.Error != nil {
			// Its words can quote OpenAI's answer, so they go no further.
			for _, over := range []string{"sign in again", "authentication required", "401 unauthorized"} {
				if strings.Contains(strings.ToLower(said.Error.Message), over) {
					return errCodexEnded
				}
			}
			return errors.New(method + " failed")
		}
		if result == nil {
			return nil
		}
		return json.Unmarshal(said.Result, result)
	}
}

// run starts the program with this sign-in and gives back what became of it.
// name is its folder, so that a sign-in can wait while the limits are read.
func (l *chatgptLimits) run(ctx context.Context, name string, auth []byte, use func(*codexApp) error) (after []byte, err error) {
	home := filepath.Join(l.dir, name)
	file := filepath.Join(home, "auth.json")
	drop := func() error { return as(l.user, func() error { return os.RemoveAll(home) }) }
	if err := drop(); err != nil {
		return nil, err
	}
	defer func() { _ = drop() }()
	err = as(l.user, func() error {
		if err := os.Mkdir(home, 0o700); err != nil || len(auth) == 0 {
			return err
		}
		return os.WriteFile(file, auth, 0o600)
	})
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, l.bin, "--listen", "stdio://", "-c", `cli_auth_credentials_store="file"`, "-c", "analytics.enabled=false")
	cmd.Dir, cmd.Env = home, []string{"HOME=" + home, "CODEX_HOME=" + home, "NO_COLOR=1", "TERM=dumb"}
	for _, name := range []string{"PATH", "LANG", "TZ", "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"} {
		if v, ok := os.LookupEnv(name); ok {
			cmd.Env = append(cmd.Env, name+"="+v)
		}
	}
	setProcessGroup(cmd)
	runAs(l.user, cmd)
	cmd.Cancel = func() error { signalGroup(cmd, true); return nil }
	cmd.WaitDelay = 2 * time.Second
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	app := &codexApp{in: in, out: bufio.NewScanner(out)}
	app.out.Buffer(make([]byte, 64<<10), 4<<20)
	err = app.call("initialize", map[string]any{"clientInfo": map[string]string{"name": "azaris", "title": "Azaris", "version": "1"}}, nil)
	if err == nil {
		err = app.send(map[string]string{"method": "initialized"})
	}
	if err == nil {
		err = use(app)
	}
	// It ends by itself once nobody talks to it. One that doesn't is stopped.
	in.Close()
	stop := time.AfterFunc(3*time.Second, cancel)
	_, _ = io.Copy(io.Discard, out)
	_ = cmd.Wait()
	stop.Stop()
	_ = as(l.user, func() (err error) {
		info, err := os.Lstat(file)
		if err == nil && info.Mode().IsRegular() && info.Size() < 1<<20 {
			after, err = os.ReadFile(file)
		}
		return err
	})
	if !json.Valid(after) {
		after = nil
	}
	return after, err
}

// asOwner runs with the saved sign-in, which may be renewed on the way.
func (l *chatgptLimits) asOwner(use func(*codexApp) error) error {
	l.runMu.Lock()
	defer l.runMu.Unlock()
	now := l.session()
	if !l.fits(now) {
		return errCodexEnded
	}
	ctx, cancel := context.WithTimeout(l.ctx, codexAnswerWait)
	defer cancel()
	after, err := l.run(ctx, "limits", now.Auth, use)
	switch {
	case errors.Is(err, errCodexEnded):
		log.Print("chatgpt limits: the sign-in has ended")
		l.set(limitsSession{})
	case after != nil && !bytes.Equal(after, now.Auth):
		now.Auth = after
		l.set(now)
	}
	return err
}

// --- the limits ---

type codexWindow struct {
	Used    *float64 `json:"usedPercent"`
	Minutes int      `json:"windowDurationMins"`
	Resets  int64    `json:"resetsAt"`
}

type codexBucket struct {
	Name      string       `json:"limitName"`
	Plan      string       `json:"planType"`
	Primary   *codexWindow `json:"primary"`
	Secondary *codexWindow `json:"secondary"`
}

type codexRateLimits struct {
	Main  codexBucket            `json:"rateLimits"`
	All   map[string]codexBucket `json:"rateLimitsByLimitId"`
	Saved *struct {
		Count int `json:"availableCount"`
	} `json:"rateLimitResetCredits"`
}

// A limit for one model has the model's name.
var limitModel = regexp.MustCompile(`^[A-Z][A-Za-z0-9 .-]{0,30}$`)

func (r codexRateLimits) usage() planUsage {
	usage := planUsage{Windows: []usageWindow{}, Checked: nowMs()}
	if r.Saved != nil {
		usage.Banked = min(max(r.Saved.Count, 0), 999)
	}
	add := func(b codexBucket, model string) {
		for _, w := range []*codexWindow{b.Primary, b.Secondary} {
			if w == nil || w.Used == nil || len(usage.Windows) == 6 {
				continue
			}
			item := usageWindow{Used: min(max(*w.Used, 0), 100)}
			if w.Resets > 0 {
				item.Reset = time.Unix(w.Resets, 0).UTC().Format(time.RFC3339)
			}
			switch days := w.Minutes / (24 * 60); {
			case w.Minutes == 5*60:
				item.name("5h")
			case days == 7:
				item.name("weekly")
			case days >= 28 && days <= 31:
				item.name("monthly")
			default:
				item.name("")
			}
			item.Model, item.Minutes = model, max(w.Minutes, 0)
			usage.Windows = append(usage.Windows, item)
		}
	}
	add(r.Main, "")
	for _, id := range slices.Sorted(maps.Keys(r.All)) {
		if b := r.All[id]; limitModel.MatchString(b.Name) {
			add(b, b.Name)
		}
	}
	return usage
}

func (l *chatgptLimits) ask(a *codexApp) (usage planUsage, err error) {
	var got codexRateLimits
	if err = a.call("account/rateLimits/read", nil, &got); err != nil {
		return usage, err
	}
	if usage = got.usage(); len(usage.Windows) == 0 {
		return usage, errors.New("no limits reported")
	}
	return usage, nil
}

func (l *chatgptLimits) read() (usage planUsage, err error) {
	err = l.asOwner(func(a *codexApp) (err error) {
		usage, err = l.ask(a)
		return err
	})
	return usage, err
}

func (u planUsage) usedUp() bool {
	return slices.ContainsFunc(u.Windows, func(w usageWindow) bool { return w.Used >= 100 })
}

// reset spends one of the owner's saved resets, and only when it helps.
func (l *chatgptLimits) reset() error {
	l.usage.mu.Lock()
	defer l.usage.mu.Unlock()
	return l.asOwner(func(a *codexApp) error {
		usage, err := l.ask(a)
		if err != nil {
			return err
		}
		l.usage.last = usage
		switch {
		case !usage.usedUp():
			return plainError("No limit is used up right now, so no reset was spent.")
		case usage.Banked == 0:
			return plainError("There is no saved reset on this account.")
		}
		var got struct {
			Outcome string `json:"outcome"`
		}
		if err := a.call("account/rateLimitResetCredit/consume", map[string]string{"idempotencyKey": newUUID()}, &got); err != nil {
			return err
		}
		switch got.Outcome {
		case "reset", "alreadyRedeemed":
		case "nothingToReset":
			return plainError("No limit is used up right now, so no reset was spent.")
		case "noCredit":
			return plainError("There is no saved reset on this account.")
		default:
			return errors.New("unexpected outcome")
		}
		l.usage.last.Checked = 0 // whatever comes next, the old numbers are wrong
		if usage, err := l.ask(a); err == nil {
			l.usage.last = usage
		}
		return nil
	})
}

// --- signing in and out ---

func (l *chatgptLimits) start() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.try != nil {
		return
	}
	ctx, cancel := context.WithTimeout(l.ctx, codexLoginWait)
	t := &limitsTry{cancel: cancel}
	l.try, l.lastErr = t, ""
	go func() {
		defer cancel()
		next, err := l.signIn(ctx, t)
		l.mu.Lock()
		if l.try != t { // cancelled
			l.mu.Unlock()
			if err == nil {
				l.signOut(next.Auth)
			}
			return
		}
		l.try = nil
		if err != nil {
			l.lastErr = plainText(err)
			l.mu.Unlock()
			return
		}
		l.mu.Unlock()
		l.usage.forget() // before set, or it could drop the first new reading
		l.runMu.Lock()
		l.set(next)
		l.runMu.Unlock()
		if l.onChange != nil {
			l.onChange()
		}
	}()
}

func (l *chatgptLimits) signIn(ctx context.Context, t *limitsTry) (next limitsSession, err error) {
	after, err := l.run(ctx, "sign-in-"+randomToken(6), nil, func(a *codexApp) error {
		var device struct {
			ID   string `json:"loginId"`
			URL  string `json:"verificationUrl"`
			Code string `json:"userCode"`
		}
		if err := a.call("account/login/start", map[string]string{"type": "chatgptDeviceCode"}, &device); err != nil {
			return plainError("Couldn't get a code from OpenAI. Check this computer's internet connection, then try again.")
		}
		if u, err := url.Parse(device.URL); err != nil || u.Scheme+"://"+u.Host+u.Path != codexDevicePage || !userCodeRE.MatchString(device.Code) {
			return errors.New("unexpected sign-in page")
		}
		l.mu.Lock()
		t.url, t.code = codexDevicePage, device.Code
		l.mu.Unlock()
		for {
			said, err := a.next()
			if err != nil {
				return err
			}
			var end struct {
				ID      string `json:"loginId"`
				Success bool   `json:"success"`
			}
			if said.Method != "account/login/completed" || json.Unmarshal(said.Params, &end) != nil || end.ID != device.ID {
				continue
			}
			if !end.Success {
				return plainError("OpenAI didn't finish the sign-in. Try again.")
			}
			break
		}
		var who struct {
			Account struct {
				Email string `json:"email"`
				Plan  string `json:"planType"`
			} `json:"account"`
		}
		if err := a.call("account/read", map[string]any{}, &who); err != nil {
			return err
		}
		if at, err := mail.ParseAddress(who.Account.Email); err == nil && len(who.Account.Email) <= 254 {
			next.Account = at.Address
		}
		next.Plan = planName(who.Account.Plan)
		if plan, on := l.plan(); !on || !isAccount(next.Account, plan.Account) {
			_ = a.call("account/logout", nil, nil)
			if !on {
				return plainError("Connect your ChatGPT plan first.")
			}
			return plainError("That is another ChatGPT account. Your agents run on " + plan.Account + ", so sign in as that one.")
		}
		return nil
	})
	switch {
	case ctx.Err() != nil:
		return next, plainError("The sign-in timed out. Start again when you're ready.")
	case err != nil:
		var plain plainError
		if !errors.As(err, &plain) {
			log.Printf("chatgpt limits: sign-in: %v", err)
			err = plainError("OpenAI didn't finish the sign-in. Try again.")
		}
		return next, err
	case after == nil:
		return next, plainError("OpenAI didn't finish the sign-in. Try again.")
	}
	next.Auth = after
	return next, nil
}

func (l *chatgptLimits) cancel() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.try != nil {
		l.try.cancel()
	}
	l.try, l.lastErr = nil, ""
}

// forget signs out here and at OpenAI.
func (l *chatgptLimits) forget() {
	l.cancel()
	l.runMu.Lock()
	now := l.session()
	if len(now.Auth) > 0 {
		l.set(limitsSession{})
		l.signOut(now.Auth)
	}
	l.runMu.Unlock()
	l.usage.forget()
}

func (l *chatgptLimits) signOut(auth []byte) {
	if !l.available() {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(l.ctx), 10*time.Second)
	defer cancel()
	if _, err := l.run(ctx, "sign-out-"+randomToken(6), auth, func(a *codexApp) error { return a.call("account/logout", nil, nil) }); err != nil {
		log.Printf("chatgpt limits: could not sign out at OpenAI: %v", err)
	}
}

// follow drops a sign-in that no longer belongs to the plan the agents use.
func (l *chatgptLimits) follow() {
	if now := l.session(); len(now.Auth) > 0 && !l.fits(now) {
		l.forget()
	}
}

func (l *chatgptLimits) status() grokStatus {
	st := grokStatus{Available: l.available(), Connected: l.connected(), State: "idle"}
	l.mu.Lock()
	defer l.mu.Unlock()
	switch {
	case l.try != nil:
		st.State, st.URL, st.Code = "pending", l.try.url, l.try.code
	case l.lastErr != "":
		st.State, st.Message = "error", l.lastErr
	case st.Connected:
		st.State, st.Account, st.Plan = "connected", l.now.Account, l.now.Plan
	}
	return st
}

// ServeHTTP handles GET and POST /api/subscriptions/chatgpt-limits.
func (l *chatgptLimits) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, 200, l.status())
		return
	}
	var req struct {
		Action string `json:"action"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF {
		writeError(w, 400, "Invalid sign-in request.")
		return
	}
	if !l.available() {
		writeError(w, 409, "Azaris can show this only in Live.")
		return
	}
	switch req.Action {
	case "start":
		if _, on := l.plan(); !on {
			writeError(w, 409, "Connect your ChatGPT plan first.")
			return
		}
		if !l.connected() {
			l.start()
		}
	case "cancel":
		l.cancel()
	case "disconnect":
		l.forget()
	case "reset":
		if err := l.reset(); err != nil {
			var plain plainError
			if !errors.As(err, &plain) {
				log.Printf("chatgpt limits: reset: %v", err)
				err = plainError("Couldn't use a reset right now. Try again in a moment.")
			}
			writeError(w, 409, err.Error())
			return
		}
	default:
		writeError(w, 400, "action must be start, cancel, disconnect or reset.")
		return
	}
	writeJSON(w, 200, l.status())
}

var planWord = regexp.MustCompile(`^[a-z0-9_ -]{1,40}$`)

// planName is what the owner pays for, in OpenAI's own words for people.
func planName(id string) string {
	id = strings.ToLower(strings.TrimSpace(id))
	switch id {
	case "prolite", "pro_lite":
		return "Pro Lite"
	case "promax", "pro_max":
		return "Pro Max"
	case "team", "self_serve_business_usage_based", "enterprise_cbp_usage_based":
		return "Business"
	}
	if !planWord.MatchString(id) || id == "unknown" {
		return ""
	}
	words := strings.FieldsFunc(id, func(r rune) bool { return r == '_' || r == '-' || r == ' ' })
	for i, w := range words {
		words[i] = strings.ToUpper(w[:1]) + w[1:]
	}
	return strings.Join(words, " ")
}
