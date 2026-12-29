package main

// What fills an agent's folder on the agents' computer, and the two ways its
// owner can free space: clear package caches, or delete something big. The
// walk runs over there with the agent's own rights (runFS).

import (
	"context"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	bigItem    = 100 << 20 // smaller is not what fills a disk
	itemDepth  = 4
	mostItems  = 25
	explainsBy = 0.8 // a folder that is mostly one child is shown as that child
)

// Tools download these again when they need them.
var cacheFolders = []string{".npm/_npx", ".npm/_cacache", ".cache/uv", ".uv-cache", ".cache/pip"}

type diskUse struct {
	Total  int64      `json:"total"`
	Free   int64      `json:"free"`
	Mine   int64      `json:"mine"` // this agent's own files
	Caches int64      `json:"caches"`
	Items  []diskItem `json:"items"`
	More   bool       `json:"more,omitempty"` // the look was cut short
}

type diskItem struct {
	Path string `json:"path"` // relative to the agent's folder
	Size int64  `json:"size"`
	Dir  bool   `json:"dir"`
}

// measure walks home once. It never follows a link.
func measure(home string, wait time.Duration) (diskUse, error) {
	use := diskUse{Items: []diskItem{}}
	var err error
	if use.Total, use.Free, err = roomIn(home); err != nil {
		return use, err
	}
	until := time.Now().Add(wait)
	sizes, folders := map[string]int64{}, map[string]bool{}
	seen := map[[2]uint64]bool{} // files with several names count once
	err = filepath.WalkDir(home, func(path string, d fs.DirEntry, err error) error {
		if err != nil || path == home {
			return nil
		}
		if time.Now().After(until) {
			use.More = true
			return fs.SkipAll
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		size, file := onDisk(info)
		if file != [2]uint64{} {
			if seen[file] {
				return nil
			}
			seen[file] = true
		}
		rel, _ := filepath.Rel(home, path)
		use.Mine += size
		for _, cache := range cacheFolders {
			if rel == cache || strings.HasPrefix(rel, cache+"/") {
				use.Caches += size
				return nil // it has its own button
			}
		}
		parts := strings.Split(rel, "/")
		for depth := 1; depth <= min(len(parts), itemDepth); depth++ {
			key := strings.Join(parts[:depth], "/")
			sizes[key] += size
			if depth < len(parts) || d.IsDir() {
				folders[key] = true
			}
		}
		return nil
	})
	for path, size := range sizes {
		if size < bigItem {
			continue
		}
		explained := false
		for child, part := range sizes {
			if filepath.Dir(child) == path && float64(part) >= explainsBy*float64(size) {
				explained = true
			}
		}
		if !explained {
			use.Items = append(use.Items, diskItem{path, size, folders[path]})
		}
	}
	// A parent and its big child would count the same files twice.
	use.Items = slices.DeleteFunc(use.Items, func(a diskItem) bool {
		return slices.ContainsFunc(use.Items, func(b diskItem) bool { return b.Path != a.Path && strings.HasPrefix(a.Path, b.Path+"/") })
	})
	slices.SortFunc(use.Items, func(a, b diskItem) int { return int(min(max(b.Size-a.Size, -1), 1)) })
	if len(use.Items) > mostItems {
		use.Items = use.Items[:mostItems]
	}
	return use, err
}

// sizeOf is what deleting path gives back. A file that has another name too
// may stay, so it doesn't count.
func sizeOf(path string) (total int64) {
	filepath.WalkDir(path, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if info, err := d.Info(); err == nil {
			if size, linked := onDisk(info); linked == [2]uint64{} {
				total += size
			}
		}
		return nil
	})
	return total
}

func clearCaches(home string) (freed int64, err error) {
	for _, cache := range cacheFolders {
		root, err := os.OpenRoot(home)
		if err != nil {
			return freed, err
		}
		size := sizeOf(filepath.Join(home, cache))
		err = root.RemoveAll(cache)
		root.Close()
		if err != nil {
			return freed, err
		}
		freed += size
	}
	return freed, nil
}

func init() {
	handle("/api/agent/storage", route{serve: (*server).handleStorage})
}

func (s *server) handleStorage(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	m, ok := s.backend.(*managedRuntime)
	if !ok || m.computer == nil {
		writeJSON(w, 200, map[string]any{"available": false})
		return
	}
	d := disk{m.computer, m.user}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	if r.Method == http.MethodGet {
		op := "measure"
		if r.URL.Query().Get("quick") != "" {
			op = "room"
		}
		reply, err := d.do(ctx, fsRequest{Op: op})
		if err != nil || reply.Use == nil {
			writeError(w, 503, computerOffMessage)
			return
		}
		writeJSON(w, 200, struct {
			Available bool `json:"available"`
			Agents    int  `json:"agents"`
			diskUse
		}{true, len(s.agents.servers()), *reply.Use})
		return
	}
	var req struct {
		Action string `json:"action"`
		Path   string `json:"path"`
	}
	if !readBody(w, r, 8192, &req) {
		return
	}
	var order fsRequest
	switch {
	case req.Action == "clearCaches" && req.Path == "":
		order = fsRequest{Op: "clearCaches"}
	case req.Action == "delete" && filepath.IsLocal(req.Path) && req.Path != ".":
		order = fsRequest{Op: "delete", Path: "~/" + req.Path}
	default:
		writeError(w, 400, "Choose something in the agent's folder.")
		return
	}
	reply, err := d.do(ctx, order)
	if err != nil {
		writeError(w, 409, err.Error())
		return
	}
	writeJSON(w, 200, map[string]int64{"freed": reply.Freed})
}
