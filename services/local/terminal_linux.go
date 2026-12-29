package main

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"unsafe"
)

// startOnTerminal starts cmd as the agent on a new terminal and returns the
// server's end of it.
func startOnTerminal(cmd *exec.Cmd, u *agentUser, rows, cols int) (*os.File, error) {
	ours, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		return nil, err
	}
	var number, unlocked int32
	if err := terminalCall(ours, syscall.TIOCGPTN, unsafe.Pointer(&number)); err == nil {
		err = terminalCall(ours, syscall.TIOCSPTLCK, unsafe.Pointer(&unlocked))
	}
	if err != nil {
		ours.Close()
		return nil, fmt.Errorf("no terminal: %w", err)
	}
	path := "/dev/pts/" + strconv.Itoa(int(number))
	theirs, err := os.OpenFile(path, os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		ours.Close()
		return nil, err
	}
	defer theirs.Close()
	resizeTerminal(ours, rows, cols)
	if u != nil {
		if err = theirs.Chown(u.id(), u.id()); err == nil {
			err = theirs.Chmod(0o600)
		}
	}
	if err == nil {
		cmd.Stdin, cmd.Stdout, cmd.Stderr = theirs, theirs, theirs
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
		runAs(u, cmd)
		err = cmd.Start()
	}
	if err != nil {
		ours.Close()
		return nil, err
	}
	return ours, nil
}

func resizeTerminal(tty *os.File, rows, cols int) {
	if rows < 2 || cols < 10 || rows > 500 || cols > 1000 {
		rows, cols = 24, 80
	}
	size := [4]uint16{uint16(rows), uint16(cols)}
	terminalCall(tty, syscall.TIOCSWINSZ, unsafe.Pointer(&size))
}

func terminalCall(tty *os.File, request uintptr, arg unsafe.Pointer) error {
	raw, err := tty.SyscallConn()
	if err != nil {
		return err
	}
	var failed syscall.Errno
	if err := raw.Control(func(fd uintptr) {
		_, _, failed = syscall.Syscall(syscall.SYS_IOCTL, fd, request, uintptr(arg))
	}); err != nil {
		return err
	}
	if failed != 0 {
		return failed
	}
	return nil
}
