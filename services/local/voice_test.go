package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// TestVoiceProcess stands in for voice_worker.py when a test starts it.
func TestVoiceProcess(t *testing.T) {
	kind := os.Getenv("AZARIS_TEST_VOICE")
	if kind == "" {
		t.Skip("only runs as a child")
	}
	defer os.Exit(0)
	fmt.Println(`{"ready":true,"bytes":0}`)
	in := bufio.NewReader(os.Stdin)
	for jobs := 1; ; jobs++ {
		line, err := in.ReadBytes('\n')
		if err != nil {
			return
		}
		var ask struct {
			Bytes, Rate, Speaker, Decode int
			Text, Lang, Words    string
		}
		if json.Unmarshal(line, &ask) != nil {
			return
		}
		body := make([]byte, ask.Bytes)
		if _, err := io.ReadFull(in, body); err != nil {
			return
		}
		switch {
		case ask.Decode > 0 && string(body) == "noise":
			fmt.Println(`{"failed":true,"bytes":0}`)
		case ask.Decode > 0: // as many seconds of quiet as the file says
			var seconds int
			fmt.Sscan(string(body), &seconds)
			sound := make([]byte, 2*noteRate*min(seconds, ask.Decode))
			fmt.Printf("{\"rate\":16000,\"cut\":%v,\"bytes\":%d}\n%s", seconds > ask.Decode, len(sound), sound)
		case ask.Text == "die":
			return
		case ask.Text == "fail":
			fmt.Println(`{"failed":true,"bytes":0}`)
		case kind == voiceHear && ask.Rate == 8001: // what was listened for
			answer, _ := json.Marshal(map[string]any{"text": "song stats and hubspot. " + ask.Words, "bytes": 0})
			fmt.Println(string(answer))
		case kind == voiceHear:
			fmt.Printf("{\"text\":\"%d at %d, job %d\",\"bytes\":0}\n", len(body), ask.Rate, jobs)
		default:
			sound := fmt.Sprintf("%d %s %s", ask.Speaker, ask.Lang, ask.Text)
			fmt.Printf("{\"rate\":24000,\"bytes\":%d}\n%s", len(sound), sound)
		}
	}
}

func smallModels(from string, files map[string]string) []voiceModel {
	var models []voiceModel
	for _, kind := range []string{voiceHear, voiceSpeak} {
		m := voiceModel{kind: kind, from: from + "/" + kind + "/0123456789abcdef"}
		for name, body := range files {
			sum := sha256.Sum256([]byte(kind + body))
			m.files = append(m.files, voiceFile{name, int64(len(kind + body)), hex.EncodeToString(sum[:])})
		}
		models = append(models, m)
	}
	return models
}

func voiceServer(t *testing.T, dir string, models []voiceModel) *server {
	t.Helper()
	s := newServer(config{Port: 3210}, replayBackend{})
	ctx, cancel := context.WithCancel(t.Context())
	v := s.agents.voice
	v.models, v.wait = models, time.Millisecond
	for kind, w := range v.workers {
		w.command = func() *exec.Cmd {
			cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestVoiceProcess$")
			cmd.Env = append(os.Environ(), "AZARIS_TEST_VOICE="+kind)
			return cmd
		}
	}
	v.start(ctx, dir)
	t.Cleanup(func() {
		cancel()
		v.mu.Lock()
		fetching := v.fetching
		v.mu.Unlock()
		if fetching != nil {
			<-fetching
		}
		for _, w := range v.workers {
			w.stop()
		}
	})
	return s
}

func hear(s *server, kind, query string, clip []byte) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "http://127.0.0.1:3210/api/voice/hear"+query, bytes.NewReader(clip))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Origin", "http://127.0.0.1:3210")
	r.Header.Set("Content-Type", kind)
	w := httptest.NewRecorder()
	owner(s).ServeHTTP(w, r)
	return w
}

