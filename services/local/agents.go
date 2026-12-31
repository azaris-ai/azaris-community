package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const defaultAgent = "default"

// deleteWait is how long a deletion waits for the agent to come to rest.
var deleteWait = 10 * time.Second

type agentInfo struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
	agentLook
}

// savedAgent is one line of the roster on disk.
type savedAgent struct {
	agentInfo
	CreatedAt int64 `json:"createdAt,omitempty"`
}

// agentView is an agent as the app shows it.
type agentView struct {
	savedAgent
	Status string `json:"status,omitempty"`
	New    bool   `json:"new,omitempty"` // it has not said hi yet
	agentSignals
}

var (
	agentIDPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)
	colorPattern   = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)
)

func validProfile(a agentInfo) bool {
	return strings.TrimSpace(a.Name) != "" && utf8.RuneCountInString(a.Name) <= 60 &&
		!strings.ContainsFunc(a.Name, unicode.IsControl) && colorPattern.MatchString(a.Color)
}

type agentSlot struct {
	info   agentInfo
	made   int64 // Unix ms; 0 for agents older than this field
	server *server
	use    sync.RWMutex // held for the full request, except by streams
	cancel context.CancelFunc
	going  bool // being deleted; guarded by the registry
}

func (slot *agentSlot) stop() {
	slot.server.chats.close()
	if c := slot.server.workspace.channels; c != nil {
		c.Close()
	}
	if bot := slot.server.workspace.telegram; bot != nil {
		bot.Close()
	}
	if routines := slot.server.workspace.routines; routines != nil {
		routines.Close()
	}
	if docs := slot.server.workspace.documents; docs != nil {
		docs.close()
	}
	closing, done := context.WithTimeout(context.Background(), 15*time.Second)
	_ = slot.server.agents.browsers.close(closing, slot.info.ID)
	done()
	if slot.cancel != nil {
		slot.cancel()
	}
	if m, ok := slot.server.backend.(*managedRuntime); ok {
		m.Shutdown()
	}
}

type agentRegistry struct {
	mu    sync.Mutex   // only covers roster changes and acquiring a request's target
	slots []*agentSlot // the main agent first; nil where one was deleted
	mode  string
	alone bool // an external gateway has one agent
	dir   string
	ctx   context.Context
	// Unix users and the agents' computer; nil when everything runs as one user.
	places  *agentPlaces
	owner   ownerStore
	count   counter      // tells azaris.ai once a day that this workspace is in use
	account accountStore // the owner's optional Azaris account

	preferences preferenceStore
	pictures    pictures
	skills      *sharedSkills
	apps        *appsHub // the owner's connected apps
	voice       *voiceBox
	learned     *learnedMemory
	mac         *macHub // the app on the owner's Mac
	browsers    *browserHub
}

func newAgentRegistry(s *server) *agentRegistry {
	r := &agentRegistry{mode: "replay", skills: &sharedSkills{}, apps: newAppsHub(), voice: newVoiceBox(), learned: newLearnedMemory(), mac: newMacHub(), browsers: newBrowserHub()}
	r.apps.publish, r.voice.publish = s.publish, s.publish
	r.learned.servers = r.servers
	r.learned.owner = func() string { return r.owner.get().Name }
	r.learned.publish = func(event map[string]any) {
		for _, s := range r.servers() {
			s.publish(event)
		}
	}
	if s.backend.Mode() != "replay" {
		r.mode, r.alone, r.apps.external = "external", true, true
	}
	r.slots = []*agentSlot{{info: agentInfo{ID: defaultAgent, Name: "Atlas", Color: "#3868ee"}, server: s}}
	s.profile.Store(&r.slots[0].info)
	return r
}

