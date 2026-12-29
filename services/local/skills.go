package main

// The skills an agent has: every folder with a SKILL.md under skills/ in its
// Hermes folder. Hermes brings its own set, Azaris adds a few, the agent
// writes more, and the owner can share one with all agents (skills_shared.go).
// Reading and editing one goes through the files store, like any other file.

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	bundledManifest = "skills/.bundled_manifest" // Hermes' list of what it brought
	skillsSeeded    = ".azaris/skills-added"
	maxSkillFiles   = 500
	maxSkillBytes   = 32 << 20
)

// hermesSkills is where the image keeps the skills Hermes comes with.
var hermesSkills = "/opt/hermes/skills"

type skillView struct {
	ID        string `json:"id"`  // the folder's name, and its command
	Dir       string `json:"dir"` // under skills/
	Name      string `json:"name"`
	Summary   string `json:"summary"`
	Command   string `json:"command"`
	File      string `json:"file"`   // for /api/files
	Origin    string `json:"origin"` // shared, local or bundled
	Managed   bool   `json:"managed,omitempty"`
	Installed bool   `json:"installed"`
	Status    string `json:"status"`
}

type removedSkill struct {
	ID     string `json:"id"`
	Dir    string `json:"dir"`
	Origin string `json:"origin"` // shared or bundled
}

type skillsResponse struct {
	Mode      string         `json:"mode"`
	CanManage bool           `json:"canManage"`
	CanShare  bool           `json:"canShare"`
	Skills    []skillView    `json:"skills"`
	Removed   []removedSkill `json:"removed"`
	Results   []shareResult  `json:"results,omitempty"`
}

type skillStore struct {
	files  *profileStore
	agent  string // its id
	hands  bool   // the agent has tools, so Hermes' own skills are of use
	shared *sharedSkills
	agents *agentRegistry
}

func newSkillStore(files *profileStore) *skillStore { return &skillStore{files: files} }

// serveSkills makes the store part of an agent.
func (s *server) serveSkills(files *profileStore, m *managedRuntime) *skillStore {
	return &skillStore{files: files, agent: s.id, hands: m.computer != nil, shared: s.agents.skills, agents: s.agents}
}

// frontmatter reads the name and description a SKILL.md starts with.
func frontmatter(text string) (name, description string, platforms []string) {
	rest, ok := strings.CutPrefix(strings.ReplaceAll(text, "\r\n", "\n"), "---\n")
	head, _, found := strings.Cut(rest, "\n---")
	if !ok || !found {
		return "", "", nil
	}
	field := ""
	for line := range strings.Lines(head) {
		line = strings.TrimRight(line, "\n")
		if strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t") {
			if field == "description" {
				description = strings.TrimSpace(description + " " + strings.TrimSpace(line))
			}
			continue
		}
		key, value, _ := strings.Cut(line, ":")
		field, value = strings.TrimSpace(key), strings.TrimSpace(value)
		if len(value) > 1 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0] {
			value = value[1 : len(value)-1]
		}
		switch field {
		case "name":
			name = value
		case "description":
			if description = value; strings.HasPrefix(value, "|") || strings.HasPrefix(value, ">") {
				description = ""
			}
		case "platforms":
			for one := range strings.SplitSeq(strings.Trim(value, "[]"), ",") {
				if one = strings.Trim(strings.TrimSpace(one), `"'`); one != "" {
					platforms = append(platforms, one)
				}
			}
		}
	}
	return name, description, platforms
}

func curatedAt(dir string) (curatedSkill, bool) {
	skill, ok := curatedSkillByID[path.Base(dir)]
	return skill, ok && skill.RelPath == "skills/"+dir+"/SKILL.md"
}

// bundledNames are the skills Hermes has given this agent, still there or not.
func bundledNames(root *os.Root) map[string]bool {
	names := map[string]bool{}
	if ok, err := plainFile(root, bundledManifest); !ok || err != nil {
		return names
	}
	raw, _ := root.ReadFile(bundledManifest)
	for line := range strings.Lines(string(raw)) {
		if name, _, ok := strings.Cut(strings.TrimSpace(line), ":"); ok {
			names[name] = true
		}
	}
	return names
}