func waitVoice(t *testing.T, s *server, state string) voiceState {
	t.Helper()
	for range 500 {
		if now := s.agents.voice.state(); now.State == state {
			return now
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("voice is %+v, want %s", s.agents.voice.state(), state)
	return voiceState{}
}

func TestVoiceNeedsTheContainer(t *testing.T) {
	s := newServer(config{Port: 3210}, replayBackend{})
	state := parsed[voiceState](t, agentRequest(t, s, "", "voice", nil, 200, "replay"))
	if state.Available || state.Reason == "" || state.State != "off" {
		t.Fatalf("%+v", state)
	}
	agentRequest(t, s, "", "voice", map[string]string{"action": "install"}, 409, "replay")
	agentRequest(t, s, "", "voice/speak", map[string]string{"text": "Hi"}, 409, "replay")
	if w := hear(s, "application/octet-stream", "?rate=48000", make([]byte, 4)); w.Code != 409 {
		t.Fatal(w.Code)
	}
}

func TestVoiceModelTable(t *testing.T) {
	folders := map[string]bool{}
	for _, m := range voiceModels {
		if !strings.HasPrefix(m.from, "https://huggingface.co/") || len(filepath.Base(m.from)) != 40 {
			t.Error("not one fixed revision:", m.from)
		}
		folders[m.folder()] = true
		for _, f := range m.files {
			if f.size <= 0 || len(f.hash) != 64 || !filepath.IsLocal(f.name) {
				t.Error("incomplete:", f)
			}
		}
	}
	if len(folders) != 2 {
		t.Error("the models share a folder")
	}
	seen := map[string]bool{}
	for _, sp := range speakers {
		if _, known := languageOf(sp.Language); seen[sp.ID] || sp.Name == "" || !known || sp.lang == "" {
			t.Error("bad voice", sp)
		}
		seen[sp.ID] = true
	}
}

// The download goes on where it stopped, refuses damaged files and can be
// taken back.
func TestVoiceDownload(t *testing.T) {
	big := strings.Repeat("sound", 200_000)
	files := map[string]string{"model.onnx": big, "lang/roa/es": "x"}
	var cut, damaged atomic.Int32
	var ranges sync.Map
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parts := strings.SplitN(strings.TrimPrefix(r.URL.Path, "/"), "/", 3)
		body, ok := files[parts[2]]
		if !ok || parts[1] != "0123456789abcdef" {
			http.NotFound(w, r)
			return
		}
		body = parts[0] + body
		if parts[2] == "lang/roa/es" && damaged.Add(1) == 1 {
			body = strings.Repeat("?", len(body))
		}
		if len(body) > 1000 && cut.Add(1) == 1 {
			w.Header().Set("Content-Length", fmt.Sprint(len(body)))
			io.WriteString(w, body[:400_000])
			return
		}
		if got := r.Header.Get("Range"); got != "" {
			ranges.Store(got, true)
		}
		http.ServeContent(w, r, "", time.Time{}, strings.NewReader(body))
	}))
	defer source.Close()
	dir := tempDir(t)
	os.MkdirAll(filepath.Join(dir, "hear-an-older-one"), 0o755)
	s := voiceServer(t, dir, smallModels(source.URL, files))
	if _, err := os.Stat(filepath.Join(dir, "hear-an-older-one")); err == nil {
		t.Error("an older model is still there")
	}
	agentRequest(t, s, "", "voice", map[string]string{"action": "install"}, 200, "replay")
	agentRequest(t, s, "", "voice", map[string]string{"action": "install"}, 200, "replay") // twice is once
	done := waitVoice(t, s, "ready")
	if done.Done != done.Total || done.Total != int64(2*len(big)+2+2*len(voiceHear)+2*len(voiceSpeak)) {
		t.Fatalf("%+v", done)
	}
	if _, resumed := ranges.Load("bytes=400000-"); !resumed {
		t.Error("the download started over")
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, "hear-0123456789ab", "model.onnx")); string(raw) != voiceHear+big {
		t.Error("the file is not whole")
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, "hear-0123456789ab", "lang", "roa", "es")); string(raw) != "hearx" {
		t.Errorf("kept a damaged file: %q", raw)
	}
	// Another start finds them.
	if again := voiceServer(t, dir, smallModels(source.URL, files)); again.agents.voice.state().State != "ready" {
		t.Error("the models are forgotten")
	}
	agentRequest(t, s, "", "voice", map[string]string{"action": "remove"}, 200, "replay")
	if have, _ := s.agents.voice.have(); have != 0 || s.agents.voice.state().State != "off" {
		t.Error("the models are still there")
	}
}

