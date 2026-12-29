package main

// The owner's connected apps. One store serves every agent: an account is
// connected once, and says which agents may use it. Keys and sign-ins stay in
// this server, which makes every call itself (apps_tools.go). An agent's own
// processes can't read the file.

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	appsFile      = "apps.json"
	appsToolsFile = "apps-tools.json"
)

// appAccess says which agents may use something. nil is every agent.
type appAccess struct {
	Later  bool            `json:"later"` // agents made afterwards
	Agents map[string]bool `json:"agents"`
}

func (a *appAccess) allows(agent string) bool {
	if a == nil {
		return true
	}
	if on, set := a.Agents[agent]; set {
		return on
	}
	return a.Later
}

// appGrant is a finished sign-in.
type appGrant struct {
	Endpoint     string `json:"endpoint,omitempty"` // the MCP server it is for
	TokenURL     string `json:"tokenUrl"`
	ClientID     string `json:"clientId"`
	ClientSecret string `json:"clientSecret,omitempty"`
	Resource     string `json:"resource,omitempty"`
	Scope        string `json:"scope,omitempty"`
	Access       string `json:"access"`
	Refresh      string `json:"refresh,omitempty"`
	Expires      int64  `json:"expires,omitempty"` // Unix seconds
	Basic        bool   `json:"basic,omitempty"`
}

// appToolkit is one app inside a Composio account.
type appToolkit struct {
	Connected bool       `json:"connected"`
	Allow     bool       `json:"allow,omitempty"` // deleting and clearing
	Access    *appAccess `json:"access,omitempty"`
	Account   string     `json:"account,omitempty"`
}

// appYes is an "always allow" the owner gave one agent.
type appYes struct {
	Agent string `json:"agent"`
	Tool  string `json:"tool"`
}

type appAccount struct {
	ID        string                 `json:"id"` // the app's ID, then _2, _3 …
	App       string                 `json:"app"`
	Label     string                 `json:"label,omitempty"`
	Values    map[string]string      `json:"values,omitempty"`
	Grant     *appGrant              `json:"grant,omitempty"`
	Allow     bool                   `json:"allow,omitempty"` // the switch on its card
	Access    *appAccess             `json:"access,omitempty"`
	Checked   int64                  `json:"checked,omitempty"` // Unix ms
	Problem   string                 `json:"problem,omitempty"`
	Reconnect bool                   `json:"reconnect,omitempty"` // the app refused the saved sign-in
	Toolkits  map[string]*appToolkit `json:"toolkits,omitempty"`
	Always    []appYes               `json:"always,omitempty"`
	Spent     []appSpend             `json:"spent,omitempty"` // apps_trading.go
}

type appRelink struct {
	ID   string `json:"id"` // an app or a Composio toolkit
	Name string `json:"name"`
}

type appsState struct {
	Version  int           `json:"version"`
	Accounts []*appAccount `json:"accounts"`
	Relink   []appRelink   `json:"relink,omitempty"`
}

func (s appsState) find(id string) *appAccount {
	for _, a := range s.Accounts {
		if a.ID == id {
			return a
		}
	}
	return nil
}

func (s appsState) of(app string) []*appAccount {
	var list []*appAccount
	for _, a := range s.Accounts {
		if a.App == app {
			list = append(list, a)
		}
	}
	return list
}

func (s appsState) clone() appsState {
	raw, _ := json.Marshal(s)
	var out appsState
	json.Unmarshal(raw, &out)
	return out
}

