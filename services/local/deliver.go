package main

// Files that pass between the owner and the agent. deliver is the one way a
// finished file reaches the owner: a MEDIA line in a reply and the send_file
// tool both use it, and so should anything new.

import (
	"context"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

const fileCopyLimit = 10 * time.Minute

// deliver copies a file the agent made into a chat and into Documents. where
// is the path as the agent names it.
func (s *server) deliver(ctx context.Context, chat, where string) (chatFile, error) {
	m, ok := s.backend.(*managedRuntime)
	if !ok {
		return chatFile{}, errNoFile
	}
	ctx, cancel := context.WithTimeout(ctx, fileCopyLimit)
	defer cancel()
	name, size, f, err := m.openAgentFile(ctx, where)
	if err != nil {
		return chatFile{}, err
	}
	defer f.Close()
	if size > agentFileMax {
		return chatFile{}, plainError("Files can be up to 500 MB.")
	}
	file, err := s.keepFile(chat, name, "agent", f, agentFileMax)
	if err == nil && file.Size != size {
		s.dropFile(file.ID)
		return chatFile{}, plainError("The file didn't arrive in full. Try again.")
	}
	if err == nil {
		s.keepDocument(file)
	}
	return file, err
}

func (s *server) dropFile(id string) {
	path := filepath.Join(s.filesDir(), id)
	os.Remove(path)
	os.Remove(path + ".json")
}

// openAgentFile opens a file on the agent's computer, or in the folder where
// Hermes keeps the pictures and sounds it makes itself.
func (m *managedRuntime) openAgentFile(ctx context.Context, where string) (string, int64, io.ReadCloser, error) {
	if m.user == nil {
		return m.openOwnFile(where)
	}
	made := ""
	for _, root := range []string{m.hermesHome, path.Join(m.user.home(), ".hermes"), "~/.hermes"} {
		if rel, ok := strings.CutPrefix(where, root+"/"); ok {
			made = path.Clean(rel)
		}
	}
	if top, rel, ok := strings.Cut(made, "/"); ok && (top == "cache" || strings.HasSuffix(top, "_cache")) {
		if name, size, f, err := m.openMade(top, rel); err == nil {
			return name, size, f, nil
		}
	}
	d := m.disk()
	if d == nil {
		return "", 0, nil, errNoFile
	}
	entry, f, err := d.read(ctx, where)
	return entry.Name, entry.Size, f, err
}

// openMade reads from one of Hermes' cache folders, and only from there: a
// link in it can't lead to the sign-ins beside it.
func (m *managedRuntime) openMade(top, rel string) (name string, size int64, f io.ReadCloser, err error) {
	err = as(m.user, func() error {
		root, err := os.OpenRoot(filepath.Join(m.hermesHome, top))
		if err != nil {
			return err
		}
		defer root.Close()
		file, err := root.Open(rel)
		if err != nil {
			return err
		}
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			file.Close()
			return errNoFile
		}
		name, size, f = filepath.Base(rel), info.Size(), file
		return nil
	})
	return name, size, f, err
}

// openOwnFile is for an agent that shares this server's files. Only its own
// folder and the temporary folder count, and never the files that hold its
// settings.
func (m *managedRuntime) openOwnFile(where string) (string, int64, io.ReadCloser, error) {
	real, err := filepath.EvalSymlinks(where)
	if err != nil {
		return "", 0, nil, errNoFile
	}
	allowed := false
	for _, root := range []string{m.hermesHome, os.TempDir(), "/tmp"} {
		if root, err := filepath.EvalSymlinks(root); err == nil {
			if rel, err := filepath.Rel(root, real); err == nil && filepath.IsLocal(rel) {
				allowed = !privateAgentFile(rel)
				break
			}
		}
	}
	info, err := os.Stat(real)
	if err != nil || !allowed || !info.Mode().IsRegular() {
		return "", 0, nil, errNoFile
	}
	f, err := os.Open(real)
	if err != nil {
		return "", 0, nil, errNoFile
	}
	return filepath.Base(real), info.Size(), f, nil
}

// disk is the agent's folder on its computer, or nil.
func (m *managedRuntime) disk() *disk {
	if m.computer == nil {
		return nil
	}
	return &disk{m.computer, m.user}
}

// place puts a copy of an attachment where the agent's file tools can reach
// it, and returns the path. The agent may change its copy; the chat keeps
// the original.
func (m *managedRuntime) place(ctx context.Context, from string, file chatFile) (string, error) {
	src, err := os.Open(from)
	if err != nil {
		return "", err
	}
	defer src.Close()
	to := path.Join(m.home(), uploadsDir, file.ID, file.Name)
	if d := m.disk(); d != nil {
		if _, err := d.do(ctx, fsRequest{Op: "stat", Path: to}); err == nil || !errors.Is(err, errNoFile) {
			return to, err
		}
		info, err := src.Stat()
		if err != nil {
			return "", err
		}
		return to, d.write(ctx, to, src, info.Size())
	}
	return to, as(m.user, func() error {
		if _, err := os.Lstat(to); err == nil {
			return nil
		}
		if err := os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
			return err
		}
		dst, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		_, err = io.Copy(dst, src)
		if err = errors.Join(err, dst.Close()); err != nil {
			os.Remove(to)
		}
		return err
	})
}

// unplace removes the agent's copy of an attachment whose chat is gone.
func (m *managedRuntime) unplace(id string) {
	dir := path.Join(m.home(), uploadsDir, id)
	if d := m.disk(); d != nil {
		go func() {
			ctx, cancel := context.WithTimeout(m.ctx, time.Minute)
			defer cancel()
			_, _ = d.do(ctx, fsRequest{Op: "delete", Path: dir})
		}()
		return
	}
	_ = as(m.user, func() error { return os.RemoveAll(dir) })
}
