package main

// Voice: the owner dictates, has a reply read aloud, or talks with an agent.
// Both models run on this computer (voice_worker.go), so what is said never
// leaves it as sound. Only the words go to the agent, as if they were typed.
// voice_prefs.go has how each agent talks, voice_own.go voices from elsewhere.

import (
	"cmp"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"log"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	voiceSettingsFile = "voice.json"
	voiceClipLimit    = 6 << 20 // a minute at 48 kHz
	voiceTextLimit    = 1000    // characters
)

type speaker struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Language string `json:"language"` // a voiceLanguage
	number   int    // in the model
	lang     string // espeak's name for it
	lexicon  string
}

// speakers are the model's best voices. A language's first is its usual one.
var speakers = []speaker{
	{"heart", "Heart", "en", 3, "en-us", "lexicon-us-en.txt"},
	{"bella", "Bella", "en", 2, "en-us", "lexicon-us-en.txt"},
	{"sarah", "Sarah", "en", 9, "en-us", "lexicon-us-en.txt"},
	{"kore", "Kore", "en", 5, "en-us", "lexicon-us-en.txt"},
	{"michael", "Michael", "en", 16, "en-us", "lexicon-us-en.txt"},
	{"fenrir", "Fenrir", "en", 14, "en-us", "lexicon-us-en.txt"},
	{"puck", "Puck", "en", 18, "en-us", "lexicon-us-en.txt"},
	{"emma", "Emma (British)", "en", 21, "en-gb-x-rp", "lexicon-gb-en.txt"},
	{"george", "George (British)", "en", 26, "en-gb-x-rp", "lexicon-gb-en.txt"},
	{"fable", "Fable (British)", "en", 25, "en-gb-x-rp", "lexicon-gb-en.txt"},
	{"dora-es", "Dora", "es", 28, "es", ""},
	{"alex-es", "Alex", "es", 29, "es", ""},
	{"siwis", "Siwis", "fr", 30, "fr", ""},
	{"sara", "Sara", "it", 35, "it", ""},
	{"nicola", "Nicola", "it", 36, "it", ""},
	{"dora-pt", "Dora (Brasil)", "pt", 42, "pt-br", ""},
	{"alex-pt", "Alex (Brasil)", "pt", 43, "pt-br", ""},
}

func speakerOf(id string) (speaker, bool) {
	i := slices.IndexFunc(speakers, func(s speaker) bool { return s.ID == id })
	if i < 0 {
		return speaker{}, false
	}
	return speakers[i], true
}

func firstSpeaker(language string) (speaker, bool) {
	i := slices.IndexFunc(speakers, func(s speaker) bool { return s.Language == language })
	if i < 0 {
		return speaker{}, false
	}
	return speakers[i], true
}

// voiceBox is the voice of every agent.
type voiceBox struct {
	reason  string // why there is none here
	dir     string
	ctx     context.Context
	models  []voiceModel
	client  *http.Client
	wait    time.Duration // between two tries of a download
	publish func(map[string]any)
	workers map[string]*voiceWorker

	elevenURL    string
	elevenClient *http.Client
	elevenTurn   chan struct{}

	mu    sync.Mutex
	saved struct {
		Wanted bool                  `json:"wanted"`           // the owner asked for the models
		Agents map[string]voicePrefs `json:"agents,omitempty"` // the ones that changed something
		Own    []savedVoice          `json:"own,omitempty"`
	}
	here     bool // the models are
	stop     context.CancelFunc
	fetching chan struct{} // closed when the download ends; nil without one
	done     int64
	trouble  string
}

func newVoiceBox() *voiceBox {
	return &voiceBox{
		reason: "Voice needs the Docker version of Azaris with an agent on this computer.",
		models: voiceModels, wait: time.Second, publish: func(map[string]any) {},
		client: &http.Client{Transport: &http.Transport{Proxy: http.ProxyFromEnvironment, TLSHandshakeTimeout: 15 * time.Second, ResponseHeaderTimeout: 30 * time.Second}},
		workers: map[string]*voiceWorker{
			voiceHear:  newVoiceWorker(voiceHear, 1400),
			voiceSpeak: newVoiceWorker(voiceSpeak, 900),
		},
		elevenURL: "https://api.elevenlabs.io", elevenTurn: make(chan struct{}, 2),
		elevenClient: &http.Client{Transport: providerCheckTransport, CheckRedirect: func(*http.Request, []*http.Request) error { return errCheckRedirect }},
	}
}