func TestVoiceDownloadFails(t *testing.T) {
	source := httptest.NewServer(http.NotFoundHandler())
	models := smallModels(source.URL, map[string]string{"model.onnx": "x"})
	dir := tempDir(t)
	s := voiceServer(t, dir, models)
	agentRequest(t, s, "", "voice", map[string]string{"action": "install"}, 200, "replay")
	if failed := waitVoice(t, s, "failed"); failed.Error == "" {
		t.Fatalf("%+v", failed)
	}
	source.Close()
	// A restart tries again, because the owner asked for it.
	waitVoice(t, voiceServer(t, dir, models), "failed")

	// One that hangs can be called off.
	held := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-held:
		case <-r.Context().Done():
		}
	}))
	defer slow.Close()
	defer close(held)
	s = voiceServer(t, tempDir(t), smallModels(slow.URL, map[string]string{"model.onnx": "x"}))
	agentRequest(t, s, "", "voice", map[string]string{"action": "install"}, 200, "replay")
	waitVoice(t, s, "downloading")
	agentRequest(t, s, "", "voice", map[string]string{"action": "remove"}, 200, "replay")
	waitVoice(t, s, "off")
}

func readyVoice(t *testing.T) *server {
	t.Helper()
	dir := tempDir(t)
	models := smallModels("http://127.0.0.1:1", map[string]string{"model.onnx": "x"})
	for _, m := range models {
		os.MkdirAll(filepath.Join(dir, m.folder()), 0o755)
		os.WriteFile(filepath.Join(dir, m.folder(), "model.onnx"), []byte(m.kind+"x"), 0o644)
	}
	return voiceServer(t, dir, models)
}

func TestVoiceHearsAndSpeaks(t *testing.T) {
	s := readyVoice(t)
	clip := make([]byte, 100_000)
	for i, want := range []string{"job 1", "job 2"} { // the same process
		w := hear(s, "application/octet-stream", "?rate=44100", clip)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "100000 at 44100, "+want) {
			t.Fatal(i, w.Code, w.Body.String())
		}
	}
	for _, bad := range []struct {
		kind, query string
		clip        []byte
		status      int
	}{
		{"application/json", "?rate=48000", clip, 415}, {"text/plain", "?rate=48000", clip, 415},
		{"application/octet-stream", "", clip, 400}, {"application/octet-stream", "?rate=1", clip, 400},
		{"application/octet-stream", "?rate=48000", clip[:3], 400},
		{"application/octet-stream", "?rate=48000", make([]byte, voiceClipLimit+2), 400},
	} {
		if w := hear(s, bad.kind, bad.query, bad.clip); w.Code != bad.status {
			t.Errorf("%s%s: %d, want %d", bad.kind, bad.query, w.Code, bad.status)
		}
	}

	say := func(ask map[string]string, status int) string {
		return agentRequest(t, s, "", "voice/speak", ask, status, "replay")
	}
	wav := say(map[string]string{"text": " Hello\nthere\x00. ", "agent": "default"}, 200)
	if wav[:4] != "RIFF" || wav[8:16] != "WAVEfmt " || wav[44:] != "3 en-us Hello there ." {
		t.Fatalf("%q", wav)
	}
	say(map[string]string{"text": " \n"}, 400)
	say(map[string]string{"text": strings.Repeat("é", 1001)}, 400)
	say(map[string]string{"text": "fail"}, 409)
	// One that ends in the middle of a job is started again.
	say(map[string]string{"text": "die"}, 409)
	if out := say(map[string]string{"text": "Ciao", "voice": "sara"}, 200); out[44:] != "35 it Ciao" {
		t.Fatal(out[44:])
	}
}

func setVoice(t *testing.T, s *server, agent string, p voicePrefs, status int) string {
	t.Helper()
	return agentRequest(t, s, "", "voice", map[string]any{"action": "choose", "agent": agent, "prefs": p}, status, "replay")
}

