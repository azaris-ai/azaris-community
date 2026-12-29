package main

// serveFS runs on the agents' computer as one agent. It reads one request
// line, then the file for a write, and answers with one line, then the file
// for a read. It has the agent's rights and no others, so it checks nothing
// about where a path leads.

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
)

const (
	fsListMax   = 2000
	fsSearchMax = 200
)

type fsRequest struct {
	Op    string `json:"op"` // list, stat, read, write, mkdir, move, delete, search, tree, room, measure, clearCaches
	Path  string `json:"path"`
	To    string `json:"to,omitempty"`
	Query string `json:"query,omitempty"`
	Size  int64  `json:"size,omitempty"` // of a write: a shorter one was cut off
}

type fsEntry struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Dir      bool   `json:"dir,omitempty"`
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"` // Unix ms
}

type fsReply struct {
	Entry   *fsEntry  `json:"entry,omitempty"`
	Entries []fsEntry `json:"entries,omitempty"`
	Use     *diskUse  `json:"use,omitempty"`
	Freed   int64     `json:"freed,omitempty"`
	More    bool      `json:"more,omitempty"`
	Error   string    `json:"error,omitempty"`
	Missing bool      `json:"missing,omitempty"`
}

func serveFS(in io.Reader, out io.Writer) error {
	reader := bufio.NewReaderSize(in, 64<<10)
	line, err := readLine(reader, 64<<10)
	var req fsRequest
	if err != nil || json.Unmarshal(line, &req) != nil {
		return json.NewEncoder(out).Encode(fsReply{Error: "Unexpected request."})
	}
	reply, file, err := runFS(req, reader)
	if file != nil {
		defer file.Close()
	}
	if err != nil {
		reply = fsReply{Error: fsProblem(err), Missing: errors.Is(err, fs.ErrNotExist)}
	}
	if err := json.NewEncoder(out).Encode(reply); err != nil || file == nil {
		return err
	}
	_, err = io.Copy(out, io.LimitReader(file, reply.Entry.Size))
	return err
}

func fsProblem(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "This file or folder doesn't exist."
	case errors.Is(err, fs.ErrPermission):
		return "This file or folder can't be opened."
	case errors.Is(err, fs.ErrExist):
		return "Something with that name already exists."
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return "The agent's disk is full."
	}
	var plain plainError
	if errors.As(err, &plain) {
		return string(plain)
	}
	return "That didn't work."
}

// plainError is worded for the owner.
type plainError string

func (e plainError) Error() string { return string(e) }

func fsPath(path string) string {
	home, _ := os.UserHomeDir()
	if path == "~" || path == "" {
		return home
	}
	if rest, ok := strings.CutPrefix(path, "~/"); ok {
		path = rest
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(home, path)
	}
	return filepath.Clean(path)
}

func entryOf(path string, info fs.FileInfo) *fsEntry {
	return &fsEntry{Name: filepath.Base(path), Path: path, Dir: info.IsDir(), Size: info.Size(), Modified: info.ModTime().UnixMilli()}
}

func runFS(req fsRequest, body io.Reader) (reply fsReply, file *os.File, err error) {
	path := fsPath(req.Path)
	home, _ := os.UserHomeDir()
	switch req.Op {
	case "stat":
		info, err := os.Stat(path)
		if err != nil {
			return reply, nil, err
		}
		return fsReply{Entry: entryOf(path, info)}, nil, nil
	case "list":
		return listFS(path)
	case "read":
		// Never wait on a pipe or a device.
		f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
		if err != nil {
			return reply, nil, err
		}
		info, err := f.Stat()
		if err == nil && !info.Mode().IsRegular() {
			err = plainError("This isn't a file.")
		}
		if err != nil {
			f.Close()
			return reply, nil, err
		}
		return fsReply{Entry: entryOf(path, info)}, f, nil
	case "write":
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return reply, nil, err
		}
		tmp, err := os.CreateTemp(filepath.Dir(path), ".azaris-*")
		if err != nil {
			return reply, nil, err
		}
		defer os.Remove(tmp.Name())
		n, err := io.Copy(tmp, io.LimitReader(body, req.Size))
		if err = errors.Join(err, tmp.Close()); err != nil {
			return reply, nil, err
		}
		if n != req.Size {
			return reply, nil, plainError("The file didn't arrive in full. Try again.")
		}
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			_ = os.Chmod(tmp.Name(), info.Mode().Perm())
		}
		return reply, nil, os.Rename(tmp.Name(), path)
	case "mkdir":
		return reply, nil, os.MkdirAll(path, 0o700)
	case "move":
		to := fsPath(req.To)
		if _, err := os.Lstat(to); err == nil {
			return reply, nil, fs.ErrExist
		}
		return reply, nil, os.Rename(path, to)
	case "delete":
		if path == home || path == "/" {
			return reply, nil, plainError("The agent's own folder can't be deleted.")
		}
		if _, err := os.Lstat(path); err != nil {
			return reply, nil, err
		}
		freed := sizeOf(path)
		return fsReply{Freed: freed}, nil, os.RemoveAll(path)
	case "search":
		return searchFS(path, req.Query)
	case "tree":
		return treeFS(path)
	case "room":
		use := diskUse{Items: []diskItem{}}
		use.Total, use.Free, err = roomIn(home)
		return fsReply{Use: &use}, nil, err
	case "measure":
		use, err := measure(home, time.Minute)
		return fsReply{Use: &use}, nil, err
	case "clearCaches":
		freed, err := clearCaches(home)
		return fsReply{Freed: freed}, nil, err
	}
	return reply, nil, plainError("Unknown request.")
}

func listFS(path string) (reply fsReply, file *os.File, err error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return reply, nil, err
	}
	reply.Entries = []fsEntry{}
	for _, e := range entries {
		full := filepath.Join(path, e.Name())
		info, err := os.Stat(full)
		if err != nil {
			if info, err = e.Info(); err != nil {
				continue
			}
		}
		reply.Entries = append(reply.Entries, *entryOf(full, info))
	}
	sort.Slice(reply.Entries, func(i, j int) bool {
		a, b := reply.Entries[i], reply.Entries[j]
		if a.Dir != b.Dir {
			return a.Dir
		}
		return strings.ToLower(a.Name) < strings.ToLower(b.Name)
	})
	if len(reply.Entries) > fsListMax {
		reply.Entries, reply.More = reply.Entries[:fsListMax], true
	}
	return reply, nil, nil
}

func searchFS(path, query string) (reply fsReply, file *os.File, err error) {
	query = strings.ToLower(strings.TrimSpace(query))
	reply.Entries = []fsEntry{}
	if query == "" {
		return reply, nil, nil
	}
	until := time.Now().Add(5 * time.Second)
	err = filepath.WalkDir(path, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil // a folder it can't open holds no results
		}
		if d.IsDir() && (d.Name() == "node_modules" || d.Name() == ".git") {
			return fs.SkipDir
		}
		if p != path && strings.Contains(strings.ToLower(d.Name()), query) {
			if info, err := d.Info(); err == nil {
				reply.Entries = append(reply.Entries, *entryOf(p, info))
			}
		}
		if len(reply.Entries) >= fsSearchMax || time.Now().After(until) {
			reply.More = true
			return fs.SkipAll
		}
		return nil
	})
	return reply, nil, err
}
