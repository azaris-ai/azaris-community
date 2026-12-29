//go:build unix

package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func parsed[T any](t *testing.T, raw string) (out T) {
	t.Helper()
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err, raw)
	}
	return out
}

func multipartRequest(t *testing.T, s *server, agent, path, name string, data []byte, fields map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for k, v := range fields {
		form.WriteField(k, v)
	}
	part, _ := form.CreateFormFile("file", name)
	part.Write(data)
	form.Close()
	r := httptest.NewRequest("POST", "http://127.0.0.1:3210/api/"+path, &body)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Origin", "http://127.0.0.1:3210")
	r.Header.Set("Content-Type", form.FormDataContentType())
	r.Header.Set("X-Azaris-Agent", agent)
	w := httptest.NewRecorder()
	owner(s).ServeHTTP(w, r)
	return w
}

var tinyPNG, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

func TestAgentLook(t *testing.T) {
	dir := t.TempDir()
	// A roster from before looks existed.
	os.MkdirAll(filepath.Join(dir, managedStateDir), 0o700)
	os.WriteFile(filepath.Join(dir, managedStateDir, "agents.json"), []byte(`[{"id":"default","name":"Old name","color":"#000000"}]`), 0o600)
	s := liveServer(t, dir)
	info := func() agentInfo { return *s.profile.Load() }
	if info().Name != "Old name" || info().agentLook != (agentLook{}) {
		t.Fatalf("old roster: %+v", info())
	}
	edit := func(status int, look map[string]any) {
		t.Helper()
		look["action"], look["id"], look["name"], look["color"] = "update", defaultAgent, "Nova", "#123456"
		agentRequest(t, s, "", "agents", look, status, "managed")
	}
	edit(200, map[string]any{"emoji": "🚀", "label": "  Front   desk "})
	if got := info(); got.Emoji != "🚀" || got.Label != "Front desk" {
		t.Fatalf("%+v", got)
	}
	edit(200, map[string]any{"emoji": "ℹ️"}) // Unicode calls this one a letter
	edit(200, map[string]any{"emoji": "🚀"})
	edit(200, map[string]any{}) // a plain rename keeps the look
	if info().Emoji != "🚀" {
		t.Fatal("a rename dropped the emoji")
	}
	edit(400, map[string]any{"emoji": "<b>"})
	edit(400, map[string]any{"label": strings.Repeat("x", 25)})
	edit(400, map[string]any{"job": "The page can't write a job"})
	edit(400, map[string]any{"avatar": "../../etc/passwd"})

	if w := multipartRequest(t, s, defaultAgent, "agents/avatar", "a.svg", []byte("<svg onload=alert(1)>"), nil); w.Code != 415 {
		t.Fatal(w.Code)
	}
	if w := multipartRequest(t, s, defaultAgent, "agents/avatar", "a.png", append(slices.Clone(tinyPNG), make([]byte, pictureLimit)...), nil); w.Code != 413 {
		t.Fatal(w.Code)
	}
	if w := multipartRequest(t, s, defaultAgent, "agents/avatar", "a.png", tinyPNG, nil); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if got := info(); got.Avatar == "" || got.Emoji != "" {
		t.Fatalf("%+v", got)
	}
	if got := agentRequest(t, s, "", "agents/avatar", nil, 200, "managed"); got != string(tinyPNG) {
		t.Fatal("another picture came back")
	}

	must(t, s, "set_my_description", map[string]any{"description": "Answer customer email before noon."})

	// All of it survives a restart, and an agent takes its picture with it.
	other := newAgent(t, s, "Second", 201)
	multipartRequest(t, s, other, "agents/avatar", "a.png", tinyPNG, nil)
	again := liveServer(t, dir)
	if got := *again.profile.Load(); got != info() {
		t.Fatalf("%+v became %+v", info(), got)
	}
	agentRequest(t, s, "", "agents", map[string]string{"action": "delete", "id": other}, 200, "managed")
	if _, err := os.Stat(filepath.Join(dir, managedStateDir, "avatars", other)); !os.IsNotExist(err) {
		t.Fatal("the picture stayed", err)
	}
	edit(200, map[string]any{"job": "", "avatar": ""})
	if got := info(); got.Job != "" || got.Avatar != "" {
		t.Fatalf("%+v", got)
	}
}

