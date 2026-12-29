package main

// Bring over an agent the owner already runs somewhere else, from an archive
// of its .hermes folder. Its personality, notes, instructions and skills
// come along. Keys, sign-ins, chats and settings never do: they are left
// unread, except for the names of its connections, so the owner knows what
// to connect again.

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	importUpload   = 256 << 20
	importUnpacked = 64 << 20 // of the files that are kept
	importEntries  = 200_000
	importFile     = 1 << 20
	importReported = 50
)

var errNotAgent = plainError("This doesn't look like a .hermes folder. Make the file with the command above.")

type importReport struct {
	Persona  bool     `json:"persona"`
	Memories int      `json:"memories"`
	Skills   int      `json:"skills"`
	Files    int      `json:"files"`
	Skipped  []string `json:"skipped"`
	// Secret files were left out of its skills and notes for their names.
	Secret []string `json:"secret"`
	// Connections the agent had, by name, to set up again here.
	Connections []string `json:"connections"`
	// Profiles are other agents in the same folder.
	Profiles []string `json:"profiles"`
}

func init() {
	handle("/api/agent/import", route{upload: true, changes: true, event: "memory", serve: (*server).handleAgentImport})
}

// holdsKey says, by its name, that a file is left alone.
// A skill's own text and scripts may well be about tokens.
func holdsKey(rel string) bool {
	base := strings.ToLower(path.Base(rel))
	if strings.HasPrefix(rel, "skills/") && slices.Contains([]string{".md", ".py", ".sh", ".js", ".mjs", ".ts"}, path.Ext(base)) {
		return false
	}
	return slices.ContainsFunc([]string{"token", "secret", "credential", ".env"}, func(word string) bool { return strings.Contains(base, word) })
}

// importable says where a file of the .hermes folder goes, or "".
func importable(rel string) string {
	switch rel {
	case "SOUL.md", "HERMES.md", "memories/MEMORY.md", "memories/USER.md":
		return rel
	case "workspace/HERMES.md", "workspace/.hermes.md", "workspace/AGENTS.md":
		return "HERMES.md"
	}
	if rest, ok := strings.CutPrefix(rel, "memories/"); ok && strings.HasSuffix(rest, ".md") && !strings.HasPrefix(rest, ".") {
		return rel
	}
	if rest, ok := strings.CutPrefix(rel, "skills/"); ok && !strings.HasPrefix(rest, ".") && !strings.Contains(rest, "/.") {
		return rel
	}
	return ""
}

// unpack reads every file of a zip or a .tar.gz that keep wants.
func unpack(file io.ReaderAt, size int64, keep func(name string) bool, take func(name string, raw []byte)) error {
	var left int64 = importUnpacked
	read := func(name string, r io.Reader) error {
		raw, err := io.ReadAll(io.LimitReader(r, importFile+1))
		if err != nil {
			return err
		}
		if left -= int64(len(raw)); left < 0 {
			return plainError("This agent's notes and skills are too large to import.")
		}
		take(name, raw)
		return nil
	}
	clean := func(name string) string {
		name = path.Clean(strings.ReplaceAll(name, "\\", "/"))
		if path.IsAbs(name) || name == ".." || strings.HasPrefix(name, "../") {
			return ""
		}
		return name
	}
	head := make([]byte, 4)
	if _, err := file.ReadAt(head, 0); err != nil {
		return errNotAgent
	}
	if bytes.HasPrefix(head, []byte("PK")) {
		archive, err := zip.NewReader(file, size)
		if err != nil {
			return errNotAgent
		}
		if len(archive.File) > importEntries {
			return plainError("This file holds too many files to import.")
		}
		for _, f := range archive.File {
			name := clean(f.Name)
			if name == "" || !f.Mode().IsRegular() || !keep(name) {
				continue
			}
			r, err := f.Open()
			if err != nil {
				return errNotAgent
			}
			err = read(name, r)
			r.Close()
			if err != nil {
				return err
			}
		}
		return nil
	}
	in := io.Reader(io.NewSectionReader(file, 0, size))
	if head[0] == 0x1f && head[1] == 0x8b {
		gz, err := gzip.NewReader(bufio.NewReader(in))
		if err != nil {
			return errNotAgent
		}
		defer gz.Close()
		in = io.LimitReader(gz, 8<<30)
	}
	archive := tar.NewReader(in)
	for n := 0; ; n++ {
		h, err := archive.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return errNotAgent
		}
		if n > importEntries {
			return plainError("This file holds too many files to import.")
		}
		if name := clean(h.Name); name != "" && h.Typeflag == tar.TypeReg && keep(name) {
			if err := read(name, archive); err != nil {
				return err
			}
		}
	}
}

