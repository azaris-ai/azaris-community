package main

// Files between the owner's Mac and an agent's computer. The app fetches or
// sends the bytes itself, at an address that works for one file and only while
// the call that needs it runs.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
)

const (
	macFileMax    = 100 << 20
	macFromFolder = "from-mac"
)

type macTransfer struct {
	from string // a copy the app may fetch, or ""
	// take saves what the app sends, once.
	take  func(ctx context.Context, body io.Reader, size int64) error
	taken atomic.Bool
}

// offerFile gives a transfer its address.
func (h *macHub) offerFile(port string, t *macTransfer) (address string, done func()) {
	id := randomToken(32)
	h.mu.Lock()
	defer h.mu.Unlock()
	h.files[id] = t
	return "http://127.0.0.1:" + port + macFilePath + "?id=" + url.QueryEscape(id), func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.files, id)
	}
}

func (s *server) handleMacFile(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPut) {
		return
	}
	h := s.agents.mac
	h.mu.Lock()
	t := h.files[r.URL.Query().Get("id")]
	h.mu.Unlock()
	if t == nil || (t.take != nil) != (r.Method == http.MethodPut) || !t.taken.CompareAndSwap(false, true) {
		writeError(w, 404, "This copy has ended.")
		return
	}
	if r.Method == http.MethodGet {
		f, err := os.Open(t.from)
		if err != nil {
			writeError(w, 404, "This copy has ended.")
			return
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			writeError(w, 500, "The file could not be read.")
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
		_, _ = io.Copy(w, f)
		return
	}
	if r.ContentLength < 0 || r.ContentLength > macFileMax {
		writeError(w, 413, "Files can be up to 100 MB.")
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(macAskTime))
	if err := t.take(r.Context(), http.MaxBytesReader(w, r.Body, macFileMax), r.ContentLength); err != nil {
		writeError(w, 500, "The file could not be saved.")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// macSafeName is a name both computers can use.
func macSafeName(p string) string {
	base := path.Base(strings.ReplaceAll(strings.TrimSpace(p), "\\", "/"))
	if base == "." || base == "/" {
		base = ""
	}
	base = strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune(" ._-()+,@", r) {
			return r
		}
		return '_'
	}, base)
	base = strings.TrimLeft(base, ". ")
	ext := path.Ext(base)
	if len(ext) > 20 {
		ext = ""
	}
	stem := []rune(strings.TrimSuffix(base, ext))
	for len(string(stem))+len(ext) > 120 {
		stem = stem[:len(stem)-1]
	}
	if base = strings.TrimSpace(string(stem) + ext); base == "" {
		return "file"
	}
	return base
}

func humanSize(n int64) string {
	switch {
	case n < 1000:
		return fmt.Sprintf("%d bytes", n)
	case n < 1000*1000:
		return fmt.Sprintf("%.1f KB", float64(n)/1000)
	}
	return fmt.Sprintf("%.1f MB", float64(n)/(1000*1000))
}

// land finds a free name for a file from the Mac, and holds it until done.
func (h *macHub) land(ctx context.Context, d *disk, agent, folder, name string) (to string, done func(), err error) {
	ext := path.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for n := 1; n < 1000; n++ {
		to = path.Join(folder, name)
		if n > 1 {
			to = path.Join(folder, fmt.Sprintf("%s (%d)%s", stem, n, ext))
		}
		key := agent + "\n" + to
		h.mu.Lock()
		held := h.landing[key]
		h.landing[key] = true
		h.mu.Unlock()
		if held {
			continue
		}
		release := func() {
			h.mu.Lock()
			defer h.mu.Unlock()
			delete(h.landing, key)
		}
		_, err := d.do(ctx, fsRequest{Op: "stat", Path: to})
		if errors.Is(err, errNoFile) {
			return to, release, nil
		}
		release()
		if err != nil {
			return "", nil, err
		}
	}
	return "", nil, plainError("There are too many files with that name in " + folder + ".")
}

func (t macTools) disk() (*disk, string, error) {
	if m, ok := t.s.backend.(*managedRuntime); ok {
		if d := m.disk(); d != nil {
			return d, m.home(), nil
		}
	}
	return nil, "", errComputerOff
}

