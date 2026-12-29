package main

// Names, folders and listings of the document library, and the files the
// agent and the owner handed each other in chat.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const docNewFolderDepth = 5

// mime is the type a document is served as.
func (m docMeta) mime() string {
	if t := docTypes[m.Type].mime; t != "" {
		return t
	}
	return typeByName(m.Name, nil)
}

// slugOf keeps the letters and numbers of any language and turns the rest
// into dashes. A name longer than most ends in a short code, because a file
// replaces the one of its name: two long names must not become one. Lengths
// are in UTF-16 units and the code is FNV-1a, as in the page's library.ts.
func slugOf(text string, most int) string {
	var b strings.Builder
	gap := false
	for _, r := range strings.ToLower(text) {
		switch {
		case unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r) && b.Len() > 0 && !gap:
			if gap && b.Len() > 0 {
				b.WriteByte('-')
			}
			gap = false
			b.WriteRune(r)
		default:
			gap = true
		}
	}
	slug, size := b.String(), 0
	if len(utf16.Encode([]rune(slug))) <= most {
		return slug
	}
	for i, r := range slug {
		if size += utf16.RuneLen(r); size > most-7 {
			return strings.TrimRight(slug[:i], "-") + "-" + nameCode(slug)
		}
	}
	return slug
}

func nameCode(text string) string {
	h := fnv.New32a()
	io.WriteString(h, text)
	return fmt.Sprintf("%06x", h.Sum32()&0xffffff)
}

// docSlug is the name a document is kept under: "Q3 Report (final).PDF"
// becomes "q3-report-final.pdf". It leaves a name it made as it is.
func docSlug(name string) string {
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	slug := slugOf(base, 64)
	if slug == "" {
		slug = "document-" + nameCode(base)
	}
	return slug + strings.ToLower(ext)
}

// folderName matches a folder to the ones there are. A part that doesn't
// exist yet gets a simple name; an older folder keeps the one it has.
func (d *documentStore) folderName(folder string) string {
	if folder == "" {
		return ""
	}
	known := d.allFolders()
	at := ""
	for i, part := range strings.Split(folder, "/") {
		next := strings.TrimPrefix(at+"/"+part, "/")
		if !slices.Contains(known, next) {
			if i >= docNewFolderDepth {
				break // anything deeper lands in the deepest
			}
			slug := slugOf(part, 40)
			if slug == "" {
				slug = "folder-" + nameCode(part)
			}
			next = strings.TrimPrefix(at+"/"+slug, "/")
		}
		at = next
	}
	return at
}

// allFolders are the folders made on the page and those that hold a file,
// each with its parents.
func (d *documentStore) allFolders() []string {
	seen := map[string]bool{}
	add := func(folder string) {
		for folder != "" && !seen[folder] {
			seen[folder] = true
			folder = folder[:max(0, strings.LastIndexByte(folder, '/'))]
		}
	}
	for _, f := range d.folders {
		add(f)
	}
	for _, m := range d.docs {
		if m.Kind == "reference" {
			add(m.Folder)
		}
	}
	out := make([]string, 0, len(seen))
	for f := range seen {
		out = append(out, f)
	}
	sort.Strings(out)
	return out
}

func (d *documentStore) listing() map[string]any {
	views := make([]docView, 0, len(d.docs))
	for _, m := range d.docs {
		views = append(views, m.view())
	}
	return map[string]any{"documents": views, "folders": d.allFolders()}
}

func (d *documentStore) saveFolders() error {
	raw, err := json.Marshal(d.folders)
	if err != nil {
		return err
	}
	return d.writeAtomic("folders.json", raw)
}

func inFolder(path, folder string) bool {
	return path == folder || strings.HasPrefix(path, folder+"/")
}

// serveFolder makes a folder, or deletes one with everything in it. Caller
// holds mu and has opened.
func (d *documentStore) serveFolder(w http.ResponseWriter, req docActionRequest) {
	folder, err := sanitizeDocFolder(req.Folder)
	if err != nil || folder == "" {
		writeError(w, http.StatusBadRequest, "Choose a folder name.")
		return
	}
	before := slices.Clone(d.folders)
	if req.Action == "folder" {
		if parent := filepath.Dir(folder); parent != "." && strings.Count(d.folderName(parent), "/")+1 >= docNewFolderDepth {
			writeError(w, http.StatusBadRequest, "Folders can be nested up to 5 levels deep.")
			return
		}
		folder = d.folderName(folder)
		if !slices.Contains(d.folders, folder) {
			d.folders = append(d.folders, folder)
			if len(d.folders) > docMaxCount {
				err = errors.New("too many")
			}
		}
		if err == nil {
			err = d.saveFolders()
		}
		if err != nil {
			d.folders = before
			writeError(w, http.StatusInternalServerError, "The folder could not be created.")
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{"folder": folder})
		return
	}
	if !slices.Contains(d.allFolders(), folder) {
		writeError(w, http.StatusNotFound, "This folder no longer exists.")
		return
	}
	docs := d.docs
	var kept, gone []docMeta
	for _, m := range docs {
		if m.Kind == "reference" && inFolder(m.Folder, folder) {
			gone = append(gone, m)
		} else {
			kept = append(kept, m)
		}
	}
	d.docs = kept
	if err := d.saveIndex(); err != nil {
		d.docs = docs
		writeError(w, http.StatusInternalServerError, "The folder could not be deleted.")
		return
	}
	d.folders = slices.DeleteFunc(d.folders, func(f string) bool { return inFolder(f, folder) })
	// Its parent stays, even when this was all it held.
	if parent := filepath.Dir(folder); parent != "." && !slices.Contains(d.allFolders(), parent) {
		d.folders = append(d.folders, parent)
	}
	err = d.saveFolders()
	for _, m := range gone {
		d.dropBlobs(m.ID)
	}
	d.updateAgent()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "The files are gone, but the folder could not be deleted.")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "deleted": folder})
}

