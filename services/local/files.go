package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"
)

// The files an agent is made of: Markdown the owner may read and edit, each
// with a history. The API never accepts a filesystem path. A name is one of
// the fixed ones here, an archived note, or a skill's file.
//
// HERMES.md sits in HERMES_HOME, the gateway's working folder, where Hermes
// looks for standing instructions. It takes the first kind it finds:
// .hermes.md, then HERMES.md, then AGENTS.md.
var profilePaths = map[string]string{
	"SOUL.md": "SOUL.md", "USER.md": "memories/USER.md",
	"HERMES.md": "HERMES.md", "AGENTS.md": "AGENTS.md", ".hermes.md": ".hermes.md",
	"MEMORY.md": "memories/MEMORY.md",
}

var profileOrder = []string{"SOUL.md", "USER.md", "HERMES.md", "AGENTS.md", ".hermes.md", "MEMORY.md"}

// optionalFiles are listed only when the agent has them.
var optionalFiles = map[string]bool{"AGENTS.md": true, ".hermes.md": true}

// The sample has none of these.
var managedOnly = map[string]bool{"HERMES.md": true, "USER.md": true, "AGENTS.md": true, ".hermes.md": true}

// How long a file may be, in bytes.
const (
	profileLimit = 64 << 10
	notesLimit   = 256 << 10
	skillLimit   = 1 << 20
)

var (
	archivedNote = regexp.MustCompile(`^memories/[^/.\x00-\x1f][^/\x00-\x1f]*\.md$`)
	skillFile    = regexp.MustCompile(`^skills/(?:[^/.\x00-\x1f][^/\x00-\x1f]*/){1,4}SKILL\.md$`)
)

type profileDocument struct {
	File     string `json:"file"`
	Content  string `json:"content"`
	Revision string `json:"revision"`
	Exists   bool   `json:"exists"`
	Section  string `json:"section,omitempty"` // identity, instructions, memory, skills
	Path     string `json:"path,omitempty"`    // where the agent finds it
	Managed  bool   `json:"managed,omitempty"` // has a part of Azaris', left out here
}

type profileStore struct {
	mu      sync.Mutex
	dir     string
	mode    string
	user    *agentUser // who owns dir
	sample  map[string]string
	history map[string][]profileRevision // replay only; managed history is on disk
	restart func() error
	saved   func() // the agent's chats should read its files again; may be nil
	scan    func(text string) []scanFinding
	live    bool                 // the agent has a computer whose files can be browsed
	changes []memoryChange       // replay only
	seen    map[string]fileStamp // what the last look found
}

func newProfileStore(dir, mode string, restart func() error) *profileStore {
	p := &profileStore{dir: dir, mode: mode, restart: restart, seen: map[string]fileStamp{}}
	if mode == "replay" {
		p.sample = map[string]string{"SOUL.md": "# Identity\n\nI help our team turn meeting notes into clear next steps. I keep summaries short and name the owner of each task.", "MEMORY.md": "# Team preferences\n\n- Share the action list first.\n- Use plain language and keep deadlines visible."}
		for _, skill := range curatedSkills {
			p.sample[skill.RelPath] = skill.Content
		}
	}
	return p
}

// place says where a file is under dir, and how long it may be.
func (p *profileStore) place(file string) (name string, limit int, ok bool) {
	if p.mode == "external" || (managedOnly[file] && p.mode != "managed") {
		return "", 0, false
	}
	name = profilePaths[file]
	switch {
	case name != "" && path.Dir(name) == "memories":
		return name, notesLimit, true
	case name != "":
		return name, profileLimit, true
	case archivedNote.MatchString(file) && p.mode == "managed" && file != "memories/MEMORY.md" && file != "memories/USER.md":
		return file, skillLimit, true
	case skillFile.MatchString(file) && (file == documentIndexFile || !strings.HasPrefix(file, documentSkillDir+"/")):
		return file, skillLimit, true
	}
	return "", 0, false
}

func (p *profileStore) supports(file string) bool {
	_, _, ok := p.place(file)
	return ok
}

func sectionOf(file string) string {
	switch {
	case file == "SOUL.md" || file == "USER.md":
		return "identity"
	case optionalFiles[file] || file == "HERMES.md":
		return "instructions"
	case strings.HasPrefix(file, "skills/"):
		return "skills"
	}
	return "memory"
}

func (p *profileStore) load(file string) (doc profileDocument, err error) {
	err = as(p.user, func() error {
		doc, err = p.loadFile(file)
		return err
	})
	return doc, err
}

