package main

import (
	"context"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// A conversation keeps the instructions it started with, across restarts. So
// after a change to an agent's files or skills, the next start asks Hermes to
// build them again for every conversation, on its next message.

func (m *managedRuntime) refreshFile() string {
	return filepath.Join(m.stateDir, "refresh-instructions")
}

func (m *managedRuntime) filesChanged() {
	if err := writePrivateFile(m.refreshFile(), nil); err != nil {
		log.Printf("agent instructions: the change will only reach new conversations (%T)", err)
	}
}

func (m *managedRuntime) refreshInstructions() {
	if _, err := os.Stat(m.refreshFile()); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(m.ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, m.hermesBin, "sessions", "refresh-prompts")
	cmd.Dir = m.hermesHome
	cmd.Env = append([]string{"PATH=" + os.Getenv("PATH"), "LANG=C.UTF-8", "HERMES_HOME=" + m.hermesHome}, append(m.folderEnv(), m.extraEnv...)...)
	setProcessGroup(cmd)
	runAs(m.user, cmd)
	if err := cmd.Run(); err != nil {
		log.Printf("agent instructions: older conversations keep theirs (%s)", exitSummary(err))
		return
	}
	_ = os.Remove(m.refreshFile())
}