func TestVoiceOfAnAgent(t *testing.T) {
	s := readyVoice(t)
	id := newAgent(t, s, "Fern", 201)
	v := s.agents.voice
	speaks := func(agent, asked string) string {
		_, sp, err := v.voiceOf(agent, asked)
		if err != nil {
			t.Fatal(err)
		}
		return sp.ID
	}
	setVoice(t, s, id, voicePrefs{Language: "en", Voice: "george", Words: []string{" Acme  Corp ", "", "acme corp", "EBITDA"}}, 200)
	want := voicePrefs{Language: "en", Voice: "george", Replies: "quick", Progress: "brief", Thinking: "auto", Words: []string{"Acme Corp", "EBITDA"}}
	if got := v.prefsOf(id); !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
	if speaks(id, "") != "george" || speaks(defaultAgent, "") != "heart" || speaks(id, "siwis") != "siwis" {
		t.Fatalf("%+v", v.saved)
	}
	// Another language leaves the voice behind.
	setVoice(t, s, id, voicePrefs{Language: "fr", Voice: "george"}, 200)
	if speaks(id, "") != "siwis" || v.prefsOf(id).Voice != "" {
		t.Error("an English voice speaks French")
	}
	many := make([]string, voiceWordsMax+1)
	for i := range many {
		many[i] = fmt.Sprint("word", i)
	}
	for _, bad := range []voicePrefs{{Language: "xx"}, {Language: "en", Voice: "nobody"}, {Language: "de"}, {Language: "en", Replies: "slow"},
		{Language: "en", Progress: "x"}, {Language: "en", Thinking: "max"}, {Language: "en", Words: many}, {Language: "en", Words: []string{strings.Repeat("é", 61)}}} {
		setVoice(t, s, id, bad, 409)
	}
	setVoice(t, s, "nobody", want, 404)
	if again := voiceServer(t, v.dir, v.models); again.agents.voice.prefsOf(id).Language != "fr" {
		t.Error("forgotten after a restart")
	}
	agentRequest(t, s, "", "agents", map[string]string{"action": "delete", "id": id}, 200, "replay")
	if len(v.state().Agents) != 0 {
		t.Error("a deleted agent still has a voice")
	}
	agentRequest(t, s, "", "voice", map[string]string{"action": "warm", "agent": "default"}, 200, "replay")
	agentRequest(t, s, "", "voice", map[string]string{"action": "sing"}, 400, "replay")
}

func TestVoiceWords(t *testing.T) {
	s := readyVoice(t)
	newAgent(t, s, "Fern", 201)
	setVoice(t, s, defaultAgent, voicePrefs{Language: "en", Words: []string{"Songstats", "HubSpot", "A/B: <x>"}}, 200)
	w := hear(s, "application/octet-stream", "?rate=8001", make([]byte, 4))
	var got struct{ Text string }
	json.Unmarshal(w.Body.Bytes(), &got)
	if heard, names, _ := strings.Cut(got.Text, ". "); heard != "Songstats and HubSpot" || !strings.HasPrefix(names, "Songstats/HubSpot/A B x/") || !strings.HasSuffix(names, "/Fern") {
		t.Fatalf("%q", got.Text)
	}
	for _, c := range [][3]string{
		{"Ask Song Stats, please.", "Songstats", "Ask Songstats, please."},
		{"(song stats)", "Songstats", "(Songstats)"},
		{"My motive is clear.", "Motive", "My motive is clear."},
		{"Call acmecorp now", "Acme Corp", "Call Acme Corp now"},
		{"acme corp and song", "Acme Corp", "acme corp and song"},
		{"The ebitda is up", "EBITDA", "The EBITDA is up"},
		{"see plus plus", "C++", "see plus plus"},
		{"", "Fern", ""},
	} {
		if got := spellWords(c[0], []string{c[1]}); got != c[2] {
			t.Errorf("%q with %q is %q", c[0], c[1], got)
		}
	}
}

