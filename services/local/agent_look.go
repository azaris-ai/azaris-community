package main

// How an agent looks and what it is for: the face, letter, emoji or picture
// in place of its avatar, the badge beside its name, and its job, which the
// agent keeps up to date itself from what its owner tells it.

import (
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

const (
	badgeRunes   = 24
	jobRunes     = 6000
	pictureLimit = 2 << 20
)

// agentLook is the optional part of an agent's profile. Rosters written
// before it existed simply have none.
type agentLook struct {
	Emoji  string `json:"emoji,omitempty"`
	Letter bool   `json:"letter,omitempty"`
	Avatar string `json:"avatar,omitempty"` // names the picture's version; the file is beside the roster
	Label  string `json:"label,omitempty"`  // the badge
	Job    string `json:"job,omitempty"`
}

// lookChange holds only what a request wants different.
type lookChange struct {
	Emoji  *string `json:"emoji"`
	Letter *bool   `json:"letter"`
	Avatar *string `json:"avatar"` // only "": a picture arrives at /api/agents/avatar
	Label  *string `json:"label"`
	Job    *string `json:"job"` // only "": the agent writes it
}

func (l agentLook) valid() bool {
	return utf8.RuneCountInString(l.Emoji) <= 16 && !strings.ContainsFunc(l.Emoji, func(r rune) bool {
		return unicode.IsControl(r) || (unicode.IsLetter(r) && r != 'ℹ') || unicode.IsSpace(r)
	}) &&
		utf8.RuneCountInString(l.Label) <= badgeRunes && !strings.ContainsFunc(l.Label, unicode.IsControl) &&
		utf8.RuneCountInString(l.Job) <= jobRunes && (l.Avatar == "" || agentIDPattern.MatchString(l.Avatar))
}

func (l agentLook) with(c lookChange) (agentLook, error) {
	if c.Emoji != nil {
		l.Emoji = strings.TrimSpace(*c.Emoji)
	}
	if c.Letter != nil {
		l.Letter = *c.Letter
	}
	if c.Avatar != nil {
		if *c.Avatar != "" {
			return l, errors.New("Upload the picture on its own.")
		}
		l.Avatar = ""
	}
	if c.Label != nil {
		l.Label = strings.Join(strings.Fields(*c.Label), " ")
	}
	if c.Job != nil {
		if *c.Job != "" {
			return l, errors.New("Tell your agent what to do in chat, and it'll remember.")
		}
		l.Job = ""
	}
	if !l.valid() {
		return l, errors.New("Choose one emoji and a badge of up to 24 characters.")
	}
	return l, nil
}

// pictures are kept beside the roster, or in memory without a data folder.
type pictures struct {
	mu     sync.Mutex
	memory map[string][]byte
}

func (r *agentRegistry) pictureFile(id string) string {
	return filepath.Join(r.dir, managedStateDir, "avatars", id)
}

func (r *agentRegistry) picture(id string) ([]byte, error) {
	if r.mode != "managed" {
		r.pictures.mu.Lock()
		defer r.pictures.mu.Unlock()
		if raw := r.pictures.memory[id]; raw != nil {
			return raw, nil
		}
		return nil, fs.ErrNotExist
	}
	return os.ReadFile(r.pictureFile(id))
}

func (r *agentRegistry) keepPicture(id string, raw []byte) error {
	if r.mode != "managed" {
		r.pictures.mu.Lock()
		defer r.pictures.mu.Unlock()
		if r.pictures.memory == nil {
			r.pictures.memory = map[string][]byte{}
		}
		r.pictures.memory[id] = raw
		return nil
	}
	path := r.pictureFile(id)
	if raw == nil {
		if err := os.Remove(path); !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return writePrivateFile(path, raw)
}

// pictureType is the image format by its content, or "".
func pictureType(raw []byte) string {
	switch t := http.DetectContentType(raw); t {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
		return t
	}
	return ""
}

func init() {
	handle("/api/agents/avatar", route{upload: true, serve: (*server).handlePicture})
}

// change edits one agent's profile, saves the roster and tells open pages.
func (r *agentRegistry) change(id string, edit func(*agentInfo) error) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, slot := range r.slots {
		if slot != nil && slot.info.ID == id {
			return r.changeLocked(slot, edit)
		}
	}
	return errNoFile
}

func (r *agentRegistry) changeLocked(slot *agentSlot, edit func(*agentInfo) error) error {
	old := slot.info
	next := old
	if err := edit(&next); err != nil {
		return err
	}
	slot.info = next
	if err := r.save(); err != nil {
		slot.info = old
		return err
	}
	slot.server.publishInfo(next)
	slot.server.nameIs(next)
	return nil
}

func (s *server) handlePicture(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodHead, http.MethodPost) {
		return
	}
	if r.Method != http.MethodPost {
		raw, err := s.agents.picture(s.id)
		kind := pictureType(raw)
		if err != nil || kind == "" {
			writeError(w, 404, "This agent has no picture.")
			return
		}
		w.Header().Set("Content-Type", kind)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable") // the address changes with it
		_, _ = w.Write(raw)
		return
	}
	file, _, err := r.FormFile("file")
	if err != nil {
		writeError(w, 400, "Choose a picture.")
		return
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, pictureLimit+1))
	if err != nil || len(raw) > pictureLimit {
		writeError(w, 413, "Images must be under 2MB.")
		return
	}
	if pictureType(raw) == "" {
		writeError(w, 415, "Use a PNG, JPG, WebP or GIF image.")
		return
	}
	if err := s.agents.keepPicture(s.id, raw); err != nil {
		writeError(w, 500, "Could not save the picture. Check the data volume.")
		return
	}
	err = s.agents.change(s.id, func(info *agentInfo) error {
		info.Avatar, info.Emoji, info.Letter = randomID(), "", false
		return nil
	})
	if err != nil {
		writeError(w, 500, "Could not update the agent.")
		return
	}
	writeJSON(w, 200, *s.profile.Load())
}