// skillDirs finds every skill folder, by its path under skills/.
func skillDirs(root *os.Root) (dirs []string) {
	_ = fs.WalkDir(root.FS(), "skills", func(name string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		if name != "skills" && strings.HasPrefix(d.Name(), ".") {
			return fs.SkipDir
		}
		if ok, _ := plainFile(root, name+"/SKILL.md"); ok && name != "skills" {
			dirs = append(dirs, strings.TrimPrefix(name, "skills/"))
			return fs.SkipDir
		}
		if strings.Count(name, "/") >= 4 {
			return fs.SkipDir
		}
		return nil
	})
	return dirs
}

// view describes one skill, or reports that this agent has no use for it.
func (s *skillStore) view(dir, text string, bundled map[string]bool) (skillView, bool) {
	id := path.Base(dir)
	name, summary, platforms := frontmatter(text)
	v := skillView{
		ID: id, Dir: dir, Name: name, Summary: summary, Command: "/" + id, File: "skills/" + dir + "/SKILL.md",
		Origin: "local", Managed: dir == documentSkill, Installed: true, Status: "installed",
	}
	if v.Name == "" {
		v.Name = id
	}
	curated, ours := curatedAt(dir)
	switch {
	case s.shared != nil && s.shared.has(dir, s.agent):
		v.Origin = "shared"
	case ours:
		v.Origin, v.Name = "bundled", curated.Name
	case v.Managed:
		v.Origin = "bundled"
	case bundled[id] || bundled[name]:
		v.Origin = "bundled"
		if !s.hands || (len(platforms) > 0 && !slices.Contains(platforms, "linux")) {
			return v, false
		}
	}
	return v, true
}

func (s *skillStore) snapshot() (resp skillsResponse, err error) {
	resp = skillsResponse{Mode: s.files.mode, CanManage: s.files.mode != "external", Skills: []skillView{}, Removed: []removedSkill{}}
	here := map[string]bool{}
	bundled := map[string]bool{}
	switch s.files.mode {
	case "replay":
		s.files.mu.Lock()
		for file, text := range s.files.sample {
			if dir, ok := strings.CutPrefix(path.Dir(file), "skills/"); ok {
				v, _ := s.view(dir, text, nil)
				resp.Skills, here[dir] = append(resp.Skills, v), true
			}
		}
		s.files.mu.Unlock()
	case "managed":
		resp.CanShare = s.shared != nil && s.agents != nil && len(s.agents.servers()) > 1
		err = as(s.files.user, func() error {
			root, err := os.OpenRoot(s.files.dir)
			if err != nil {
				return err
			}
			defer root.Close()
			bundled = bundledNames(root)
			for _, dir := range skillDirs(root) {
				f, err := root.Open("skills/" + dir + "/SKILL.md")
				if err != nil {
					continue
				}
				head, _ := io.ReadAll(io.LimitReader(f, 16<<10))
				f.Close()
				here[dir] = true
				if v, ok := s.view(dir, string(head), bundled); ok {
					resp.Skills = append(resp.Skills, v)
				}
				name, _, _ := frontmatter(string(head))
				delete(bundled, name)
				delete(bundled, path.Base(dir))
			}
			return nil
		})
	default:
		return resp, nil
	}
	for _, skill := range curatedSkills {
		if dir := path.Dir(strings.TrimPrefix(skill.RelPath, "skills/")); !here[dir] {
			resp.Removed = append(resp.Removed, removedSkill{skill.ID, dir, "bundled"})
		}
	}
	if s.hands {
		for _, dir := range hermesDirs() {
			if bundled[path.Base(dir)] && !here[dir] {
				resp.Removed = append(resp.Removed, removedSkill{path.Base(dir), dir, "bundled"})
			}
		}
	}
	if s.shared != nil {
		resp.Removed = append(resp.Removed, s.shared.missing(s.agent)...)
	}
	slices.SortFunc(resp.Skills, func(a, b skillView) int { return strings.Compare(a.Dir, b.Dir) })
	slices.SortFunc(resp.Removed, func(a, b removedSkill) int { return strings.Compare(a.ID, b.ID) })
	return resp, err
}

// hermesDirs are the skills in the image that can work on this system.
func hermesDirs() (dirs []string) {
	root, err := os.OpenRoot(filepath.Dir(hermesSkills))
	if err != nil {
		return nil
	}
	defer root.Close()
	for _, dir := range skillDirs(root) {
		raw, _ := root.ReadFile("skills/" + dir + "/SKILL.md")
		if _, _, platforms := frontmatter(string(raw)); len(platforms) == 0 || slices.Contains(platforms, "linux") {
			dirs = append(dirs, dir)
		}
	}
	return dirs
}