// Keep the original gateway and profile in place for existing installations.
// Each extra gateway owns a subdirectory and a distinct loopback port. IDs
// are generated here. Never derive paths from an HTTP request.
func (r *agentRegistry) restore(ctx context.Context, dir string) error {
	r.mode, r.dir, r.ctx = "managed", dir, ctx
	parent := filepath.Join(dir, "agents")
	if r.places != nil {
		if err := ownFolder(parent, 0, 0o711); err != nil {
			return err
		}
	}
	if err := os.Mkdir(parent, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	if fi, err := os.Lstat(parent); err != nil || !fi.IsDir() {
		return errors.New("invalid agents folder")
	}
	r.shareConnection()
	raw, err := os.ReadFile(r.manifest())
	if errors.Is(err, os.ErrNotExist) {
		return r.settlePlaces([]string{defaultAgent})
	}
	if err != nil {
		return err
	}
	var list []savedAgent
	if json.Unmarshal(raw, &list) != nil || len(list) < 1 || list[0].ID != defaultAgent {
		return errors.New("invalid saved roster")
	}
	seen, ids := map[string]bool{}, []string{}
	for i, a := range list {
		if !validProfile(a.agentInfo) || seen[a.ID] || (i > 0 && !agentIDPattern.MatchString(a.ID)) {
			return errors.New("invalid saved agent")
		}
		if !a.agentLook.valid() {
			a.agentLook = agentLook{} // never a reason not to start
		}
		seen[a.ID], ids = true, append(ids, a.ID)
		if i == 0 {
			r.slots[0].info, r.slots[0].made = a.agentInfo, a.CreatedAt
			r.slots[0].server.nameIs(a.agentInfo)
			continue
		}
		info, err := os.Lstat(r.profileDir(a.ID))
		if err != nil || !info.IsDir() {
			return errors.New("missing or invalid agent profile")
		}
		slot, err := r.newSlot(a, i)
		if err != nil {
			return err
		}
		r.mu.Lock() // the agents before it are at work already
		r.slots = append(r.slots, slot)
		r.mu.Unlock()
	}
	// They may have been away when the main agent's connection changed.
	go r.syncFollowers()
	return r.settlePlaces(ids)
}

func (r *agentRegistry) settlePlaces(ids []string) error {
	if r.places != nil {
		r.places.keepOnly(ids)
		go r.places.keepWiping(r.ctx)
	}
	return nil
}

func (r *agentRegistry) manifest() string {
	return filepath.Join(r.dir, managedStateDir, "agents.json")
}
func (r *agentRegistry) profileDir(id string) string { return filepath.Join(r.dir, "agents", id) }

func (r *agentRegistry) newSlot(a savedAgent, index int) (*agentSlot, error) {
	base := r.slots[0].server
	b := base.backend
	slot := &agentSlot{info: a.agentInfo, made: a.CreatedAt, server: &server{
		backend: b, workspace: defaultWorkspace(b.Mode()),
		id: a.ID, events: base.events, agents: r, sessions: base.sessions, turnTimeout: base.turnTimeout,
	}}
	slot.server.profile.Store(&a.agentInfo)
	slot.server.chats = newChats(slot.server, "")
	slot.server.openToolStores("")
	if r.mode == "managed" {
		user, err := r.places.user(a.ID)
		if err != nil {
			return nil, err
		}
		slot.server.user = user
		ctx, cancel := context.WithCancel(r.ctx)
		slot.cancel = cancel
		if err := slot.server.configureManaged(ctx, r.profileDir(a.ID), managedGatewayPort+index); err != nil {
			cancel()
			return nil, err
		}
	}
	return slot, nil
}

func (r *agentRegistry) shutdown() {
	r.mu.Lock()
	defer r.mu.Unlock()
	var group sync.WaitGroup
	for _, slot := range r.slots {
		if slot != nil {
			group.Go(slot.stop)
		}
	}
	group.Wait()
	if main, ok := r.slots[0].server.backend.(*managedRuntime); ok {
		main.plans.settle()
	}
}

// lifetime ends right after signals does. In between, every chat learns that
// the app closes: a reply cut off now is unfinished, not stopped by someone.
func (r *agentRegistry) lifetime(signals context.Context) context.Context {
	ctx, end := context.WithCancel(context.Background())
	context.AfterFunc(signals, func() {
		defer end()
		r.mu.Lock()
		defer r.mu.Unlock()
		for _, slot := range r.slots {
			if slot != nil {
				slot.server.chats.letGo()
			}
		}
	})
	return ctx
}

func (r *agentRegistry) list() []savedAgent {
	var list []savedAgent
	for _, slot := range r.slots {
		if slot != nil {
			list = append(list, savedAgent{slot.info, slot.made})
		}
	}
	return list
}

// views adds what the app shows beside a name.
func (r *agentRegistry) views() []agentView {
	list := r.list()
	views := make([]agentView, 0, len(list))
	for _, slot := range r.slots {
		if slot == nil {
			continue
		}
		view := agentView{savedAgent: list[len(views)], New: slot.server.isNew(), agentSignals: slot.server.signals()}
		if m, ok := slot.server.backend.(*managedRuntime); ok {
			view.Status, _ = m.powerState()
		}
		views = append(views, view)
	}
	return views
}

func (r *agentRegistry) save() error {
	if r.mode != "managed" {
		return nil
	}
	raw, err := json.Marshal(r.list())
	if err != nil {
		return err
	}
	return writePrivateFile(r.manifest(), raw)
}

// acquire finds a request's agent. An agent on its way out counts as gone:
// waiting for it here would hold up every other agent.
func (r *agentRegistry) acquire(id string) *agentSlot {
	if id == "" {
		id = defaultAgent
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, slot := range r.slots {
		if slot != nil && slot.info.ID == id && slot.use.TryRLock() {
			return slot
		}
	}
	return nil
}

// nameTaken: another agent than except has it. Caller holds mu.
func (r *agentRegistry) nameTaken(name, except string) bool {
	return slices.ContainsFunc(r.slots, func(slot *agentSlot) bool {
		return slot != nil && slot.info.ID != except && strings.EqualFold(slot.info.Name, name)
	})
}

func (s *server) agentName() string { return s.profile.Load().Name }

// nameIs updates what the agent is told about itself.
func (s *server) nameIs(info agentInfo) {
	s.profile.Store(&info)
	s.writeIdentity()
}

func (s *server) publishInfo(info agentInfo) {
	s.publish(map[string]any{"type": "agent", "name": info.Name, "color": info.Color,
		"emoji": info.Emoji, "letter": info.Letter, "avatar": info.Avatar, "label": info.Label, "job": info.Job})
}

type agentChange struct {
	Action string `json:"action"`
	ID     string `json:"id"`
	Name   string `json:"name"`
	Color  string `json:"color"`
	lookChange
}

func (r *agentRegistry) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	var change agentChange
	switch req.Method {
	case http.MethodGet:
		r.mu.Lock()
		list := r.views()
		// Local and Live both use managed mode. Identify the local stack by
		// its runtime, even on a custom port or before a provider is ready.
		runtime, managed := r.slots[0].server.backend.(*managedRuntime)
		onDevice := managed && runtime.memory != nil
		r.mu.Unlock()
		writeJSON(w, 200, map[string]any{"mode": r.mode, "onDevice": onDevice, "agents": list, "crowded": crowded("/proc/meminfo")})
		return
	case http.MethodPost:
		dec := json.NewDecoder(http.MaxBytesReader(w, req.Body, 2048))
		dec.DisallowUnknownFields()
		if dec.Decode(&change) != nil || dec.Decode(&struct{}{}) != io.EOF {
			writeError(w, 400, "Expected an agent change.")
			return
		}
	default:
		writeError(w, 405, "Method not allowed.")
		return
	}
	change.Name = strings.TrimSpace(change.Name)
	r.mu.Lock()
	defer r.mu.Unlock()
	index := slices.IndexFunc(r.slots, func(slot *agentSlot) bool { return slot != nil && slot.info.ID == change.ID })
	switch change.Action {
	case "create", "update":
		if !validProfile(agentInfo{Name: change.Name, Color: change.Color}) {
			writeError(w, 400, "Choose a name up to 60 characters and a valid color.")
			return
		}
		if r.nameTaken(change.Name, change.ID) {
			writeError(w, 409, "An agent with this name already exists.")
			return
		}
	case "delete":
		if index == 0 {
			writeError(w, 409, "The original agent cannot be removed.")
			return
		}
	default:
		writeError(w, 400, "Unknown agent action.")
		return
	}
	if change.Action == "create" {
		if change.ID != "" {
			writeError(w, 400, "The server assigns agent IDs.")
			return
		}
		if r.alone {
			writeError(w, 409, oneAgent)
			return
		}
		look, err := agentLook{}.with(change.lookChange)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		slot, err := r.createLocked(agentInfo{Name: change.Name, Color: change.Color, agentLook: look})
		if err != nil {
			writeError(w, 500, err.Error())
			return
		}
		writeJSON(w, 201, slot.info)
		return
	}
	if index < 0 {
		writeError(w, 404, "Unknown agent. Reload the page.")
		return
	}
	slot := r.slots[index]
	if change.Action == "update" {
		look, err := slot.info.agentLook.with(change.lookChange)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		err = r.changeLocked(slot, func(info *agentInfo) error {
			info.Name, info.Color, info.agentLook = change.Name, change.Color, look
			return nil
		})
		if err != nil {
			writeError(w, 500, "Could not update the agent.")
			return
		}
		if look.Avatar == "" {
			_ = r.keepPicture(slot.info.ID, nil)
		}
		writeJSON(w, 200, slot.info)
		return
	}
	r.remove(w, req, index)
}

// remove deletes an agent and stops what it is doing. Other agents work on
// while it comes to rest, so mu, which the caller holds, is let go for that
// time. If it can't be deleted, it goes on with its queued messages.
func (r *agentRegistry) remove(w http.ResponseWriter, req *http.Request, index int) {
	const busy = "This agent is still busy. Try again in a moment."
	slot := r.slots[index]
	if slot.going {
		writeError(w, 409, busy)
		return
	}
	slot.going = true
	defer func() { slot.going = false }()
	r.mu.Unlock()
	free, erased := r.settle(req.Context(), slot)
	r.mu.Lock()
	if free {
		defer slot.use.Unlock()
	}
	fail := func(code int, message string) {
		slot.server.chats.goOn()
		writeError(w, code, message)
	}
	if !free {
		fail(409, busy)
		return
	}
	if erased != nil {
		fail(503, "Could not finish erasing local memory. Check Honcho and retry deletion.")
		return
	}
	r.slots[index] = nil
	if err := r.save(); err != nil {
		r.slots[index] = slot
		fail(500, "Could not update the agent list.")
		return
	}
	slot.stop()
	_ = r.keepPicture(slot.info.ID, nil)
	r.apps.agentGone(slot.info.ID)
	r.voice.agentGone(slot.info.ID)
	r.learned.agentGone(slot.info.ID)
	r.places.release(slot.info.ID)
	slot.server.publish(map[string]any{"type": "agent", "deleted": true})
	if r.mode == "managed" {
		if err := os.RemoveAll(r.profileDir(slot.info.ID)); err != nil {
			writeError(w, 500, "Agent removed, but its profile could not be erased. Check the data volume.")
			return
		}
	}
	writeJSON(w, 200, map[string]bool{"removed": true})
}

// settle waits for the agent's requests, then stops its replies and erases
// its local memory. If free, the caller must unlock slot.use.
func (r *agentRegistry) settle(ctx context.Context, slot *agentSlot) (free bool, erased error) {
	wait, cancel := context.WithTimeout(ctx, deleteWait)
	defer cancel()
	for !slot.use.TryLock() {
		if !pause(wait, 50*time.Millisecond) {
			return false, nil
		}
	}
	if !slot.server.chats.halt(wait) {
		slot.use.Unlock()
		return false, nil
	}
	if m, ok := slot.server.backend.(*managedRuntime); ok && m.memory != nil {
		erased = m.memory.erase(ctx)
	}
	return true, erased
}

// crowded says that Docker has no memory for another agent, which takes about
// 400 MB. The owner is told, not stopped.
func crowded(meminfo string) bool { return lessMemory(meminfo, 600) }

// lessMemory says whether fewer megabytes than this are free. It doesn't know
// outside the container.
func lessMemory(meminfo string, mb int) bool {
	raw, _ := os.ReadFile(meminfo)
	_, rest, _ := strings.Cut(string(raw), "\nMemAvailable:")
	var kb int
	n, _ := fmt.Sscan(rest, &kb)
	return n == 1 && kb < mb<<10
}

const oneAgent = "This workspace runs one agent, on a gateway of your own."

// createLocked makes an agent. Its errors are for the owner.
func (r *agentRegistry) createLocked(info agentInfo) (*agentSlot, error) {
	info.ID = randomID()
	empty := slices.Index(r.slots, nil)
	if empty < 0 {
		empty = len(r.slots)
		r.slots = append(r.slots, nil)
	}
	if r.mode == "managed" {
		if err := os.Mkdir(r.profileDir(info.ID), 0700); err != nil {
			return nil, errors.New("Could not create the agent profile.")
		}
	}
	slot, err := r.newSlot(savedAgent{agentInfo: info, CreatedAt: time.Now().UnixMilli()}, empty)
	if err == nil {
		slot.server.markNew()
		r.slots[empty] = slot
		err = r.save()
	}
	if err != nil {
		log.Printf("agents: create: %v", err)
		r.slots[empty] = nil
		if slot != nil {
			slot.stop()
		}
		if r.mode == "managed" {
			os.RemoveAll(r.profileDir(info.ID))
			r.places.release(info.ID)
		}
		return nil, errors.New("Could not save the new agent.")
	}
	slot.server.useMainConnection()
	slot.server.publishInfo(slot.info)
	return slot, nil
}