// fromMac copies a file to the agent's computer.
func (t macTools) fromMac(ctx context.Context, args map[string]json.RawMessage) (mcpResult, error) {
	var where string
	if json.Unmarshal(args["path"], &where) != nil || strings.TrimSpace(where) == "" {
		return mcpResult{}, plainError("path is required: the file on the Mac to copy.")
	}
	d, home, err := t.disk()
	if err != nil {
		return mcpResult{}, err
	}
	h := t.s.agents.mac
	to, release, err := h.land(ctx, d, t.s.id, path.Join(home, macFromFolder), macSafeName(where))
	if err != nil {
		return mcpResult{}, err
	}
	defer release()
	var size atomic.Int64
	size.Store(-1)
	address, done := h.offerFile(t.s.sessions.port, &macTransfer{take: func(ctx context.Context, body io.Reader, n int64) error {
		if err := d.write(ctx, to, body, n); err != nil {
			return err
		}
		size.Store(n)
		return nil
	}})
	defer done()
	args["upload"], _ = json.Marshal(map[string]any{"url": address, "max_bytes": macFileMax})
	_, err = t.forward(ctx, "local_files_send_to_agent", args)
	if err == nil && size.Load() < 0 {
		err = plainError("The file never arrived. Try again.")
	}
	if err != nil {
		if size.Load() >= 0 { // the Mac found something wrong with what it sent
			clean, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
			defer cancel()
			_, _ = d.do(clean, fsRequest{Op: "delete", Path: to})
		}
		return mcpResult{}, err
	}
	return textResult("Saved on your computer: " + to + " (" + humanSize(size.Load()) + ")."), nil
}

// toMac saves one of the agent's files on the Mac. The app shows the owner its
// size before they decide, so the server has a copy first.
func (t macTools) toMac(ctx context.Context, args map[string]json.RawMessage) (mcpResult, error) {
	var where, dest string
	if json.Unmarshal(args["workspace_path"], &where) != nil || strings.TrimSpace(where) == "" ||
		json.Unmarshal(args["dest_path"], &dest) != nil || strings.TrimSpace(dest) == "" {
		return mcpResult{}, plainError("workspace_path and dest_path are both required.")
	}
	m, ok := t.s.backend.(*managedRuntime)
	if !ok {
		return mcpResult{}, errComputerOff
	}
	if !agentPath(where) {
		where = path.Join(m.home(), where)
	}
	h := t.s.agents.mac
	if h.dir == "" {
		return mcpResult{}, errComputerOff
	}
	name, size, sum, copied, err := h.keepCopy(ctx, m, where)
	if err != nil {
		return mcpResult{}, err
	}
	defer os.Remove(copied)
	address, done := h.offerFile(t.s.sessions.port, &macTransfer{from: copied})
	defer done()
	kind := "application/octet-stream"
	if found, _, err := mime.ParseMediaType(mime.TypeByExtension(strings.ToLower(path.Ext(name)))); err == nil {
		kind = found
	}
	args["download"], _ = json.Marshal(map[string]any{"url": address, "size": size, "mime": kind, "sha256": sum})
	return t.forward(ctx, "local_files_save_from_agent", args)
}

func (h *macHub) keepCopy(ctx context.Context, m *managedRuntime, where string) (name string, size int64, sum, copied string, err error) {
	name, size, f, err := m.openAgentFile(ctx, where)
	if err != nil {
		return "", 0, "", "", err
	}
	defer f.Close()
	if size > macFileMax {
		return "", 0, "", "", plainError("That file is bigger than 100 MB, the most that can be copied at once.")
	}
	if err := os.MkdirAll(h.copies(), 0o700); err != nil {
		return "", 0, "", "", err
	}
	out, err := os.CreateTemp(h.copies(), "copy-*")
	if err != nil {
		return "", 0, "", "", err
	}
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, hash), io.LimitReader(f, macFileMax+1))
	if err = errors.Join(err, out.Close()); err == nil && n != size {
		err = plainError("The file changed while it was read. Try again.")
	}
	if err != nil {
		os.Remove(out.Name())
		return "", 0, "", "", err
	}
	return name, size, hex.EncodeToString(hash.Sum(nil)), out.Name(), nil
}
