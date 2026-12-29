package main

// A new agent runs on the main agent's connection until its owner picks one
// for it: the same provider, model and key, and it changes when the main
// agent's does. Plans need no copy, since every agent uses the account's
// sign-ins (plan_store.go).

import (
	"encoding/json"
	"log"
	"maps"
	"path/filepath"
	"reflect"
)

// shareConnection makes the main agent tell the others about a change.
func (r *agentRegistry) shareConnection() {
	main, ok := r.slots[0].server.backend.(*managedRuntime)
	if !ok || main.memory != nil {
		return
	}
	main.mu.Lock()
	defer main.mu.Unlock()
	main.onConnection = r.syncFollowers
}

func (r *agentRegistry) syncFollowers() {
	servers := r.servers()
	main, ok := servers[0].backend.(*managedRuntime)
	for _, s := range servers {
		if m, mOK := s.backend.(*managedRuntime); ok && mOK && m != main {
			m.refollow(main)
		}
	}
}

func (s *server) useMainConnection() {
	m, ok := s.backend.(*managedRuntime)
	main, mainOK := s.agents.slots[0].server.backend.(*managedRuntime)
	if ok && mainOK && m.memory == nil {
		m.follow(main)
	}
}

func (m *managedRuntime) follows() bool { return m.settingsNow().Follow }

// runsOn says whether the agent's process was started with this provider. The
// settings may say another while a change waits for the work in progress.
func (m *managedRuntime) runsOn(provider string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.live != nil && m.live.Provider == provider
}

func (m *managedRuntime) settingsNow() (now managedSettingsFile) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.settings != nil {
		now = *m.settings
	}
	return now
}

// refollow brings a follower up to date. Any other agent stays as it is.
func (m *managedRuntime) refollow(main *managedRuntime) { m.useConnection(main, false) }

func (m *managedRuntime) follow(main *managedRuntime) { m.useConnection(main, true) }

func (m *managedRuntime) useConnection(main *managedRuntime, start bool) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	now := m.settingsNow()
	if m.closed || !start && !now.Follow {
		return
	}
	next := main.settingsNow()
	next.Connections = maps.Clone(next.Connections)
	next.Follow = true
	next.GatewayKey = now.GatewayKey
	if next.GatewayKey == "" {
		key, err := newGatewayKey()
		if err != nil {
			return
		}
		next.GatewayKey = key
	}
	m.mu.Lock()
	same := m.settings != nil && reflect.DeepEqual(*m.settings, next)
	m.mu.Unlock()
	if same {
		return
	}
	data, _ := json.Marshal(next)
	if err := writeSecret(filepath.Join(m.stateDir, managedSettings), data); err != nil {
		log.Printf("agents: could not copy the main agent's connection (%T)", err)
		return
	}
	m.mu.Lock()
	m.settings = &next
	m.mu.Unlock()
	if err := m.applyLocked(); err != nil {
		m.setErr("Your agent couldn't start. Check its AI model settings.")
	}
}