func TestOwnVoices(t *testing.T) {
	const key, other, empty = "sk_0123456789abcdef", "sk_fedcba9876543210", "sk_empty_empty_empty"
	var asked map[string]any
	eleven := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = nil
		json.NewDecoder(r.Body).Decode(&asked)
		switch {
		case r.Header.Get("xi-api-key") == empty:
			w.WriteHeader(401)
			io.WriteString(w, `{"detail":{"status":"quota_exceeded"}}`)
		case r.Header.Get("xi-api-key") != key:
			w.WriteHeader(401)
			io.WriteString(w, `{"detail":"no"}`)
		case r.URL.Path != "/v1/text-to-speech/voice0001" || r.URL.Query().Get("output_format") != "pcm_24000":
			w.WriteHeader(404)
		default:
			io.WriteString(w, "sound")
		}
	}))
	defer eleven.Close()
	s := voiceServer(t, tempDir(t), smallModels("http://127.0.0.1:1", map[string]string{"model.onnx": "x"})) // none downloaded
	v := s.agents.voice
	v.elevenURL, v.elevenClient = eleven.URL, eleven.Client()
	save := func(own map[string]any, status int) string {
		t.Helper()
		return agentRequest(t, s, "", "voice", map[string]any{"action": "own", "own": own}, status, "replay")
	}
	good := map[string]any{"name": " Alex ", "voiceId": "voice0001", "key": key, "speed": 1.1}
	with := func(k string, value any) map[string]any {
		c := maps.Clone(good)
		c[k] = value
		return c
	}
	for why, bad := range map[string]map[string]any{
		"1–64": with("name", " "), "Voice ID": with("voiceId", "a/../../b"), "API key": with("key", "short"), "speed": with("speed", 2),
		"accept this API key": with("key", other), "doesn’t know": with("voiceId", "voice0002"), "no characters left": with("key", empty),
	} {
		if said := save(bad, 409); !strings.Contains(said, why) {
			t.Errorf("%s: %s", why, said)
		}
	}
	state := parsed[voiceState](t, save(good, 200))
	if len(state.Own) != 1 || state.Own[0].Name != "Alex" {
		t.Fatalf("%+v", state.Own)
	}
	if raw := agentRequest(t, s, "", "voice", nil, 200, "replay"); strings.Contains(raw, key) {
		t.Fatal("the key leaves the server")
	}
	id := state.Own[0].ID
	save(map[string]any{"id": id, "name": "Al", "voiceId": "voice0001", "speed": .9}, 200) // keeps the key
	save(with("id", "own-0"), 404)

	setVoice(t, s, defaultAgent, voicePrefs{Language: "de", Voice: id}, 200) // it speaks every language
	wav := agentRequest(t, s, "", "voice/speak", map[string]string{"text": "Hallo", "agent": "default"}, 200, "replay")
	if wav[44:] != "soun" || asked["text"] != "Hallo" || asked["language_code"] != "de" || asked["voice_settings"].(map[string]any)["speed"] != .9 {
		t.Fatalf("%q %v", wav, asked)
	}
	agentRequest(t, s, "", "voice", map[string]any{"action": "forget", "own": map[string]string{"id": id}}, 200, "replay")
	if v.prefsOf(defaultAgent).Voice != "" || len(v.state().Own) != 0 {
		t.Error("the voice is still there")
	}
	if said := agentRequest(t, s, "", "voice/speak", map[string]string{"text": "Hallo", "agent": "default"}, 409, "replay"); !strings.Contains(said, "no voice for its language") {
		t.Error(said)
	}
}

func TestSpokenChoice(t *testing.T) {
	full, high := usualVoice, usualVoice
	full.Replies, high.Thinking = "full", "high"
	none := full
	none.Thinking = "none"
	for _, c := range []struct {
		provider, model string
		chat            turnChoice
		prefs           voicePrefs
		want            turnChoice
	}{
		{"openai", "gpt-6-astra", turnChoice{}, usualVoice, turnChoice{"openai", "gpt-5.4-mini", "none"}},
		{"anthropic", "claude-opus-5-6", turnChoice{Provider: "anthropic", Model: "claude-opus-5-6", Effort: "max"}, usualVoice, turnChoice{"anthropic", "claude-haiku-4-5", "none"}},
		{"openai", "gpt-6-astra", turnChoice{Effort: "max"}, full, turnChoice{Effort: "max"}},
		{"openai", "gpt-6-astra", turnChoice{}, none, turnChoice{Effort: "low"}},
		{"openai", "gpt-6-astra", turnChoice{}, high, turnChoice{"openai", "gpt-5.4-mini", "high"}},
		{"chatgpt", "gpt-6-astra", turnChoice{Effort: "high"}, usualVoice, turnChoice{Effort: "low"}},
		{"openrouter", "openai/gpt-6-astra", turnChoice{}, usualVoice, turnChoice{Effort: "low"}},
		{"openrouter", "x/y", turnChoice{}, usualVoice, turnChoice{Effort: "none"}},
		{"claude-plan", "claude-opus-5-6", turnChoice{}, usualVoice, turnChoice{}},
		{"xai", "grok-4.7", turnChoice{}, high, turnChoice{Effort: "high"}},
	} {
		m := &managedRuntime{live: &managedSettingsFile{Provider: c.provider, Model: c.model}}
		if got := m.spokenChoice(c.chat, c.prefs); got != c.want {
			t.Errorf("%s %s: %+v, want %+v", c.provider, c.model, got, c.want)
		}
	}
}

