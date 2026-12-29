package main

// Settings that keep an agent's commands on its computer and its approvals
// on. Hermes reads them from a folder of the server's too, over its own
// config.yaml, so nothing that manages to write that file changes them.

import (
	"encoding/json"
	"os"
	"path/filepath"
)

func (m *managedRuntime) pinsDir() string { return filepath.Join(m.stateDir, "pins") }

// pinSettings keeps the server's copy. config is a config.yaml of
// hermesConfig.
func (m *managedRuntime) pinSettings(config []byte) error {
	if m.computer == nil {
		return nil
	}
	var cfg struct {
		Terminal  map[string]any `json:"terminal"`
		Skills    map[string]any `json:"skills"`
		Approvals struct {
			Mode string `json:"mode"`
		} `json:"approvals"`
		Agent struct {
			Off []string `json:"disabled_toolsets"`
		} `json:"agent"`
	}
	if err := json.Unmarshal(config, &cfg); err != nil {
		return err
	}
	pins, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	if err := ownFolder(m.pinsDir(), os.Geteuid(), 0o755); err != nil {
		return err
	}
	// Hermes runs as the agent and has to read it.
	return putFile(filepath.Join(m.pinsDir(), "config.yaml"), pins, 0o644)
}