func init() {
	handle("/api/voice", route{shared: true, serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.handleVoice(w, r) }})
	handle("/api/voice/hear", route{stream: true, raw: true, serve: (*server).handleHear})
	handle("/api/voice/speak", route{shared: true, serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.agents.voice.serveSpeak(w, r) }})
	handle("/api/voice/tidy", route{stream: true, serve: (*server).handleTidy})
}

// open turns voice on for a workspace that has what it takes. Trouble here
// never keeps the app from starting.
func (v *voiceBox) open(ctx context.Context, dir string, offline bool) {
	if offline {
		v.reason = "The private local version has no voice yet."
		return
	}
	if _, err := os.Stat(hermesPython); err != nil {
		return
	}
	for kind, w := range v.workers {
		folder := ""
		for _, m := range v.models {
			if m.kind == kind {
				folder = filepath.Join(dir, "voice", m.folder())
			}
		}
		w.command = func() *exec.Cmd { return voiceCommand(ctx, kind, folder) }
	}
	v.start(ctx, filepath.Join(dir, "voice"))
}

func (v *voiceBox) start(ctx context.Context, dir string) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Printf("voice: no folder for the models: %v", err)
		return
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	v.ctx, v.dir, v.reason = ctx, dir, ""
	if raw, err := readSecret(filepath.Join(dir, voiceSettingsFile)); err == nil && json.Unmarshal(raw, &v.saved) != nil {
		log.Print("voice: the settings can't be read, so they start over")
	}
	v.tidy()
	v.here = v.complete()
	if !v.here && v.saved.Wanted { // the app closed during the download, or needs newer models
		v.installLocked()
	}
}

func (v *voiceBox) saveLocked() error {
	raw, err := json.Marshal(v.saved)
	if err != nil {
		return err
	}
	return writeSecret(filepath.Join(v.dir, voiceSettingsFile), raw)
}

func (v *voiceBox) changed() { v.publish(map[string]any{"type": "voice"}) }

func (v *voiceBox) installLocked() {
	if v.here || v.fetching != nil {
		return
	}
	ctx, cancel := context.WithCancel(v.ctx)
	ended := make(chan struct{})
	v.stop, v.fetching, v.trouble = cancel, ended, ""
	v.done, _ = v.have()
	go func() {
		defer close(ended)
		defer cancel()
		err := v.fetch(ctx, func(done int64) {
			v.mu.Lock()
			v.done = done
			v.mu.Unlock()
		})
		v.mu.Lock()
		v.fetching, v.here = nil, err == nil
		if err != nil && ctx.Err() == nil {
			log.Printf("voice: download: %v", err)
			v.trouble = "The download didn't finish. Check your internet connection and try again."
			if plain, ok := err.(plainError); ok {
				v.trouble = string(plain)
			}
		}
		v.mu.Unlock()
		v.changed()
	}()
}

