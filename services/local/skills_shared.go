package main

// Skills every agent has a copy of. The app keeps the original, out of the
// agents' reach. Whoever edits a copy, the owner or an agent, changes it for
// all: the newest edit becomes the original and goes to the others. An agent
// can opt out, and its own skill of the same name is never written over.

import (
	"encoding/json"
	"log"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

const sharedSkillsDir = "shared-skills" // under the main agent's state folder

type sharedSkill struct {
	Hash     string            `json:"hash"`
	Excluded []string          `json:"excluded,omitempty"` // agents that opted out
	Copies   map[string]string `json:"copies"`             // what each agent was given
}

type shareResult struct {
	Name   string `json:"name"`
	Status string `json:"status"` // ok, own (has another skill of that name) or error
}

type sharedSkills struct {
	mu     sync.Mutex
	dir    string // "" until a managed workspace opens it
	list   map[string]*sharedSkill
	synced time.Time
}

func (h *sharedSkills) open(state string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.list = map[string]*sharedSkill{}
	dir := filepath.Join(state, sharedSkillsDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	raw, err := os.ReadFile(filepath.Join(dir, "list.json"))
	if err == nil {
		err = json.Unmarshal(raw, &h.list)
	}
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	h.dir = dir
	return nil
}

func (h *sharedSkills) save() error {
	raw, err := json.Marshal(h.list)
	if err != nil {
		return err
	}
	return writePrivateFile(filepath.Join(h.dir, "list.json"), raw)
}

func (h *sharedSkills) has(dir, agent string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	one := h.list[dir]
	return one != nil && one.Copies[agent] != ""
}

// missing are the shared skills an agent opted out of.
func (h *sharedSkills) missing(agent string) (out []removedSkill) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for dir, one := range h.list {
		if slices.Contains(one.Excluded, agent) {
			out = append(out, removedSkill{path.Base(dir), dir, "shared"})
		}
	}
	return out
}

func (h *sharedSkills) original(fn func(root *os.Root) error) error {
	root, err := os.OpenRoot(h.dir)
	if err != nil {
		return err
	}
	defer root.Close()
	return fn(root)
}

// keep makes tree the original.
func (h *sharedSkills) keep(dir string, tree skillTree) error {
	h.list[dir].Hash = tree.hash()
	return h.original(func(root *os.Root) error {
		if err := root.MkdirAll("skills", 0o700); err != nil {
			return err
		}
		return putSkill(root, "skills/"+dir, tree)
	})
}

// stores are the skill stores of the agents that can hold copies, by id.
func (r *agentRegistry) skillStores() map[string]*skillStore {
	out := map[string]*skillStore{}
	for _, s := range r.servers() {
		if store, ok := s.workspace.skills.(*skillStore); ok && store.files.mode == "managed" {
			out[s.id] = store
		}
	}
	return out
}

// spread brings one skill's copies in line. Caller holds mu.
func (h *sharedSkills) spread(stores map[string]*skillStore, dir string) (results map[string]string, err error) {
	one := h.list[dir]
	trees, results := map[string]skillTree{}, map[string]string{}
	var newest skillTree
	for id, store := range stores {
		var tree skillTree
		if err := store.inHome(func(root *os.Root) (err error) { tree, err = readSkill(root, "skills/"+dir); return err }); err != nil {
			results[id] = "error"
			continue
		}
		trees[id] = tree
		given := one.Copies[id]
		if given == "" {
			continue
		}
		if tree == nil { // the agent deleted its copy
			delete(one.Copies, id)
			if !slices.Contains(one.Excluded, id) {
				one.Excluded = append(one.Excluded, id)
			}
			continue
		}
		if now := tree.hash(); now != given && now != one.Hash && (newest == nil || tree.changed().After(newest.changed())) {
			newest = tree
		}
	}
	if newest != nil {
		if err := h.keep(dir, newest); err != nil {
			return nil, err
		}
	}
	var original skillTree
	if err := h.original(func(root *os.Root) (err error) { original, err = readSkill(root, "skills/"+dir); return err }); err != nil || original == nil {
		return nil, plainError("The shared copy of this skill can't be read.")
	}
	for id, store := range stores {
		tree, read := trees[id]
		if !read || slices.Contains(one.Excluded, id) {
			continue
		}
		if tree != nil && tree.hash() == one.Hash {
			one.Copies[id], results[id] = one.Hash, "ok"
			continue
		}
		if tree != nil && one.Copies[id] == "" {
			results[id] = "own"
			continue
		}
		if err := store.done(store.inHome(func(root *os.Root) error { return putSkill(root, "skills/"+dir, original) })); err != nil {
			results[id] = "error"
			continue
		}
		one.Copies[id], results[id] = one.Hash, "ok"
	}
	return results, h.save()
}

func (h *sharedSkills) names(r *agentRegistry, results map[string]string, but string) (out []shareResult) {
	for _, s := range r.servers() {
		if status := results[s.id]; status != "" && s.id != but {
			out = append(out, shareResult{s.agentName(), status})
		}
	}
	return out
}

func (h *sharedSkills) share(r *agentRegistry, agent, dir string) ([]shareResult, error) {
	stores := r.skillStores()
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.list[dir] != nil {
		return nil, plainError("Your agents already share another skill with this name.")
	}
	var tree skillTree
	if err := stores[agent].inHome(func(root *os.Root) (err error) { tree, err = readSkill(root, "skills/"+dir); return err }); err != nil || tree == nil {
		return nil, errOr(err, plainError("This skill can't be read."))
	}
	h.list[dir] = &sharedSkill{Copies: map[string]string{agent: tree.hash()}}
	if err := h.keep(dir, tree); err != nil {
		delete(h.list, dir)
		return nil, err
	}
	results, err := h.spread(stores, dir)
	return h.names(r, results, agent), err
}

func errOr(err, other error) error {
	if err != nil {
		return err
	}
	return other
}

// unshare leaves the skill on one agent, as its own.
func (h *sharedSkills) unshare(r *agentRegistry, agent, dir string) ([]shareResult, error) {
	stores := r.skillStores()
	h.mu.Lock()
	defer h.mu.Unlock()
	one := h.list[dir]
	if one == nil {
		return nil, plainError("This skill isn't shared.")
	}
	if _, err := h.spread(stores, dir); err != nil { // the newest edit stays
		return nil, err
	}
	results := map[string]string{}
	for id, store := range stores {
		if id == agent || one.Copies[id] == "" {
			continue
		}
		results[id] = "ok"
		if store.done(store.inHome(func(root *os.Root) error { return dropSkill(root, "skills/"+dir) })) != nil {
			results[id] = "error"
		}
	}
	delete(h.list, dir)
	if err := h.save(); err != nil {
		return nil, err
	}
	return h.names(r, results, agent), h.original(func(root *os.Root) error { return dropSkill(root, "skills/"+dir) })
}

// exclude takes a shared skill off one agent; include brings it back.
func (h *sharedSkills) exclude(r *agentRegistry, agent, dir string) error {
	store := r.skillStores()[agent]
	h.mu.Lock()
	defer h.mu.Unlock()
	one := h.list[dir]
	if one == nil || store == nil {
		return plainError("This skill isn't shared.")
	}
	if err := store.done(store.inHome(func(root *os.Root) error { return dropSkill(root, "skills/"+dir) })); err != nil {
		return err
	}
	delete(one.Copies, agent)
	if !slices.Contains(one.Excluded, agent) {
		one.Excluded = append(one.Excluded, agent)
	}
	return h.save()
}

func (h *sharedSkills) include(r *agentRegistry, agent, dir string) error {
	stores := r.skillStores()
	h.mu.Lock()
	defer h.mu.Unlock()
	one := h.list[dir]
	if one == nil {
		return plainError("This skill is no longer shared.")
	}
	one.Excluded = slices.DeleteFunc(one.Excluded, func(id string) bool { return id == agent })
	results, err := h.spread(stores, dir)
	if err == nil && results[agent] != "ok" {
		one.Excluded = append(one.Excluded, agent)
		return plainError(map[bool]string{true: "This agent has another skill with this name.", false: "This skill couldn't be added. Try again."}[results[agent] == "own"])
	}
	return err
}

// sync carries edits made since the last time, and gives new agents their
// copies. Every agent calls it; one call does it for all.
func (h *sharedSkills) sync(r *agentRegistry) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.dir == "" || len(h.list) == 0 || time.Since(h.synced) < profileFollow/2 {
		return
	}
	stores := r.skillStores()
	for dir := range h.list {
		if _, err := h.spread(stores, dir); err != nil {
			log.Printf("skills: a shared one could not be brought up to date (%T)", err)
		}
	}
	h.synced = time.Now()
}
