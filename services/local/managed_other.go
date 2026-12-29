//go:build !unix

package main

import (
	"os"
	"os/exec"
)

func setProcessGroup(*exec.Cmd) {}

func signalGroup(cmd *exec.Cmd, _ bool) {
	if cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
}

func lockFile(string) (func(), error) { return func() {}, nil }

func ownedByMe(os.FileInfo) bool { return true }

func fileOwner(os.FileInfo) int { return -1 }