func jwt(claims string) string {
	return "h." + base64.RawURLEncoding.EncodeToString([]byte(claims)) + ".s"
}

func authFile(access, refresh, extra string) string {
	return `{"version":1,"active_provider":"xai-oauth","providers":{"nous":{"tokens":{"access_token":"other"}}},"credential_pool":{"xai-oauth":[{"id":"a1","access_token":"` + access + `","refresh_token":"` + refresh + `"` + extra + `}]}}`
}

func TestPlanAccount(t *testing.T) {
	c, dir := newTestGrok(t)
	home := filepath.Join(dir, managedHermesDir)
	os.MkdirAll(home, 0o700)
	token := jwt(`{"email":"dana@example.com"}`)
	os.WriteFile(filepath.Join(home, "auth.json"), []byte(authFile(token, "SECRETREFRESH", "")), 0o600)
	_, st, body := grokDo(t, c, "GET", "")
	if !st.Connected || st.Account != "dana@example.com" || st.Expired {
		t.Fatalf("%+v", st)
	}
	if strings.Contains(body, "SECRET") || strings.Contains(body, token) {
		t.Fatal("a token left the server")
	}
	os.WriteFile(filepath.Join(home, "auth.json"), []byte(authFile(token, "r", `,"last_status":"dead"`)), 0o600)
	if _, st, _ = grokDo(t, c, "GET", ""); !st.Expired {
		t.Fatalf("a dead session looks fine: %+v", st)
	}

	// Signing in again happens on the side: the old session stays until the
	// new one is there, and other providers' sessions are not touched.
	if code, _, body := grokDo(t, c, "POST", `{"action":"start","again":true}`); code != 200 {
		t.Fatal(code, body)
	}
	waitGrok(t, c, func(s grokStatus) bool { return s.Code != "" })
	if now, _ := os.ReadFile(filepath.Join(home, "auth.json")); !strings.Contains(string(now), "dead") {
		t.Fatal("the old session was dropped too early")
	}
	os.WriteFile(filepath.Join(c.sidePath(), "go"), nil, 0o600)
	waitGrok(t, c, func(s grokStatus) bool { return s.State == "connected" && !s.Expired })
	now, _ := os.ReadFile(filepath.Join(home, "auth.json"))
	if !strings.Contains(string(now), "SECRETREFRESH") || !strings.Contains(string(now), `"other"`) {
		t.Fatalf("%s", now)
	}
	if _, err := os.Stat(c.sidePath()); !os.IsNotExist(err) {
		t.Fatal("a second copy of the session stayed", err)
	}
}

