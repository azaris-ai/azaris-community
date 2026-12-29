package main

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"syscall"
)

// separateUsers says whether this server can give each agent its own user.
func separateUsers() bool { return containerManaged == "yes" && os.Geteuid() == 0 }

func setUser(cmd *exec.Cmd, id int) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	groups := []uint32{} // not nil: that would keep root's groups
	if id > agentUserBase && id <= agentUserBase+agentUsers {
		groups = []uint32{uint32(plansUser.id())} // Hermes uses the account's plans
	}
	cmd.SysProcAttr.Credential = &syscall.Credential{Uid: uint32(id), Gid: uint32(id), Groups: groups}
}

// withFileUser changes the user this thread opens files as. Linux drops the
// capabilities that override file permissions with it and returns them after.
func withFileUser(id int, fn func() error) error {
	runtime.LockOSThread()
	user, group := fileIDs()
	if user == id {
		defer runtime.UnlockOSThread()
		return fn()
	}
	syscall.Setfsgid(id)
	syscall.Setfsuid(id)
	if u, g := fileIDs(); u != id || g != id {
		return fmt.Errorf("can't act as user %d", id) // keep the thread locked: Go discards it
	}
	defer func() {
		syscall.Setfsuid(user)
		syscall.Setfsgid(group)
		if u, g := fileIDs(); u == user && g == group {
			runtime.UnlockOSThread()
		}
	}()
	return fn()
}

// fileIDs reads the current values: an invalid ID changes nothing.
func fileIDs() (user, group int) {
	const none = ^uintptr(0)
	u, _, _ := syscall.RawSyscall(syscall.SYS_SETFSUID, none, 0, 0)
	g, _, _ := syscall.RawSyscall(syscall.SYS_SETFSGID, none, 0, 0)
	return int(u), int(g)
}