// own are the files of skills that are neither Hermes' nor Azaris', the ones
// whose changes are worth a history.
func (s *skillStore) own() (files []string) {
	resp, err := s.snapshot()
	if err != nil {
		return nil
	}
	for _, v := range resp.Skills {
		if v.Origin != "bundled" {
			files = append(files, v.File)
		}
	}
	return files
}

// find returns the text of the skill a command names.
func (s *skillStore) find(id string) (skillView, string, bool) {
	resp, err := s.snapshot()
	if err != nil {
		return skillView{}, "", false
	}
	for _, v := range resp.Skills {
		if strings.EqualFold(v.ID, id) && !v.Managed {
			s.files.mu.Lock()
			doc, err := s.files.load(v.File)
			s.files.mu.Unlock()
			return v, doc.Content, err == nil
		}
	}
	return skillView{}, "", false
}

// seed gives a new agent Azaris' own skills. The demo store's stays out.
func (s *skillStore) seed() error {
	return as(s.files.user, func() error {
		root, err := os.OpenRoot(s.files.dir)
		if err != nil {
			return err
		}
		defer root.Close()
		if _, err := root.Lstat(skillsSeeded); !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if _, err := root.Lstat("skills"); errors.Is(err, fs.ErrNotExist) {
			for _, skill := range curatedSkills {
				if skill.ID != "store-briefing" {
					if err := putSkill(root, path.Dir(skill.RelPath), skillTree{"SKILL.md": {data: []byte(skill.Content)}}); err != nil {
						return err
					}
				}
			}
		} else if err != nil {
			return err
		}
		if err := root.MkdirAll(path.Dir(skillsSeeded), 0o700); err != nil {
			return err
		}
		return replaceFile(root, skillsSeeded, nil)
	})
}

// A skillTree is a skill's files by their path inside its folder.
type skillTree map[string]skillPart

type skillPart struct {
	data []byte
	run  bool // it may be started as a program
	time time.Time
}