func (p *profileStore) loadFile(file string) (profileDocument, error) {
	name, limit, ok := p.place(file)
	if !ok {
		return profileDocument{}, fs.ErrInvalid
	}
	doc := profileDocument{File: file, Section: sectionOf(file), Path: name}
	doc.Content, doc.Exists = p.sample[file]
	if p.mode == "managed" {
		doc.Path = filepath.Join(p.dir, name)
		root, err := os.OpenRoot(p.dir)
		if err != nil {
			return profileDocument{}, err
		}
		defer root.Close()
		// Refuse links even to other files in the same profile (including keys).
		if doc.Exists, err = plainFile(root, name); err != nil {
			return profileDocument{}, err
		}
		if doc.Exists {
			f, err := root.Open(name)
			if err != nil {
				return profileDocument{}, err
			}
			defer f.Close()
			data, err := io.ReadAll(io.LimitReader(f, int64(limit)+1))
			if err != nil || len(data) > limit || !utf8.Valid(data) {
				return profileDocument{}, fs.ErrInvalid
			}
			doc.Content = string(data)
			if file == "SOUL.md" {
				var managed string
				managed, doc.Content = splitSoul(doc.Content) // Azaris' own part is not for editing
				doc.Managed = managed != ""
				doc.Content = asLoaded(file, doc.Content)
			}
		}
	}
	doc.Revision = fmt.Sprintf("%x", sha256.Sum256([]byte(doc.Content)))
	return doc, nil
}

// plainFile reports whether name is a file reached through plain folders.
func plainFile(root *os.Root, name string) (bool, error) {
	parts := strings.Split(name, "/")
	for i := range parts {
		info, err := root.Lstat(strings.Join(parts[:i+1], "/"))
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if last := i == len(parts)-1; info.Mode()&os.ModeSymlink != 0 || info.IsDir() == last || (last && !info.Mode().IsRegular()) {
			return false, fs.ErrInvalid
		}
	}
	return true, nil
}

func (p *profileStore) save(doc profileDocument) error {
	err := as(p.user, func() error { return p.saveFile(doc) })
	if err == nil && p.saved != nil {
		p.saved()
	}
	return err
}

func (p *profileStore) saveFile(doc profileDocument) error {
	name, _, ok := p.place(doc.File)
	if !ok || doc.File == documentIndexFile {
		return fs.ErrInvalid
	}
	if p.mode == "replay" {
		p.sample[doc.File] = doc.Content
		return nil
	}
	root, err := os.OpenRoot(p.dir)
	if err != nil {
		return err
	}
	defer root.Close()
	if dir := path.Dir(name); dir != "." {
		if err := root.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	content := doc.Content
	if doc.File == "SOUL.md" {
		if old, err := root.ReadFile(name); err == nil {
			managed, _ := splitSoul(string(old))
			content = joinSoul(managed, content)
		}
	}
	return replaceFile(root, name, []byte(content))
}

// list is every file of the profile but its skills.
func (p *profileStore) list() ([]profileDocument, error) {
	files := []profileDocument{}
	names := slices.Clone(profileOrder)
	if p.mode == "managed" {
		_ = as(p.user, func() error {
			entries, err := os.ReadDir(filepath.Join(p.dir, "memories"))
			for _, e := range entries {
				if name := "memories/" + e.Name(); e.Type().IsRegular() && p.supports(name) {
					names = append(names, name)
				}
			}
			return err
		})
	}
	for _, name := range names {
		if !p.supports(name) {
			continue // only a running gateway reads it; the sample has none
		}
		doc, err := p.load(name)
		if err != nil && (optionalFiles[name] || strings.HasPrefix(name, "memories/")) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if doc.Exists || !optionalFiles[name] {
			files = append(files, doc)
		}
	}
	return files, nil
}

// Read just the section the owner chose. The full Files response contains
// the notebook and must never be used to assemble an export.
func (p *profileStore) transferSection(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeError(w, 405, "Use GET to review a profile section.")
		return
	}
	if p.mode != "managed" {
		writeError(w, 403, "Only Local and Live agents can export a profile.")
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	file := query.Get("file")
	if err != nil || len(query) != 1 || len(query["file"]) != 1 || (file != "SOUL.md" && file != "HERMES.md") {
		writeError(w, 400, "Choose identity or instructions.")
		return
	}
	p.mu.Lock()
	doc, err := p.load(file)
	p.mu.Unlock()
	if err != nil {
		writeError(w, 409, "Unable to read this profile section.")
		return
	}
	writeJSON(w, 200, map[string]string{"text": doc.Content})
}

func (p *profileStore) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if r.Method == http.MethodPost {
		p.serveSave(w, r)
		return
	}
	query := r.URL.Query()
	if file := query.Get("history"); file != "" {
		p.serveHistory(w, file, query.Get("revision"))
		return
	}
	if file := query.Get("file"); file != "" {
		p.serveFile(w, file)
		return
	}
	files := []profileDocument{}
	if p.mode != "external" {
		var err error
		if files, err = p.list(); err != nil {
			writeError(w, 500, "Could not read the profile.")
			return
		}
	}
	writeJSON(w, 200, map[string]any{"files": files, "mode": p.mode, "history": p.mode != "external", "live": p.live})
}

