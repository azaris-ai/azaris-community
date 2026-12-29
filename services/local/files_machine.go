package main

// Files > Live: everything in the agent's own folder on its computer, read
// and written there. Nothing of it is kept here, and files that usually hold
// keys or sign-ins are never listed or opened.

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	fsTreeMax    = 20_000
	machineLimit = 1 << 20 // of a file that opens in the page
)

type machineFile struct {
	Path     string `json:"path"` // from the agent's folder
	Size     int64  `json:"size"`
	Viewable bool   `json:"viewable"`
}

func init() {
	handle("/api/machine", route{serve: (*server).handleMachine})
}

var (
	heavyFolders = []string{"node_modules", ".git", "__pycache__", ".cache", ".npm", ".venv", "venv", ".local"}
	secretNames  = []string{".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".netrc", ".pgpass", ".npmrc", ".pypirc", ".git-credentials", "auth.json", "credentials", "credentials.json"}
	secretEnds   = []string{".pem", ".key", ".p12", ".pfx", ".kdbx"}
	mediaEnds    = []string{
		".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".docx", ".xlsx", ".pptx", ".zip", ".gz", ".tgz", ".tar", ".bz2", ".xz", ".7z",
		".mp3", ".wav", ".m4a", ".ogg", ".flac", ".mp4", ".mov", ".webm", ".mkv", ".db", ".sqlite", ".sqlite3", ".pyc", ".so", ".bin", ".exe", ".woff", ".woff2", ".ttf",
	}
)

// secretPath reports whether a path likely leads to a key or a sign-in.
func secretPath(name string) bool {
	for part := range strings.SplitSeq(strings.ToLower(name), "/") {
		if slices.Contains(secretNames, part) || part == ".env" || strings.HasPrefix(part, ".env.") || strings.HasPrefix(part, "id_rsa") || strings.HasPrefix(part, "id_ed25519") ||
			slices.Contains(secretEnds, path.Ext(part)) {
			return true
		}
	}
	return false
}

// treeFS lists every file below root, on the agents' computer.
func treeFS(root string) (reply fsReply, file *os.File, err error) {
	reply.Entries = []fsEntry{}
	until := time.Now().Add(20 * time.Second)
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || p == root {
			return nil // a folder it can't open shows nothing
		}
		rel, _ := filepath.Rel(root, p)
		if secretPath(rel) || (d.IsDir() && slices.Contains(heavyFolders, d.Name())) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() || strings.HasPrefix(d.Name(), ".azaris-") {
			return nil
		}
		if len(reply.Entries) >= fsTreeMax || time.Now().After(until) {
			reply.More = true
			return fs.SkipAll
		}
		if info, err := d.Info(); err == nil {
			reply.Entries = append(reply.Entries, fsEntry{Path: rel, Size: info.Size()})
		}
		return nil
	})
	return reply, nil, err
}

func (s *server) handleMachine(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	m, _ := s.backend.(*managedRuntime)
	if m == nil || m.disk() == nil {
		writeJSON(w, 200, map[string]any{"available": false, "reason": "none"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	if r.Method == http.MethodPost {
		var req struct {
			Path    string `json:"path"`
			Content string `json:"content"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, machineLimit*6+4096)).Decode(&req) != nil || len(req.Content) > machineLimit || !machinePath(req.Path) {
			writeError(w, 400, "This file can't be saved here. Keep the text under 1 MB.")
			return
		}
		if err := m.disk().write(ctx, "~/"+req.Path, strings.NewReader(req.Content), int64(len(req.Content))); err != nil {
			writeError(w, 503, machineProblem(err))
			return
		}
		writeJSON(w, 200, map[string]any{"saved": true})
		return
	}
	if name := r.URL.Query().Get("path"); name != "" {
		if !machinePath(name) {
			writeError(w, 400, "This file can't be opened here.")
			return
		}
		entry, body, err := m.disk().read(ctx, "~/"+name)
		if err != nil {
			writeError(w, 404, machineProblem(err))
			return
		}
		defer body.Close()
		if entry.Size > machineLimit {
			writeError(w, 409, "This file is too long to open here.")
			return
		}
		raw, err := io.ReadAll(body)
		if err != nil || int64(len(raw)) != entry.Size {
			writeError(w, 503, "The file could not be read in full. Try again.")
			return
		}
		if !utf8.Valid(raw) || strings.Contains(string(raw), "\x00") {
			writeError(w, 409, "This file isn't text, so it can't be opened here.")
			return
		}
		writeJSON(w, 200, map[string]any{"path": name, "content": string(raw)})
		return
	}
	reply, err := m.disk().do(ctx, fsRequest{Op: "tree", Path: "~"})
	if err != nil {
		writeJSON(w, 200, map[string]any{"available": false, "reason": "off"})
		return
	}
	files := make([]machineFile, 0, len(reply.Entries))
	for _, e := range reply.Entries {
		files = append(files, machineFile{e.Path, e.Size, e.Size <= machineLimit && !slices.Contains(mediaEnds, strings.ToLower(path.Ext(e.Path)))})
	}
	writeJSON(w, 200, map[string]any{"available": true, "root": m.home(), "files": files, "truncated": reply.More})
}

// machinePath reports whether the page may open a path in the agent's folder.
func machinePath(name string) bool {
	return fs.ValidPath(name) && name != "." && !secretPath(name)
}

func machineProblem(err error) string {
	var plain plainError
	if errors.As(err, &plain) {
		return plain.Error()
	}
	return "The agent's computer didn't answer. Try again in a moment."
}
