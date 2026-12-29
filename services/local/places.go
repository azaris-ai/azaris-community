package main

// Which Unix user, and so which folder on the agents' computer, belongs to
// which agent. The list is kept beside the computer's keys and not in the
// roster: an earlier release rewrites the roster without it, and a folder
// must never pass from one agent to another.

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

type agentPlaces struct {
	computer *agentComputer // nil when there is none
	path     string
	mu       sync.Mutex
	wiping   sync.Mutex // one round at a time; taken before mu
	saved    struct {
		Users  map[string]int `json:"users"`
		Wiping []int          `json:"wiping,omitempty"` // of deleted agents, not empty yet
		// A computer has been in use, so a deleted agent may have files there.
		Computer bool `json:"computer,omitempty"`
	}
}

// openPlaces returns nil when agents have no users of their own.
func openPlaces(ctx context.Context, dir, address string) (*agentPlaces, error) {
	if !separateUsers() {
		return nil, nil
	}
	state := filepath.Join(dir, managedStateDir)
	if err := prepareAgent(dir, &agentUser{1}); err != nil {
		return nil, err
	}
	p := &agentPlaces{path: filepath.Join(state, "users.json")}
	raw, err := os.ReadFile(p.path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err == nil && json.Unmarshal(raw, &p.saved) != nil {
		return nil, errors.New("users.json is damaged")
	}
	if p.saved.Users == nil {
		p.saved.Users = map[string]int{}
	}
	p.saved.Users[defaultAgent] = 1
	if address != "" {
		if p.computer, err = openComputer(ctx, state, address); err != nil {
			log.Printf("the agents' computer is not set up, so commands and files stay off: %v", err)
			p.computer = nil
		}
		if !p.saved.Computer {
			p.saved.Computer = true
			if err := p.saveLocked(); err != nil {
				return nil, err
			}
		}
	}
	return p, nil
}

func (p *agentPlaces) saveLocked() error {
	raw, err := json.Marshal(p.saved)
	if err != nil {
		return err
	}
	return writePrivateFile(p.path, raw)
}

// user is the agent's own, chosen the first time it is asked for.
func (p *agentPlaces) user(agent string) (*agentUser, error) {
	if p == nil {
		return nil, nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if slot, ok := p.saved.Users[agent]; ok && slot >= 1 && slot <= agentUsers {
		return &agentUser{slot}, nil
	}
	used := slices.Clone(p.saved.Wiping)
	for _, slot := range p.saved.Users {
		used = append(used, slot)
	}
	for slot := 2; slot <= agentUsers; slot++ {
		if !slices.Contains(used, slot) {
			p.saved.Users[agent] = slot
			if err := p.saveLocked(); err != nil {
				delete(p.saved.Users, agent)
				return nil, err
			}
			return &agentUser{slot}, nil
		}
	}
	return nil, errors.New("Deleted agents still have files on the agents' computer. Start it, wait a minute, then try again.")
}

// release gives a deleted agent's user back once its folder is empty.
func (p *agentPlaces) release(agent string) {
	if p == nil {
		return
	}
	p.mu.Lock()
	slot, ok := p.saved.Users[agent]
	if ok {
		delete(p.saved.Users, agent)
		if p.saved.Computer {
			p.saved.Wiping = append(p.saved.Wiping, slot)
		}
		if err := p.saveLocked(); err != nil {
			log.Printf("agents: could not save a deletion (%T)", err)
		}
	}
	p.mu.Unlock()
	if ok && p.computer != nil {
		go p.wipe(context.Background()) // can take a while when the computer is off
	}
}

// keepOnly releases the users of agents that are gone from the roster, which
// happens when an earlier release deleted them.
func (p *agentPlaces) keepOnly(agents []string) {
	if p == nil {
		return
	}
	p.mu.Lock()
	var gone []string
	for id := range p.saved.Users {
		if !slices.Contains(agents, id) {
			gone = append(gone, id)
		}
	}
	p.mu.Unlock()
	for _, id := range gone {
		p.release(id)
	}
}

// wipe empties the folders of deleted agents. One that can't be emptied now
// keeps its user, and is tried again.
func (p *agentPlaces) wipe(ctx context.Context) {
	// A slower second round could empty a folder that has a new owner by then.
	p.wiping.Lock()
	defer p.wiping.Unlock()
	p.mu.Lock()
	waiting := slices.Clone(p.saved.Wiping)
	p.mu.Unlock()
	for _, slot := range waiting {
		if p.computer == nil || p.computer.expel(ctx, &agentUser{slot}) != nil {
			continue
		}
		p.mu.Lock()
		p.saved.Wiping = slices.DeleteFunc(p.saved.Wiping, func(s int) bool { return s == slot })
		if err := p.saveLocked(); err != nil {
			log.Printf("agents: could not save a deletion (%T)", err)
		}
		p.mu.Unlock()
	}
}

func (p *agentPlaces) keepWiping(ctx context.Context) {
	for pause(ctx, 30*time.Second) {
		p.wipe(ctx)
	}
}

// openPlaces prepares the main agent's folders and the computer. It runs
// before anything reads or starts an agent.
func (r *agentRegistry) openPlaces(ctx context.Context, dir string) (err error) {
	if err := os.MkdirAll(filepath.Join(dir, managedStateDir), 0o700); err != nil {
		return err
	}
	if err := r.owner.open(filepath.Join(dir, managedStateDir, "owner.json")); err != nil {
		return err
	}
	r.preferences.open(filepath.Join(dir, managedStateDir, preferencesFile))
	address := os.Getenv("AZARIS_COMPUTER")
	if _, local := os.LookupEnv("AZARIS_LOCAL_HONCHO_SECRET"); local {
		address = "" // the small local model has no use for it
	}
	if r.places, err = openPlaces(ctx, dir, address); err != nil {
		return err
	}
	r.tellComputerZone()
	r.slots[0].server.user, err = r.places.user(defaultAgent)
	return err
}
