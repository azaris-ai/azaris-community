//go:build !linux

package main

import (
	"errors"
	"os"
	"os/exec"
)

func startOnTerminal(*exec.Cmd, *agentUser, int, int) (*os.File, error) {
	return nil, errors.New("terminals need Linux")
}

func resizeTerminal(*os.File, int, int) {}