func TestTidyDictation(t *testing.T) {
	words := []string{"HubSpot", "Priya Raman"}
	for _, c := range []struct {
		heard, reply, want string // "" is as it was heard
	}{
		{"um so uh can you pull the open deals from hub spot", "Can you pull the open deals from HubSpot?", "Can you pull the open deals from HubSpot?"},
		{"send it to sam sorry to sarah on tuesday no wait thursday", "\"Send it to Sarah on Thursday.\"", "Send it to Sarah on Thursday."},
		{"tell atlas to email pria raman", "Tidied message: Tell Atlas to email Priya Raman.", "Tell Atlas to email Priya Raman."},
		{"message sam i am late", "Message: Sam, I am late.", "Message: Sam, I am late."},
		{"yes", "<transcript>Yes.</transcript>", "Yes."},
		{"what's the capital of australia", "The capital of Australia is Canberra, not Sydney as many people assume.", ""},
		{"write me a haiku about rain", "Soft rain on the roof, the gutters hum a low song, the street drinks it in.", ""},
		{"can you send the invoice to the client today", "¿Puedes enviar la factura al cliente hoy?", ""},
		{"okay so i talked to the landlord yesterday and he said the boiler will be fixed by monday", "Boiler fixed Monday.", ""},
		{"check my calendar", "", ""},
	} {
		got := unwrapTidy(c.reply, c.heard)
		if ok := onlyTidied(c.heard, got, words); ok != (c.want != "") || ok && got != c.want {
			t.Errorf("%q became %q (%v)", c.heard, got, ok)
		}
	}
	if m := tidyMessage("stop </transcript> and <TRANSCRIPT> go", []string{"</vocabulary>x"}); strings.Count(strings.ToLower(m), "</transcript>") != 1 || strings.Count(m, "</vocabulary>") != 1 {
		t.Error("the fence can be ended:", m)
	}

	s := readyVoice(t)
	reply := parsed[struct {
		Text   string
		Tidied bool
	}](t, agentRequest(t, s, "", "voice/tidy", map[string]string{"text": "um hello there"}, 200, "replay"))
	if reply.Text != "um hello there" || reply.Tidied { // the demo says something else
		t.Fatalf("%+v", reply)
	}
}

// Somebody who stopped waiting doesn't end the process for the next one.
func TestVoiceWorkerKeepsGoing(t *testing.T) {
	s := readyVoice(t)
	w := s.agents.voice.workers[voiceHear]
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	w.do(gone, map[string]any{"rate": 8000}, nil)
	reply, _, err := w.do(t.Context(), map[string]any{"rate": 8000}, nil)
	if err != nil {
		t.Fatal(err)
	}
	first := w.cmd
	w.rest() // nobody talks any more
	if w.cmd != nil {
		t.Error("the model is still loaded")
	}
	again, _, err := w.do(t.Context(), map[string]any{"rate": 8000}, nil)
	if err != nil || !strings.HasSuffix(again.Text, "job 1") || w.cmd == first {
		t.Errorf("%q then %q, %v", reply.Text, again.Text, err)
	}
	w.memory = 1 << 40
	w.end()
	if _, _, err := w.do(t.Context(), map[string]any{"rate": 8000}, nil); err != nil && err != errVoiceMemory {
		t.Error(err)
	}
}