func (t skillTree) hash() string {
	names := []string{}
	for name := range t {
		names = append(names, name)
	}
	slices.Sort(names)
	h := sha256.New()
	for _, name := range names {
		fmt.Fprintf(h, "%q %t %d\n", name, t[name].run, len(t[name].data))
		h.Write(t[name].data)
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

func (t skillTree) changed() (last time.Time) {
	for _, part := range t {
		if part.time.After(last) {
			last = part.time
		}
	}
	return last
}

var errSkillSize = plainError("This skill is too large to copy.")

// readSkill reads the plain files in a skill's folder. nil means it isn't there.
func readSkill(root *os.Root, dir string) (skillTree, error) {
	if ok, err := plainFile(root, dir+"/SKILL.md"); !ok {
		return nil, err
	}
	tree, size := skillTree{}, 0
	err := fs.WalkDir(root.FS(), dir, func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && (d.Name() == "__pycache__" || d.Name() == "node_modules" || d.Name() == ".git") {
			return fs.SkipDir
		}
		if !d.Type().IsRegular() || strings.HasPrefix(d.Name(), ".azaris-") {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if size += int(info.Size()); size > maxSkillBytes || len(tree) >= maxSkillFiles {
			return errSkillSize
		}
		data, err := root.ReadFile(name)
		if err != nil {
			return err
		}
		tree[strings.TrimPrefix(name, dir+"/")] = skillPart{data, info.Mode()&0o100 != 0, info.ModTime()}
		return nil
	})
	return tree, err
}

// putSkill makes the folder hold exactly tree.
func putSkill(root *os.Root, dir string, tree skillTree) error {
	old, err := readSkill(root, dir)
	if err != nil {
		return err
	}
	for name, part := range tree {
		full := dir + "/" + name
		if err := root.MkdirAll(path.Dir(full), 0o700); err != nil {
			return err
		}
		if err := replaceFile(root, full, part.data); err != nil {
			return err
		}
		if part.run {
			if err := root.Chmod(full, 0o700); err != nil {
				return err
			}
		}
	}
	for name := range old {
		if _, keep := tree[name]; !keep {
			_ = root.Remove(dir + "/" + name)
		}
	}
	return nil
}

func dropSkill(root *os.Root, dir string) error {
	if err := root.RemoveAll(dir); err != nil {
		return err
	}
	if parent := path.Dir(dir); parent != "skills" {
		_ = root.Remove(parent) // only when empty
	}
	return nil
}

func (s *skillStore) inHome(fn func(root *os.Root) error) error {
	return as(s.files.user, func() error {
		root, err := os.OpenRoot(s.files.dir)
		if err != nil {
			return err
		}
		defer root.Close()
		return fn(root)
	})
}

// bundledTree is a fresh copy of a skill that comes with every agent.
func bundledTree(dir string) (skillTree, error) {
	if skill, ok := curatedAt(dir); ok {
		return skillTree{"SKILL.md": {data: []byte(skill.Content)}}, nil
	}
	if !slices.Contains(hermesDirs(), dir) {
		return nil, plainError("This skill isn't one of Azaris'.")
	}
	root, err := os.OpenRoot(filepath.Dir(hermesSkills))
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return readSkill(root, "skills/"+dir)
}

func (s *skillStore) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	var results []shareResult
	if r.Method == http.MethodPost {
		var req struct {
			Action string `json:"action"` // add, remove, share or unshare
			Dir    string `json:"dir"`
			Mode   string `json:"mode"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
			writeError(w, 400, "Choose a skill and what to do with it.")
			return
		}
		if s.files.mode == "external" {
			writeError(w, 403, "Skills are managed where this agent's Hermes runs.")
			return
		}
		if req.Mode != "" && req.Mode != s.files.mode {
			writeError(w, 409, "The workspace changed. Reload the page.")
			return
		}
		if !skillFile.MatchString("skills/" + req.Dir + "/SKILL.md") {
			writeError(w, 400, "Unknown skill.")
			return
		}
		var err error
		if results, err = s.change(req.Action, req.Dir); err != nil {
			var plain plainError
			if errors.As(err, &plain) {
				writeError(w, 409, plain.Error())
			} else {
				writeError(w, 500, "The skill could not be changed. Check the data volume.")
			}
			return
		}
	}
	resp, err := s.snapshot()
	if err != nil {
		writeError(w, 500, "Could not read this agent's skills.")
		return
	}
	resp.Results = results
	writeJSON(w, 200, resp)
}

func (s *skillStore) change(action, dir string) ([]shareResult, error) {
	resp, err := s.snapshot()
	if err != nil {
		return nil, err
	}
	at := slices.IndexFunc(resp.Skills, func(v skillView) bool { return v.Dir == dir })
	if action == "add" {
		i := slices.IndexFunc(resp.Removed, func(v removedSkill) bool { return v.Dir == dir })
		if i < 0 {
			return nil, plainError("This skill is already here.")
		}
		if resp.Removed[i].Origin == "shared" {
			return nil, s.shared.include(s.agents, s.agent, dir)
		}
		tree, err := bundledTree(dir)
		if err != nil {
			return nil, err
		}
		if s.files.mode == "replay" {
			s.files.mu.Lock()
			defer s.files.mu.Unlock()
			s.files.sample["skills/"+dir+"/SKILL.md"] = string(tree["SKILL.md"].data)
			return nil, nil
		}
		return nil, s.done(s.inHome(func(root *os.Root) error { return putSkill(root, "skills/"+dir, tree) }))
	}
	if at < 0 {
		return nil, plainError("This skill is no longer on this agent.")
	}
	skill := resp.Skills[at]
	if skill.Managed {
		return nil, plainError("The Documents page keeps this skill.")
	}
	switch action {
	case "remove":
		if s.files.mode == "replay" {
			s.files.mu.Lock()
			defer s.files.mu.Unlock()
			delete(s.files.sample, skill.File)
			return nil, nil
		}
		if skill.Origin == "shared" {
			return nil, s.shared.exclude(s.agents, s.agent, dir)
		}
		return nil, s.done(s.inHome(func(root *os.Root) error { return dropSkill(root, "skills/"+dir) }))
	case "share":
		if !resp.CanShare || skill.Origin != "local" {
			return nil, plainError("Only a skill of this agent's own can be shared, and only with other agents.")
		}
		return s.shared.share(s.agents, s.agent, dir)
	case "unshare":
		if skill.Origin != "shared" {
			return nil, plainError("This skill isn't shared.")
		}
		return s.shared.unshare(s.agents, s.agent, dir)
	}
	return nil, plainError("Choose add, remove, share or unshare.")
}

// done has the agent's conversations read its list of skills again.
func (s *skillStore) done(err error) error {
	if err == nil && s.files.saved != nil {
		s.files.saved()
	}
	return err
}
