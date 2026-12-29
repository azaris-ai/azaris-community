package main

// How one agent's Hermes process uses the agents' computer: its settings, its
// folders, and the approvals the owner chose to keep.

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const hermesPython = "/opt/hermes/.venv/bin/python"

// addComputer gives cfg the tools that need a computer and points them at it.
// These settings never depend on whether the computer answers right now: a
// command that can't connect says so, and the next one tries again.
func (m *managedRuntime) addComputer(cfg map[string]any, prov managedProvider) {
	// cli is `hermes chat` on the Terminal page. It gets the same tools.
	cfg["platform_toolsets"] = map[string]any{"api_server": computerToolsets, "cli": computerToolsets}
	cfg["known_builtin_toolsets"] = map[string]any{"api_server": []string{"connections"}, "cli": []string{"connections"}} // or Hermes adds it back
	cfg["agent"].(map[string]any)["disabled_toolsets"] = computerDisabledToolsets
	cfg["terminal"] = map[string]any{
		"backend": "ssh", "ssh_host": m.computer.host, "ssh_port": 2222, "ssh_user": m.user.name(),
		"ssh_key": filepath.Join(m.hermesHome, ".ssh", keyFile), "cwd": "~", "timeout": 180,
		"ssh_passthrough_env": false,
		// Skills are copied to the computer, never back. A copy that came back
		// would undo a deletion, and let a command rewrite the agent's skills
		// without the checks skill_manage makes.
		"sync_back_max_bytes": 0,
	}
	// A skill must never run a command by being read.
	cfg["skills"] = map[string]any{"inline_shell": false, "guard_agent_created": false}
	cfg["approvals"].(map[string]any)["mode"] = "smart"
	cfg["display"] = map[string]any{"file_mutation_verifier": false}
	cfg["tools"] = map[string]any{"tool_search": map[string]any{"enabled": "on", "listing_max_tokens": 8000}}
	cfg["image_gen"] = map[string]any{"provider": imageProvider(prov.ID)}
	if kept := m.keptApprovals(); len(kept) > 0 {
		cfg["command_allowlist"] = kept
	}
}

// imageProvider is the Hermes backend that can make pictures on the
// connection the agent already has. "" means none can.
func imageProvider(id string) string {
	switch id {
	case "openai", "openrouter", "xai":
		return id
	case "supergrok":
		return "xai"
	}
	return ""
}

// keptApprovals are the commands the owner answered "Always" to. Hermes keeps
// them in config.yaml, which this app writes again on every start.
func (m *managedRuntime) keptApprovals() []string {
	path := filepath.Join(m.hermesHome, "config.yaml")
	var raw []byte
	if as(m.user, func() (err error) { raw, err = os.ReadFile(path); return err }) != nil {
		return nil
	}
	var kept struct {
		List []string `json:"command_allowlist"`
	}
	if json.Unmarshal(raw, &kept) == nil {
		return kept.List // as this app wrote it
	}
	if !strings.Contains(string(raw), "command_allowlist") {
		return nil
	}
	// Hermes has saved it since, in YAML.
	ctx, cancel := context.WithTimeout(m.ctx, 20*time.Second)
	defer cancel()
	cmd := m.python(ctx, "import json, sys, yaml\nprint(json.dumps({'command_allowlist': (yaml.safe_load(sys.stdin) or {}).get('command_allowlist') or []}))")
	cmd.Stdin = strings.NewReader(string(raw))
	out, err := cmd.Output()
	if err != nil || json.Unmarshal(out, &kept) != nil {
		return nil
	}
	return kept.List
}

// python runs a small script as the agent, with nothing of the server's.
func (m *managedRuntime) python(ctx context.Context, script string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, hermesPython, append([]string{"-I", "-c", script}, args...)...)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "LANG=C.UTF-8", "PYTHONDONTWRITEBYTECODE=1"}
	setProcessGroup(cmd)
	runAs(m.user, cmd)
	return cmd
}

// home is the folder the agent works in, as the agent names it.
func (m *managedRuntime) home() string {
	if m.computer != nil {
		return m.user.home()
	}
	return m.hermesHome
}

// folderEnv says where the agent's process keeps things. With a computer, "~"
// is the same path here and there; the one here is an empty folder in memory.
// TMPDIR stays unset: Hermes then keeps temporary files in its cache folder,
// the only place here its picture tools may read from.
func (m *managedRuntime) folderEnv() []string {
	if m.user == nil {
		env := []string{"HOME=" + m.hermesHome, "HERMES_WRITE_SAFE_ROOT=" + m.hermesHome}
		if dir := os.Getenv("XDG_RUNTIME_DIR"); dir != "" {
			env = append(env, "XDG_RUNTIME_DIR="+dir)
		}
		return env
	}
	env := []string{"XDG_RUNTIME_DIR=" + filepath.Join(m.user.runDir(), "run")}
	if m.computer == nil {
		return append(env, "HOME="+m.hermesHome, "HERMES_WRITE_SAFE_ROOT="+m.hermesHome)
	}
	return append(env, "HOME="+m.user.home(), "HERMES_WRITE_SAFE_ROOT="+m.user.home()+":/tmp",
		"HERMES_FORCE_FILE_SYNC=1")
}

// prepareRun makes the folders in memory that only live while the container
// does, and lets the agent log in to its computer.
func (m *managedRuntime) prepareRun() error {
	if m.user == nil {
		return nil
	}
	if err := ownFolder(agentRunDir, 0, 0o711); err != nil {
		return err
	}
	dirs := []string{m.user.runDir(), filepath.Join(m.user.runDir(), "run")}
	if m.computer != nil {
		if err := ownFolder(filepath.Dir(m.user.home()), 0, 0o711); err != nil {
			return err
		}
		dirs = append(dirs, m.user.home())
	}
	for _, dir := range dirs {
		if err := ownFolder(dir, m.user.id(), 0o700); err != nil {
			return err
		}
	}
	if m.computer == nil {
		return nil
	}
	return m.computer.admit(m.ctx, m.user, m.hermesHome)
}