func TestFollowAndApplyConnections(t *testing.T) {
	s := liveServer(t, t.TempDir())
	other := newAgent(t, s, "Second", 201)
	wire := func(agent string) *managedRuntime {
		slot := s.agents.acquire(agent)
		defer slot.use.RUnlock()
		m := slot.server.backend.(*managedRuntime)
		m.hermesBin, m.extraEnv, m.gatewayPort = os.Args[0], []string{"AZARIS_FAKE_HERMES=1"}, freePort(t)
		return m
	}
	first, second := wire(defaultAgent), wire(other)
	shared := func(agent string) sharedConnection {
		return parsed[sharedConnection](t, agentRequest(t, s, agent, "setup/shared", nil, 200, "managed"))
	}
	agentRequest(t, s, other, "setup/shared", map[string]string{"action": "follow"}, 409, "managed")
	if code, got := setupReq(t, first, "POST", `{"provider":"openai","model":"gpt-6-sol","apiKey":"test-only-main-key"}`); code != 200 {
		t.Fatal(got)
	}
	if code, got := setupReq(t, second, "POST", `{"provider":"anthropic","model":"claude-opus-5-6","apiKey":"test-only-own-key"}`); code != 200 {
		t.Fatal(got)
	}
	if got := shared(other); got.Following || !got.CanFollow || got.MainProvider != "openai" || got.Agents != 2 {
		t.Fatalf("%+v", got)
	}
	agentRequest(t, s, other, "setup/shared", map[string]string{"action": "follow"}, 200, "managed")
	eventually(t, "it runs on the main agent's key", func() bool {
		_, st := setupReq(t, second, "GET", "")
		return shared(other).Following && st["model"] == "gpt-6-sol"
	})
	if got := agentRequest(t, s, other, "setup", nil, 200, "managed"); strings.Contains(got, "-key") {
		t.Fatal("a key reached the page")
	}
	agentRequest(t, s, defaultAgent, "setup/shared", map[string]string{"action": "follow"}, 409, "managed")

	if code, got := setupReq(t, second, "POST", `{"provider":"openrouter","model":"openai/gpt-6-astra","apiKey":"test-only-router-key"}`); code != 200 {
		t.Fatal(got)
	}
	got := parsed[map[string]any](t, agentRequest(t, s, other, "setup/shared", map[string]string{"action": "apply"}, 200, "managed"))
	if got["applied"] != 1.0 {
		t.Fatal(got)
	}
	if _, st := setupReq(t, first, "GET", ""); st["provider"] != "openrouter" {
		t.Fatal(st)
	}
	first.mu.Lock()
	defer first.mu.Unlock()
	if first.settings.Connections["openai"].APIKey != "test-only-main-key" {
		t.Fatal("the main agent's own key was thrown away")
	}
}

func TestStorage(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	put := func(rel string, size int) {
		path := filepath.Join(home, rel)
		os.MkdirAll(filepath.Dir(path), 0o700)
		if err := os.WriteFile(path, make([]byte, size), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	put("projects/site/video.mov", 120<<20)
	put(".npm/_cacache/x", 2<<20)
	put("notes.txt", 10)
	outside := filepath.Join(t.TempDir(), "big")
	os.WriteFile(outside, make([]byte, 110<<20), 0o600)
	os.Symlink(filepath.Dir(outside), filepath.Join(home, "link"))
	reply, _ := askFS(t, fsRequest{Op: "measure"}, "")
	use := reply.Use
	if use == nil || use.Total <= 0 || use.Free <= 0 {
		t.Fatalf("%+v", reply)
	}
	if len(use.Items) != 1 || use.Items[0].Path != "projects/site/video.mov" || use.Items[0].Dir || use.Caches < 2<<20 || use.Mine > 200<<20 {
		t.Fatalf("%+v", use)
	}
	if reply, _ := askFS(t, fsRequest{Op: "clearCaches"}, ""); reply.Freed < 2<<20 || reply.Freed > 3<<20 {
		t.Fatal(reply.Freed)
	}
	if reply, _ := askFS(t, fsRequest{Op: "delete", Path: "~/projects"}, ""); reply.Freed < 120<<20 {
		t.Fatal(reply.Freed)
	}
	if _, err := os.Stat(filepath.Join(home, ".npm/_cacache")); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(home, "notes.txt")); err != nil {
		t.Fatal(err)
	}
	s := newServer(config{Port: 3210}, replayBackend{})
	if got := agentRequest(t, s, "", "agent/storage", nil, 200, "replay"); !strings.Contains(got, `"available":false`) {
		t.Fatal(got)
	}
}

func hermesArchive(files map[string]string, zipped bool) []byte {
	var out bytes.Buffer
	if zipped {
		w := zip.NewWriter(&out)
		for name, text := range files {
			f, _ := w.Create(name)
			f.Write([]byte(text))
		}
		w.Close()
		return out.Bytes()
	}
	gz := gzip.NewWriter(&out)
	w := tar.NewWriter(gz)
	for name, text := range files {
		w.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeReg, Mode: 0o600, Size: int64(len(text))})
		w.Write([]byte(text))
	}
	w.WriteHeader(&tar.Header{Name: ".hermes/skills/evil", Typeflag: tar.TypeSymlink, Linkname: "/etc"})
	w.Close()
	gz.Close()
	return out.Bytes()
}

