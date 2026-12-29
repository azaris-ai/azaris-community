package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Revision history for the files the Files page can edit: what the owner
// saved, and what the agent changed (see files_changes.go). It stays on this
// device, next to the agent's files and outside anything Hermes loads. It is
// never synced, imported or shown to the model by this app.

const (
	historyRoot  = ".azaris/file-history" // under the agent's HERMES_HOME
	historyLimit = 50                     // per file; the oldest are pruned
)

// historyKeys names the fixed files' history folders. Others get a name made
// from theirs.
var historyKeys = map[string]string{"SOUL.md": "soul", "MEMORY.md": "memory", "HERMES.md": "hermes", "USER.md": "user"}

func historyKey(file string) string {
	if key := historyKeys[file]; key != "" {
		return key
	}
	return fmt.Sprintf("file-%x", sha256.Sum256([]byte(file)))[:21]
}

// "outside" is what the agent, or an editor outside the app, had changed. It
// was the only word for that before "agent".
var revisionID = regexp.MustCompile(`^[0-9]{20}-(you|agent|system|outside)$`)

type profileRevision struct {
	ID      string `json:"id"`
	At      string `json:"at"`
	Source  string `json:"source"` // you, agent, or system: how it was when Azaris first saw it
	Summary string `json:"summary"`
	Size    int    `json:"size"`
	Current bool   `json:"current,omitempty"` // matches the file as it is now
	content string
}

// asLoaded is content as load returns it once saved. The blank lines around
// the owner's part of SOUL.md are not kept, so they are never a change.
func asLoaded(file, content string) string {
	if file == "SOUL.md" {
		return strings.Trim(content, "\n")
	}
	return content
}

func revisionFrom(id string, content string) profileRevision {
	ns, _ := strconv.ParseInt(id[:20], 10, 64)
	source := id[21:]
	if source == "outside" {
		source = "agent"
	}
	return profileRevision{ID: id, At: time.Unix(0, ns).UTC().Format(time.RFC3339), Source: source, Size: len(content), content: content}
}

// historyDir opens one file's history folder, refusing links at every step.
// create makes missing folders; otherwise a missing folder is no history.
func (p *profileStore) historyDir(file string, create bool) (*os.Root, error) {
	if !p.supports(file) {
		return nil, fs.ErrInvalid
	}
	root, err := os.OpenRoot(p.dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	path := ""
	for _, part := range append(strings.Split(historyRoot, "/"), historyKey(file)) {
		if path != "" {
			path += "/"
		}
		path += part
		info, err := root.Lstat(path)
		if errors.Is(err, fs.ErrNotExist) && create {
			if err := root.Mkdir(path, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
				return nil, err
			}
			info, err = root.Lstat(path)
		}
		if err != nil {
			return nil, err
		}
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, fs.ErrInvalid
		}
	}
	return root.OpenRoot(path)
}

func (p *profileStore) revisions(file string) (list []profileRevision, err error) {
	err = as(p.user, func() error {
		list, err = p.readRevisions(file)
		return err
	})
	return list, err
}

func (p *profileStore) readRevisions(file string) ([]profileRevision, error) {
	if p.mode == "replay" {
		list := append([]profileRevision{}, p.history[file]...)
		sort.Slice(list, func(i, j int) bool { return list[i].ID > list[j].ID })
		return list, nil
	}
	dir, err := p.historyDir(file, false)
	if errors.Is(err, fs.ErrNotExist) {
		return []profileRevision{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	f, err := dir.Open(".")
	if err != nil {
		return nil, err
	}
	entries, err := f.ReadDir(-1)
	f.Close()
	if err != nil {
		return nil, err
	}
	out := []profileRevision{}
	for _, e := range entries {
		id := strings.TrimSuffix(e.Name(), ".md")
		if !e.Type().IsRegular() || !strings.HasSuffix(e.Name(), ".md") || !revisionID.MatchString(id) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		rev := revisionFrom(id, "")
		rev.Size = int(info.Size())
		out = append(out, rev)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID > out[j].ID })
	return out, nil
}

func (p *profileStore) revision(file, id string) (rev profileRevision, err error) {
	err = as(p.user, func() error {
		rev, err = p.readRevision(file, id)
		return err
	})
	return rev, err
}

func (p *profileStore) readRevision(file, id string) (profileRevision, error) {
	if !revisionID.MatchString(id) {
		return profileRevision{}, fs.ErrInvalid
	}
	if p.mode == "replay" {
		for _, r := range p.history[file] {
			if r.ID == id {
				return r, nil
			}
		}
		return profileRevision{}, fs.ErrNotExist
	}
	dir, err := p.historyDir(file, false)
	if err != nil {
		return profileRevision{}, err
	}
	defer dir.Close()
	name := id + ".md"
	if info, err := dir.Lstat(name); err != nil || !info.Mode().IsRegular() {
		return profileRevision{}, fs.ErrNotExist
	}
	f, err := dir.Open(name)
	if err != nil {
		return profileRevision{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, skillLimit+1))
	if err != nil || len(data) > skillLimit || !utf8.Valid(data) {
		return profileRevision{}, fs.ErrInvalid
	}
	return revisionFrom(id, asLoaded(file, string(data))), nil
}

// record keeps content as a revision unless it repeats the newest one. A
// history never starts with empty text: a missing file has nothing to go back to.
func (p *profileStore) record(file, content, source string) error {
	return as(p.user, func() error { return p.addRevision(file, content, source) })
}

func (p *profileStore) addRevision(file, content, source string) error {
	content = asLoaded(file, content)
	list, err := p.readRevisions(file)
	if err != nil || (content == "" && len(list) == 0) {
		return err
	}
	if len(list) > 0 {
		latest, err := p.readRevision(file, list[0].ID)
		if err == nil && latest.content == content {
			return nil
		}
	}
	ns := time.Now().UnixNano()
	if len(list) > 0 {
		if prev, _ := strconv.ParseInt(list[0].ID[:20], 10, 64); ns <= prev {
			ns = prev + 1 // keep ids ordered even on a coarse clock
		}
	}
	id := fmt.Sprintf("%020d-%s", ns, source)
	if p.mode == "replay" {
		if p.history == nil {
			p.history = map[string][]profileRevision{}
		}
		p.history[file] = append(p.history[file], revisionFrom(id, content))
		if n := len(p.history[file]); n > historyLimit {
			p.history[file] = p.history[file][n-historyLimit:]
		}
		return nil
	}
	dir, err := p.historyDir(file, true)
	if err != nil {
		return err
	}
	defer dir.Close()
	temp := id + ".tmp-" + randomID()
	f, err := dir.OpenFile(temp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer dir.Remove(temp)
	_, err = f.WriteString(content)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = dir.Rename(temp, id+".md")
	}
	if err != nil {
		return err
	}
	list = append([]profileRevision{{ID: id}}, list...)
	for _, old := range list[min(len(list), historyLimit):] {
		dir.Remove(old.ID + ".md")
	}
	return nil
}