var agentMarkers = []string{"SOUL.md", "config.yaml", "memories/", "skills/", "state.db"}

// agentRoot finds the .hermes folder among the names: the shortest one that
// looks like it, since people pack the folder, its contents or their home.
func agentRoot(names []string) (string, bool) {
	best, found := "", false
	for _, name := range names {
		for _, marker := range agentMarkers {
			at := strings.Index("/"+name, "/"+marker)
			if at < 0 || (!strings.HasSuffix(marker, "/") && !strings.HasSuffix(name, marker)) {
				continue
			}
			root := strings.TrimSuffix(name[:at], "/")
			if inside := "/" + root + "/"; strings.Contains(inside, "/profiles/") || strings.Contains(inside, "/skills/") {
				continue
			}
			if !found || len(root) < len(best) {
				best, found = root, true
			}
		}
	}
	return best, found
}

var (
	profileName   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	yamlSection   = regexp.MustCompile(`^([a-z_]+):\s*$`)
	yamlEntryName = regexp.MustCompile(`^(?:  |\t)["']?([A-Za-z0-9][A-Za-z0-9 ._-]{0,40})["']?:`)
)

// connectionNames reads only the names under mcp_servers and platforms.
func connectionNames(config []byte) []string {
	names, in := []string{}, false
	for line := range strings.Lines(string(config)) {
		line = strings.TrimRight(line, "\r\n")
		if m := yamlSection.FindStringSubmatch(line); m != nil {
			in = m[1] == "mcp_servers" || m[1] == "platforms"
		} else if line != "" && line[0] != ' ' && line[0] != '\t' && line[0] != '#' {
			in = false
		} else if m := yamlEntryName.FindStringSubmatch(line); in && m != nil && !slices.Contains(names, m[1]) && len(names) < 40 {
			names = append(names, m[1])
		}
	}
	return names
}

type importedFile struct {
	to  string
	raw []byte
}

// planImport picks what to bring over for one agent of the archive: the main
// one, or the named profile.
func planImport(file io.ReaderAt, size int64, profile string) (files []importedFile, report importReport, err error) {
	report = importReport{Skipped: []string{}, Secret: []string{}, Connections: []string{}, Profiles: []string{}}
	names := []string{}
	if err := unpack(file, size, func(name string) bool { names = append(names, name); return false }, nil); err != nil {
		return nil, report, err
	}
	root, ok := agentRoot(names)
	if !ok {
		return nil, report, errNotAgent
	}
	under := func(name, dir string) (string, bool) {
		if dir == "" {
			return name, true
		}
		return strings.CutPrefix(name, dir+"/")
	}
	for _, name := range names {
		if rel, ok := under(name, root); ok {
			if rest, ok := strings.CutPrefix(rel, "profiles/"); ok {
				p, _, deep := strings.Cut(rest, "/")
				if deep && profileName.MatchString(p) && !slices.Contains(report.Profiles, p) {
					report.Profiles = append(report.Profiles, p)
				}
			}
		}
	}
	slices.Sort(report.Profiles)
	if profile != "" {
		if !slices.Contains(report.Profiles, profile) {
			return nil, report, plainError("This agent isn't in the file.")
		}
		root = path.Join(root, "profiles", profile)
	}
	skip := func(rel string) {
		if len(report.Skipped) < importReported {
			report.Skipped = append(report.Skipped, rel)
		}
	}
	taken := map[string]bool{}
	err = unpack(file, size, func(name string) bool {
		rel, ok := under(name, root)
		if ok && importable(rel) != "" && holdsKey(rel) {
			if len(report.Secret) < importReported {
				report.Secret = append(report.Secret, rel)
			}
			return false
		}
		return ok && (importable(rel) != "" || rel == "config.yaml")
	}, func(name string, raw []byte) {
		rel, _ := under(name, root)
		if rel == "config.yaml" {
			report.Connections = connectionNames(raw)
			return
		}
		to := importable(rel)
		if len(raw) > importFile || !utf8.Valid(raw) || (profileFile(to) != "" && len(raw) > profileLimit) || taken[to] {
			skip(rel)
			return
		}
		// Skills live one folder deep here. A loose one joins "imported".
		if parts := strings.Split(to, "/"); parts[0] == "skills" && slices.Contains(names, path.Join(root, "skills", parts[1], "SKILL.md")) {
			to = "skills/imported/" + strings.TrimPrefix(to, "skills/")
		}
		taken[to] = true
		files = append(files, importedFile{to, raw})
	})
	if err == nil && len(files) == 0 {
		err = plainError("There is nothing to import: no notes, instructions or skills.")
	}
	return files, report, err
}