func (p *profileStore) serveFile(w http.ResponseWriter, file string) {
	if !p.supports(file) {
		writeError(w, 400, "Choose a supported file.")
		return
	}
	doc, err := p.load(file)
	if err != nil {
		writeError(w, 409, "This file can't be shown here. It may be too long, or not text.")
		return
	}
	writeJSON(w, 200, map[string]any{"file": doc})
}

// serveSave writes what the owner typed, or puts a version from the history
// back. The agent reads its files when a conversation starts, so nothing
// restarts here: the page offers that.
func (p *profileStore) serveSave(w http.ResponseWriter, r *http.Request) {
	var update struct {
		File     string `json:"file"`
		Content  string `json:"content"`
		Revision string `json:"revision"`
		Mode     string `json:"mode"`
		Restore  string `json:"restore"` // a revision's id
	}
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, skillLimit*6+1024)).Decode(&update)
	_, limit, ok := p.place(update.File)
	if update.Mode != "" && update.Mode != p.mode {
		writeError(w, 409, "Profile unavailable. Reload the page.")
		return
	}
	if update.File == documentIndexFile {
		writeError(w, 400, "The Documents page keeps this skill.")
		return
	}
	if err != nil || !ok || len(update.Content) > limit || !utf8.ValidString(update.Content) {
		writeError(w, 400, "This file can't be saved here. Keep the text under "+sizeText(int64(max(limit, profileLimit)))+".")
		return
	}
	p.observe(update.File) // an edit of the agent's own since the last look
	now, err := p.load(update.File)
	if err != nil {
		writeError(w, 409, "This file can't be changed here. It may be too long, or not text.")
		return
	}
	if update.Restore != "" {
		rev, err := p.revision(update.File, update.Restore)
		if err != nil {
			writeError(w, 404, "That version is no longer kept.")
			return
		}
		update.Content = rev.content
	} else if now.Revision != update.Revision {
		writeError(w, 409, "This file changed while you were editing. Copy your text, then open it again.")
		return
	}
	if list, err := p.revisions(update.File); err == nil && len(list) == 0 {
		_ = p.record(update.File, now.Content, "system")
	}
	if err := p.save(profileDocument{File: update.File, Content: update.Content}); err != nil {
		writeError(w, 500, "Could not save the file. Check the data volume.")
		return
	}
	// History is a convenience: a failure to keep it never blocks a save.
	_ = p.record(update.File, update.Content, "you")
	saved, err := p.load(update.File)
	if err != nil {
		writeError(w, 500, "Saved, but the file could not be read again.")
		return
	}
	p.see(update.File)
	writeJSON(w, 200, map[string]any{"file": saved, "mode": p.mode})
}

func (p *profileStore) serveHistory(w http.ResponseWriter, file, id string) {
	if !p.supports(file) {
		writeError(w, 400, "Choose a supported file.")
		return
	}
	if id == "" {
		p.observe(file)
		list, err := p.revisions(file)
		if err != nil {
			writeError(w, 500, "Could not read the file's history.")
			return
		}
		p.summarize(file, list)
		if len(list) > 0 {
			doc, err := p.load(file)
			newest, rerr := p.revision(file, list[0].ID)
			list[0].Current = err == nil && rerr == nil && doc.Content == newest.content
		}
		writeJSON(w, 200, map[string]any{"file": file, "revisions": list})
		return
	}
	rev, err := p.revision(file, id)
	if errors.Is(err, fs.ErrInvalid) && !revisionID.MatchString(id) {
		writeError(w, 400, "Choose a revision from the list.")
		return
	}
	if err != nil {
		writeError(w, 404, "That revision is no longer kept.")
		return
	}
	writeJSON(w, 200, map[string]any{"file": file, "id": rev.ID, "at": rev.At, "source": rev.Source, "content": rev.content})
}
