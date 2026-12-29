//go:build !unix

package main

import (
	"errors"
	"io/fs"
)

func roomIn(string) (total, free int64, err error) { return 0, 0, errors.ErrUnsupported }

func onDisk(info fs.FileInfo) (size int64, id [2]uint64) { return info.Size(), id }