// profileFile is the name Files knows it by, or "".
func profileFile(to string) string {
	for name, at := range profilePaths {
		if at == to {
			return name
		}
	}
	return ""
}

func (s *server) importAgent(files []importedFile, report *importReport) error {
	store := s.workspace.files
	store.mu.Lock()
	defer store.mu.Unlock()
	for _, f := range files {
		name := profileFile(f.to)
		if name == "" {
			continue
		}
		text := string(f.raw)
		if name == "SOUL.md" {
			_, text = splitSoul(text) // another Azaris' own part
			if strings.HasPrefix(strings.TrimSpace(text), hermesDefaultSoul) {
				continue
			}
		}
		store.observe(name) // what the agent had, in its history
		if err := store.save(profileDocument{File: name, Content: text}); err != nil {
			return err
		}
		_ = store.record(name, text, "you")
		store.see(name)
		switch name {
		case "SOUL.md":
			report.Persona = true
		case "HERMES.md":
			report.Files++
		default:
			report.Memories++
		}
	}
	var added []importedFile
	err := as(store.user, func() error {
		root, err := os.OpenRoot(store.dir)
		if err != nil {
			return err
		}
		defer root.Close()
		for _, f := range files {
			if profileFile(f.to) != "" {
				continue
			}
			if _, err := root.Lstat(f.to); err == nil {
				report.Skipped = append(report.Skipped, f.to) // never over what it has
				continue
			}
			if err := root.MkdirAll(path.Dir(f.to), 0o700); err != nil {
				return err
			}
			if err := root.WriteFile(f.to, f.raw, 0o600); err != nil {
				return err
			}
			added = append(added, f)
			switch {
			case path.Base(f.to) == "SKILL.md":
				report.Skills++
			case strings.HasPrefix(f.to, "memories/"):
				report.Memories++
			}
		}
		return nil
	})
	for _, f := range added {
		if store.supports(f.to) {
			_ = store.record(f.to, string(f.raw), "you")
			store.see(f.to)
		}
	}
	return err
}

func (s *server) handleAgentImport(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodPost) {
		return
	}
	if s.workspace.files.mode != "managed" {
		writeError(w, 403, "Only Local and Live agents can import a profile.")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, importUpload)
	file, header, err := r.FormFile("file")
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		writeError(w, 413, "This file is over 256 MB. Make it with the command above, which leaves out what isn't needed.")
		return
	}
	if err != nil {
		writeError(w, 400, "Choose the file the command made.")
		return
	}
	defer file.Close()
	files, report, err := planImport(file, header.Size, r.FormValue("profile"))
	var plain plainError
	if errors.As(err, &plain) {
		writeError(w, 422, plain.Error())
		return
	}
	if err == nil {
		err = s.importAgent(files, &report)
	}
	if err != nil {
		writeError(w, 500, "Could not save the imported agent. Check the data volume.")
		return
	}
	if err := s.agents.apps.relink(report.Connections); err != nil {
		log.Printf("import: could not note the old connections (%T)", err)
	}
	if restart := s.workspace.files.restart; restart != nil {
		if err := restart(); err != nil {
			writeError(w, 503, "Imported. Restart your agent to use it.")
			return
		}
	}
	writeJSON(w, 200, report)
}