// keep lists a file the agent handed over. The chat has its own copy, which
// goes when the chat is deleted; this one stays.
func (d *documentStore) keep(name, path string, size int64) error {
	name, err := sanitizeDocName(name)
	if err != nil {
		return err
	}
	typ := anyDocType
	switch ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(name)), "."); ext {
	case "txt", "md", "csv", "pdf", "docx", "png", "jpeg":
		typ = ext
	case "jpg":
		typ = "jpeg"
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.open(); err != nil {
		return err
	}
	m := docMeta{ID: randomID(), Name: name, Kind: "output", Size: size, CreatedAt: time.Now().UTC().Format(time.RFC3339), Type: typ}
	if err := linkOrCopy(path, d.blob(m.ID)); err != nil {
		return err
	}
	d.docs = append([]docMeta{m}, d.docs...)
	if err := d.saveIndex(); err != nil {
		d.docs = d.docs[1:]
		d.dropBlobs(m.ID)
		return err
	}
	return nil
}

// linkOrCopy keeps one copy of a large file on the disk when it can. Neither
// name is ever written to again.
func linkOrCopy(from, to string) error {
	if os.Link(from, to) == nil {
		return nil
	}
	src, err := os.Open(from)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(dst, src)
	if err = errors.Join(err, dst.Close()); err != nil {
		os.Remove(to)
	}
	return err
}

type chatUpload struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	CreatedAt string `json:"createdAt"`
}

// chatUploads lists what the owner attached in chat, newest first.
func (s *server) chatUploads() []chatUpload {
	out := []chatUpload{}
	dir := s.filesDir()
	entries, err := os.ReadDir(dir)
	if dir == "" || err != nil {
		return out
	}
	for _, e := range entries {
		id, isMeta := strings.CutSuffix(e.Name(), ".json")
		if !isMeta || !sessionIDRE.MatchString(id) {
			continue
		}
		file, err := readStored(dir, id)
		info, statErr := os.Stat(filepath.Join(dir, id))
		if err != nil || statErr != nil || file.By != "you" || file.Chat == "" {
			continue // the agent's, or never sent
		}
		out = append(out, chatUpload{file.ID, file.Name, file.Size, info.ModTime().UTC().Format(time.RFC3339)})
	}
	sort.SliceStable(out, func(a, b int) bool { return out[a].CreatedAt > out[b].CreatedAt })
	return out
}

func (s *server) handleDocuments(w http.ResponseWriter, r *http.Request) {
	d := s.workspace.documents
	if r.Method != http.MethodGet || r.URL.RawQuery != "" && r.URL.Query().Get("id") != "" {
		d.ServeHTTP(w, r)
		return
	}
	d.mu.Lock()
	err := d.open()
	var list map[string]any
	if err == nil {
		list = d.listing()
	}
	d.mu.Unlock()
	if err != nil {
		d.ServeHTTP(w, r) // says what is wrong
		return
	}
	list["uploads"] = s.chatUploads()
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, list)
}

func isUTF16(data []byte) bool {
	return bytes.HasPrefix(data, []byte{0xFF, 0xFE}) || bytes.HasPrefix(data, []byte{0xFE, 0xFF})
}

// decodeText reads the encodings text files really come in. A file that is
// not UTF-8 is taken for the usual Windows one.
func decodeText(data []byte) string {
	if isUTF16(data) {
		big := data[0] == 0xFE
		units := make([]uint16, 0, len(data)/2)
		for i := 2; i+1 < len(data); i += 2 {
			if big {
				units = append(units, uint16(data[i])<<8|uint16(data[i+1]))
			} else {
				units = append(units, uint16(data[i+1])<<8|uint16(data[i]))
			}
		}
		return string(utf16.Decode(units))
	}
	data = bytes.TrimPrefix(data, []byte("\xEF\xBB\xBF"))
	if utf8.Valid(data) {
		return string(data)
	}
	var b strings.Builder
	for _, c := range data {
		if c >= 0x80 && c < 0xA0 {
			b.WriteRune(windows1252[c-0x80])
		} else {
			b.WriteRune(rune(c))
		}
	}
	return b.String()
}

var windows1252 = [32]rune{'€', ' ', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', ' ', 'Ž', ' ',
	' ', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', ' ', 'ž', 'Ÿ'}