// appTool is a tool as its app lists it.
type appTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"inputSchema,omitempty"`
	Annotations toolHints       `json:"annotations"`
}

type appsHub struct {
	dir      string // "" keeps everything in memory
	offline  bool   // Local mode has no internet access
	external bool   // the owner runs the agent
	net      *safeNet
	script   func(ctx context.Context, file, command, app string, req scriptRequest) (scriptReply, error)
	rewrite  func(string) string // tests send the catalog's addresses to their own server
	now      func() time.Time
	publish  func(map[string]any)

	mu      sync.Mutex
	state   appsState
	tools   map[string][]appTool     // by account
	links   map[string]*mcpLink      // by account
	pending map[string]*appSignIn    // by OAuth state
	devices map[string]*deviceSignIn // by account ID, or app for a new one
	yes     map[string]bool          // allowed for one chat
	watch   map[int]func()
	nextID  int
	renew   sync.Map // account ID -> *sync.Mutex

	catching sync.Mutex
	syncing  sync.Mutex   // one look at Composio's apps at a time
	later    func(func()) // runs work nobody waits for; tests run it at once
}

func newAppsHub() *appsHub {
	return &appsHub{
		net: newSafeNet(), script: runAppScript, rewrite: func(s string) string { return s }, now: time.Now,
		publish: func(map[string]any) {}, later: func(work func()) { go work() },
		state: appsState{Version: 1}, tools: map[string][]appTool{}, links: map[string]*mcpLink{},
		pending: map[string]*appSignIn{}, devices: map[string]*deviceSignIn{}, yes: map[string]bool{}, watch: map[int]func(){},
	}
}

func (h *appsHub) open(dir string) error {
	raw, err := readSecret(filepath.Join(dir, appsFile))
	if err == nil {
		var saved appsState
		if json.Unmarshal(raw, &saved) != nil {
			return errors.New("the saved app connections can't be read")
		}
		for _, a := range saved.Accounts {
			a.settle()
		}
		h.state = saved
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if raw, err := os.ReadFile(filepath.Join(dir, appsToolsFile)); err == nil {
		json.Unmarshal(raw, &h.tools)
		if h.tools == nil {
			h.tools = map[string][]appTool{}
		}
	}
	h.dir = dir
	return nil
}

func (h *appsHub) insecure() bool { return h.net.allowInsecureNet }

// change edits the saved state. fn's error leaves everything as it was.
func (h *appsHub) change(fn func(*appsState) error) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	next := h.state.clone()
	if err := fn(&next); err != nil {
		return err
	}
	next.Version = 1
	if h.dir != "" {
		raw, err := json.MarshalIndent(next, "", " ")
		if err != nil {
			return err
		}
		if err := writeSecret(filepath.Join(h.dir, appsFile), append(raw, '\n')); err != nil {
			log.Printf("apps: could not save (%T)", err)
			return plainError("Could not save this. Check that the disk has space.")
		}
	}
	h.state = next
	return nil
}

func (h *appsHub) snapshot() appsState {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.state.clone()
}

func (h *appsHub) account(id string) *appAccount {
	h.mu.Lock()
	defer h.mu.Unlock()
	if a := h.state.find(id); a != nil {
		return appsState{Accounts: []*appAccount{a}}.clone().Accounts[0]
	}
	return nil
}

func (h *appsHub) setTools(id string, list []appTool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if list == nil {
		maps.DeleteFunc(h.tools, func(key string, _ []appTool) bool { return key == id || strings.HasPrefix(key, kitTools(id, "")) })
		delete(h.links, id)
	} else {
		h.tools[id] = list
	}
	if h.dir != "" {
		if raw, err := json.Marshal(h.tools); err == nil {
			writePrivateFile(filepath.Join(h.dir, appsToolsFile), raw)
		}
	}
}

// changed tells every open conversation that the list of tools is different,
// so an app works from the next message.
func (h *appsHub) changed() {
	h.mu.Lock()
	tell := slices.Collect(maps.Values(h.watch))
	h.mu.Unlock()
	for _, fn := range tell {
		fn()
	}
}

func (h *appsHub) onChange(fn func()) (stop func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.nextID++
	id := h.nextID
	h.watch[id] = fn
	return func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.watch, id)
	}
}

// freeID is the first ID an app has left.
func (s appsState) freeID(app string) string {
	for n := 1; ; n++ {
		id := app
		if n > 1 {
			id += "_" + strconv.Itoa(n)
		}
		if s.find(id) == nil {
			return id
		}
	}
}

// agentGone forgets a deleted agent.
func (h *appsHub) agentGone(agent string) {
	h.change(func(s *appsState) error {
		for _, a := range s.Accounts {
			forget := func(access *appAccess) {
				if access != nil {
					delete(access.Agents, agent)
				}
			}
			forget(a.Access)
			for _, t := range a.Toolkits {
				forget(t.Access)
			}
			a.Always = slices.DeleteFunc(a.Always, func(y appYes) bool { return y.Agent == agent })
		}
		return nil
	})
}

// relink remembers what an imported agent used to be connected to. names are
// the ones in its own settings. Those without a card here, such as the
// channels, are left out.
func (h *appsHub) relink(names []string) error {
	err := h.change(func(s *appsState) error {
		for _, name := range names {
			item, ok := cardNamed(name)
			if !ok || len(s.of(item.ID)) > 0 || slices.ContainsFunc(s.Relink, func(r appRelink) bool { return r.ID == item.ID }) {
				continue
			}
			s.Relink = append(s.Relink, item)
		}
		return nil
	})
	h.publish(map[string]any{"type": "apps"})
	return err
}

// cardNamed finds the card for a connection by the name another agent gave it.
func cardNamed(name string) (appRelink, bool) {
	same := func(id string) string { return notInWords.ReplaceAllString(strings.ToLower(id), "") }
	name = same(name)
	if name == "composio" {
		name = same(appComposio)
	}
	for _, d := range appDirectory {
		if name != "" && (same(d.ID) == name || same(d.Toolkit) == name || same(d.Name) == name) {
			return appRelink{d.ID, d.Name}, true
		}
	}
	for id, spec := range appSpecs {
		if id != appInkbox && (same(id) == name || same(spec.Name) == name) {
			return appRelink{id, spec.Name}, true
		}
	}
	return appRelink{}, false
}

var notInWords = regexp.MustCompile(`[^a-z0-9]+`)
