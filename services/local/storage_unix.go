//go:build unix

package main

import (
	"io/fs"
	"syscall"
)

// roomIn is the disk's size and what is free of it.
func roomIn(home string) (total, free int64, err error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(home, &st); err != nil {
		return 0, 0, err
	}
	return int64(st.Blocks) * int64(st.Bsize), int64(st.Bavail) * int64(st.Bsize), nil
}

// onDisk is the room a file takes. A file with several names has an ID, so
// it can be counted once.
func onDisk(info fs.FileInfo) (size int64, id [2]uint64) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return info.Size(), id
	}
	if !info.IsDir() && st.Nlink > 1 {
		id = [2]uint64{uint64(st.Dev), st.Ino}
	}
	return st.Blocks * 512, id
}
