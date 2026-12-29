//go:build !linux

package main

import (
	"errors"
	"os/exec"
)

func separateUsers() bool { return false }

func setUser(*exec.Cmd, int) {}

func withFileUser(int, func() error) error {
	return errors.New("separate users need the Live container")
}