func TestImportAnAgent(t *testing.T) {
	files := map[string]string{
		".hermes/SOUL.md":                       "Talk like a pirate.",
		".hermes/memories/USER.md":              "Dana likes short answers.",
		".hermes/memories/MEMORY.md":            "The shop opens at nine.",
		".hermes/skills/mail/triage/SKILL.md":   "---\nname: triage\n---\nSort mail.",
		".hermes/skills/loose/SKILL.md":         "---\nname: loose\n---\nLoose.",
		".hermes/skills/mail/token.json":        "SECRET",
		".hermes/skills/loose/token-saving.md":  "Be brief.",
		".hermes/skills/loose/refresh_token.py": "print()",
		".hermes/.env":                          "OPENAI_API_KEY=SECRET",
		".hermes/auth.json":                     "SECRET",
		".hermes/../../etc/skills/x/SKILL.md":   "outside",
		".hermes/config.yaml":                   "model: x\nmcp_servers:\n  notion:\n    token: SECRET\nplatforms:\n  telegram:\n    token: SECRET\n",
		".hermes/profiles/sales/SOUL.md":        "Sell.",
		".hermes/profiles/sales/skills/a/b.txt": "x",
	}
	for _, zipped := range []bool{true, false} {
		s := liveServer(t, t.TempDir())
		home := s.backend.(*managedRuntime).hermesHome
		os.MkdirAll(filepath.Join(home, "skills/mail/triage"), 0o700)
		os.WriteFile(filepath.Join(home, "skills/mail/triage/SKILL.md"), []byte("mine"), 0o600)
		w := multipartRequest(t, s, defaultAgent, "agent/import", "agent", hermesArchive(files, zipped), nil)
		if w.Code != 200 || strings.Contains(w.Body.String(), "SECRET") {
			t.Fatal(w.Code, w.Body)
		}
		got := parsed[importReport](t, w.Body.String())
		if !slices.Equal(got.Secret, []string{"skills/mail/token.json"}) {
			t.Fatal(got.Secret)
		}
		for _, name := range []string{"token-saving.md", "refresh_token.py"} {
			if _, err := os.Stat(filepath.Join(home, "skills/imported/loose", name)); err != nil {
				t.Fatal("the skill came without a file it needs:", err)
			}
		}
		if !got.Persona || got.Memories != 2 || got.Skills != 1 || !slices.Equal(got.Connections, []string{"notion", "telegram"}) || !slices.Equal(got.Profiles, []string{"sales"}) {
			t.Fatalf("%+v", got)
		}
		soul, _ := os.ReadFile(filepath.Join(home, "SOUL.md"))
		if !strings.Contains(string(soul), "pirate") || !strings.Contains(string(soul), soulEnd) {
			t.Fatal("the persona or the managed part is missing")
		}
		for _, name := range []string{"SOUL.md", "skills/imported/loose/SKILL.md"} {
			s.workspace.files.observe(name)
			if past, err := s.workspace.files.revisions(name); err != nil || len(past) == 0 || past[0].Source != "you" {
				t.Fatalf("%s is not the owner's: %+v %v", name, past, err)
			}
		}
		if kept, _ := os.ReadFile(filepath.Join(home, "skills/mail/triage/SKILL.md")); string(kept) != "mine" {
			t.Fatal("a skill it had was replaced")
		}
		filepath.WalkDir(home, func(path string, d os.DirEntry, _ error) error {
			if raw, _ := os.ReadFile(path); strings.Contains(string(raw), "SECRET") {
				t.Error("a secret came along in", path)
			}
			return nil
		})
		if w := multipartRequest(t, s, defaultAgent, "agent/import", "a.zip", []byte("PK not a zip"), nil); w.Code != 422 {
			t.Fatal(w.Code)
		}
		if w := multipartRequest(t, s, defaultAgent, "agent/import", "agent", hermesArchive(files, zipped), map[string]string{"profile": "sales"}); w.Code != 200 {
			t.Fatal(w.Code, w.Body)
		}
	}
}