// remove deletes the models, and stops a download first.
func (v *voiceBox) remove() error {
	v.mu.Lock()
	v.saved.Wanted, v.here, v.trouble = false, false, ""
	err := v.saveLocked()
	fetching := v.fetching
	if fetching != nil {
		v.stop()
	}
	v.mu.Unlock()
	if fetching != nil {
		<-fetching
	}
	for _, w := range v.workers {
		w.stop()
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.saved.Wanted { // asked for again meanwhile
		return err
	}
	v.here = false
	for _, m := range v.models {
		err = errors.Join(err, os.RemoveAll(filepath.Join(v.dir, m.folder())))
	}
	return err
}

func (v *voiceBox) agentGone(id string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if _, ok := v.saved.Agents[id]; ok {
		delete(v.saved.Agents, id)
		_ = v.saveLocked()
	}
}

type voiceState struct {
	Available bool                  `json:"available"`
	Reason    string                `json:"reason,omitempty"`
	State     string                `json:"state"` // off, downloading, ready or failed
	Done      int64                 `json:"done"`
	Total     int64                 `json:"total"`
	Error     string                `json:"error,omitempty"`
	Voices    []speaker             `json:"voices"`
	Languages []voiceLanguage       `json:"languages"`
	Own       []ownVoice            `json:"own"`
	Usual     voicePrefs            `json:"usual"`
	Agents    map[string]voicePrefs `json:"agents"` // the rest talk as usual
}

func (v *voiceBox) state() voiceState {
	v.mu.Lock()
	defer v.mu.Unlock()
	s := voiceState{Available: v.reason == "", Reason: v.reason, State: "off", Voices: speakers, Languages: voiceLanguages, Own: []ownVoice{}, Usual: usualVoice, Agents: map[string]voicePrefs{}}
	maps.Copy(s.Agents, v.saved.Agents)
	for _, own := range v.saved.Own {
		s.Own = append(s.Own, own.ownVoice)
	}
	for _, m := range v.models {
		for _, f := range m.files {
			s.Total += f.size
		}
	}
	switch {
	case v.here:
		s.State, s.Done = "ready", s.Total
	case v.fetching != nil:
		s.State, s.Done = "downloading", v.done
	case v.trouble != "":
		s.State, s.Error, s.Done = "failed", v.trouble, v.done
	}
	return s
}

func (s *server) handleVoice(w http.ResponseWriter, r *http.Request) {
	v := s.agents.voice
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, v.state())
		return
	}
	var req struct {
		Action string     `json:"action"`
		Agent  string     `json:"agent"`
		Prefs  voicePrefs `json:"prefs"`
		Own    savedVoice `json:"own"`
	}
	if !readBody(w, r, 32<<10, &req) {
		return
	}
	if reason := v.state().Reason; reason != "" {
		writeError(w, http.StatusConflict, reason)
		return
	}
	var err error
	switch req.Action {
	case "install":
		v.mu.Lock()
		v.saved.Wanted = true
		if err = v.saveLocked(); err == nil {
			v.installLocked()
		}
		v.mu.Unlock()
	case "remove":
		err = v.remove()
	case "warm":
		v.warm(req.Agent)
	case "choose":
		slot := s.agents.acquire(req.Agent)
		if slot == nil {
			writeError(w, http.StatusNotFound, "This agent is unavailable. Reload the page.")
			return
		}
		defer slot.use.RUnlock()
		v.mu.Lock()
		if err = v.checkLocked(&req.Prefs); err == nil {
			if v.saved.Agents == nil {
				v.saved.Agents = map[string]voicePrefs{}
			}
			v.saved.Agents[slot.info.ID] = req.Prefs
			err = v.saveLocked()
		}
		v.mu.Unlock()
	case "own":
		err = v.saveOwn(r.Context(), req.Own)
	case "forget":
		err = v.removeOwn(req.Own.ID)
	default:
		writeError(w, http.StatusBadRequest, "Unknown voice action.")
		return
	}
	if !writePlain(w, err, "Could not save this. Check that this computer has free disk space.") {
		return
	}
	if req.Action != "warm" {
		v.changed()
	}
	writeJSON(w, http.StatusOK, v.state())
}

// warm loads the models, so that the first words don't wait for them.
func (v *voiceBox) warm(agent string) {
	if !v.ready() {
		return
	}
	go func() { _, _, _ = v.workers[voiceHear].do(v.ctx, map[string]any{"rate": 16000}, make([]byte, 3200)) }()
	if _, sp, err := v.voiceOf(agent, ""); err == nil && sp.ID != "" {
		go func() { _, _, _ = v.workers[voiceSpeak].do(v.ctx, sp.ask(""), nil) }()
	}
}

func (v *voiceBox) ready() bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.here
}

// voiceOf is the voice asked for, or else the agent's own: one of the
// owner's, or a speaker.
func (v *voiceBox) voiceOf(agent, id string) (*savedVoice, speaker, error) {
	p := v.prefsOf(agent)
	id = cmp.Or(id, p.Voice)
	if own := v.own(id); own != nil {
		return own, speaker{}, nil
	}
	sp, ok := speakerOf(id)
	if !ok {
		sp, ok = firstSpeaker(p.Language)
	}
	if !ok {
		return nil, sp, plainError("This agent has no voice for its language. Choose one in Agent settings → Voice.")
	}
	return nil, sp, nil
}

func (s speaker) ask(text string) map[string]any {
	return map[string]any{"text": text, "speaker": s.number, "lang": s.lang, "lexicon": s.lexicon}
}

const voiceNotHere = "Voice isn't set up yet. Download the voice models first."

// handleHear writes down a clip. Its words can have been said to any agent.
func (s *server) handleHear(w http.ResponseWriter, r *http.Request) {
	v := s.agents.voice
	if !allowMethods(w, r, http.MethodPost) {
		return
	}
	if !v.ready() {
		writeJSON(w, http.StatusConflict, map[string]string{"error": voiceNotHere, "code": "voice_off"})
		return
	}
	rate, err := strconv.Atoi(r.URL.Query().Get("rate"))
	if err != nil || rate < 8000 || rate > 192000 {
		writeError(w, http.StatusBadRequest, "The sound could not be read.")
		return
	}
	clip, err := io.ReadAll(http.MaxBytesReader(w, r.Body, voiceClipLimit))
	if err != nil || len(clip)%2 != 0 {
		writeError(w, http.StatusBadRequest, "The sound could not be read.")
		return
	}
	words := s.voiceWords()
	reply, _, err := v.workers[voiceHear].do(r.Context(), map[string]any{"rate": rate, "words": hotwords(words)}, clip)
	if r.Context().Err() != nil {
		return
	}
	if writePlain(w, err, string(errVoiceBroken)) {
		writeJSON(w, http.StatusOK, map[string]string{"text": spellWords(reply.Text, words)})
	}
}

func (v *voiceBox) serveSpeak(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text  string `json:"text"`
		Agent string `json:"agent"`
		Voice string `json:"voice"` // to try one that isn't the agent's
		// Language is what that voice speaks then.
		Language string `json:"language"`
	}
	if !readBody(w, r, 16<<10, &req) {
		return
	}
	own, sp, err := v.voiceOf(req.Agent, req.Voice)
	if !writePlain(w, err, string(errVoiceBroken)) {
		return
	}
	if own == nil && !v.ready() {
		writeJSON(w, http.StatusConflict, map[string]string{"error": voiceNotHere, "code": "voice_off"})
		return
	}
	text := strings.TrimSpace(strings.Map(func(c rune) rune {
		if unicode.IsControl(c) || c == utf8.RuneError {
			return ' '
		}
		return c
	}, req.Text))
	if text == "" || utf8.RuneCountInString(text) > voiceTextLimit {
		writeError(w, http.StatusBadRequest, "Send up to 1,000 characters at a time.")
		return
	}
	reply := voiceReply{Rate: elevenRate}
	var sound []byte
	if own != nil {
		language, _ := languageOf(cmp.Or(req.Language, v.prefsOf(req.Agent).Language))
		sound, err = v.eleven(r.Context(), *own, text, language.Code)
	} else {
		reply, sound, err = v.workers[voiceSpeak].do(r.Context(), sp.ask(text), nil)
	}
	if r.Context().Err() != nil || !writePlain(w, err, string(errVoiceBroken)) {
		return
	}
	w.Header().Set("Content-Type", "audio/wav")
	w.Header().Set("Content-Length", strconv.Itoa(44+len(sound)))
	_, _ = w.Write(wavHeader(reply.Rate, len(sound)))
	_, _ = w.Write(sound)
}

// wavHeader goes before 16-bit mono samples.
func wavHeader(rate, size int) []byte {
	h := append(make([]byte, 0, 44), "RIFF"...)
	h = binary.LittleEndian.AppendUint32(h, uint32(36+size))
	h = append(h, "WAVEfmt "...)
	h = binary.LittleEndian.AppendUint32(h, 16)
	h = binary.LittleEndian.AppendUint16(h, 1) // PCM
	h = binary.LittleEndian.AppendUint16(h, 1) // one channel
	h = binary.LittleEndian.AppendUint32(h, uint32(rate))
	h = binary.LittleEndian.AppendUint32(h, uint32(rate*2))
	h = binary.LittleEndian.AppendUint16(h, 2)
	h = binary.LittleEndian.AppendUint16(h, 16)
	h = append(h, "data"...)
	return binary.LittleEndian.AppendUint32(h, uint32(size))
}
