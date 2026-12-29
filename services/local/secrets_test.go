package main

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// sealed turns encryption on for one test.
func sealed(t *testing.T, dataDir string) (keyDir string) {
	t.Helper()
	keyDir = t.TempDir()
	t.Cleanup(func() { secretsSeal = nil })
	if err := openSecrets(keyDir, dataDir); err != nil || secretsSeal == nil {
		t.Fatal(err)
	}
	return keyDir
}

func diskText(t *testing.T, dir string) string {
	t.Helper()
	var all bytes.Buffer
	filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			raw, _ := os.ReadFile(path)
			all.Write(raw)
		}
		return err
	})
	return all.String()
}

func TestSecretsAreSealed(t *testing.T) {
	dir := t.TempDir()
	state := filepath.Join(dir, managedStateDir)
	second := filepath.Join(dir, "agents", "0123", managedStateDir)
	old := map[string]string{
		filepath.Join(state, managedSettings):           "main-key",
		filepath.Join(state, appsFile):                  "app-key",
		filepath.Join(state, "telegram.json"):           "bot-key",
		filepath.Join(second, managedSettings):          "second-key",
		filepath.Join(second, "channel-slack.json"):     "slack-key",
		filepath.Join(dir, "voice", voiceSettingsFile):  "voice-key",
		filepath.Join(state, "agents.json"):             "plain",
		filepath.Join(dir, "voice", "model", "big.bin"): "plain",
	}
	for path, text := range old {
		os.MkdirAll(filepath.Dir(path), 0o700)
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	keyDir := sealed(t, dir)
	if got := diskText(t, dir); strings.Contains(got, "-key") || strings.Count(got, "plain") != 2 {
		t.Fatalf("%q", got)
	}
	for path, text := range old {
		if got, err := readSecret(path); err != nil || string(got) != text {
			t.Fatal(path, string(got), err)
		}
	}

	path := filepath.Join(state, managedSettings)
	before, _ := os.ReadFile(path)
	if err := writeSecret(path, []byte("main-key")); err != nil {
		t.Fatal(err)
	}
	if now, _ := os.ReadFile(path); !bytes.Equal(before, now) {
		t.Fatal("it wrote what was there already")
	}
	if err := writeSecret(path, []byte("new-key")); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(path); info.Mode() != 0o600 {
		t.Fatal(info.Mode())
	}
	if err := openSecrets(keyDir, dir); err != nil {
		t.Fatal(err)
	}
	if got, err := readSecret(path); err != nil || string(got) != "new-key" {
		t.Fatal(string(got), err)
	}

	// One file can't stand in for another.
	raw, _ := os.ReadFile(path)
	if _, err := unseal(filepath.Join(state, appsFile), raw); err == nil {
		t.Fatal("the settings passed for the apps")
	}

	env := map[string]string{"AZARIS_KEY_DIR": keyDir, "AZARIS_MANAGED_DIR": dir}
	if err := unsealAll(func(name string) string { return env[name] }); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(path); string(got) != "new-key" {
		t.Fatalf("%q", got)
	}
	env["AZARIS_KEY_DIR"] = t.TempDir()
	if err := unsealAll(func(name string) string { return env[name] }); err == nil {
		t.Fatal("it made a key to unseal with")
	}
}

func TestALostKeyKeepsNothingClosed(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, managedStateDir, appsFile)
	os.MkdirAll(filepath.Dir(path), 0o700)
	first := sealed(t, dir)
	if err := writeSecret(path, []byte("app-key")); err != nil {
		t.Fatal(err)
	}
	other := sealed(t, dir)
	h := newAppsHub()
	if err := h.open(filepath.Dir(path)); err != nil {
		t.Fatal("the app would not start: ", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if err := os.Rename(path+lockedEnd, path); err != nil {
		t.Fatal(err)
	}
	if err := openSecrets(first, dir); err != nil {
		t.Fatal(err)
	}
	if got, err := readSecret(path); err != nil || string(got) != "app-key" {
		t.Fatal(string(got), err)
	}

	os.WriteFile(filepath.Join(other, secretsKey), []byte("short"), 0o600)
	if err := openSecrets(other, dir); err != nil {
		t.Fatal("a damaged key kept the app closed: ", err)
	}
	if key, _ := os.ReadFile(filepath.Join(other, secretsKey)); len(key) != 32 {
		t.Fatal(len(key))
	}
}

// Without the key it should have, it starts, reads what is there and saves nothing.
func TestNoKeyMeansNoPlainKeys(t *testing.T) {
	dir := t.TempDir()
	state := filepath.Join(dir, managedStateDir)
	os.MkdirAll(state, 0o700)
	plain, locked := filepath.Join(state, managedSettings), filepath.Join(state, appsFile)
	if err := os.WriteFile(plain, []byte("earlier"), 0o600); err != nil {
		t.Fatal(err)
	}
	sealedText := []byte(sealedMark + "what a lost key sealed")
	if err := os.WriteFile(locked, sealedText, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { secretsSeal, secretsOff = nil, nil })
	if err := openSecrets(filepath.Join(dir, "missing"), dir); err != nil || secretsOff == nil || !secretsKept() {
		t.Fatal(err, secretsOff)
	}
	for _, path := range []string{plain, locked, filepath.Join(state, "telegram.json")} {
		if err := writeSecret(path, []byte("new-key")); err == nil {
			t.Fatal("it saved a key as plain text")
		}
	}
	if got := diskText(t, dir); strings.Contains(got, "new-key") {
		t.Fatalf("%q", got)
	}
	if got, err := readSecret(plain); err != nil || string(got) != "earlier" {
		t.Fatal(string(got), err)
	}
	if _, err := readSecret(locked); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(locked); !bytes.Equal(got, sealedText) {
		t.Fatal("it moved a file it can't open yet")
	}
	sealed(t, dir)
	if secretsOff != nil || writeSecret(plain, []byte("new-key")) != nil {
		t.Fatal("still off with a key")
	}
}

func TestPlanSignInsAreOnDiskSealedOnly(t *testing.T) {
	dir, live := t.TempDir(), filepath.Join(t.TempDir(), "plans")
	old := filepath.Join(dir, plansDir)
	put := func(path, text string) {
		t.Helper()
		os.MkdirAll(filepath.Dir(path), 0o700)
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	login := func(token string) string {
		return `{"version":1,"credential_pool":{"xai-oauth":[{"access_token":"` + token + `","refresh_token":"` + token + `"}]}}`
	}
	os.MkdirAll(filepath.Join(dir, managedStateDir), 0o700)
	put(filepath.Join(old, sharedDir, authStore), login("first-token"))
	put(filepath.Join(old, claudeDir, claudeLogin), claudeFile("claude-token", time.Now().Add(time.Hour)))
	sealed(t, dir)

	start := func() *planSessions {
		t.Helper()
		os.RemoveAll(live) // memory is empty after a start
		s, err := newPlanSessions(t.Context(), old, live, nil)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	stop := func(s *planSessions) { s.close(); s.settle(); s.settle() }
	saved := func() string {
		raw, err := os.ReadFile(filepath.Join(dir, managedStateDir, plansSaved))
		if err != nil {
			return ""
		}
		text, _ := unseal(plansSaved, raw)
		files := map[string][]byte{}
		json.Unmarshal(text, &files)
		var all string
		for _, raw := range files {
			all += string(raw)
		}
		return all
	}

	s := start()
	if !s.connected("supergrok") {
		t.Fatal("the sign-in did not come along")
	}
	if c, err := readClaude(s.claudeHome(), nil); err != nil || !c.renews() {
		t.Fatal(c, err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("the plain files are still there", err)
	}
	if got := diskText(t, dir); strings.Contains(got, "token") {
		t.Fatalf("%q", got)
	}

	put(s.shared(authStore), login("second-token"))
	eventually(t, "a renewed sign-in is saved while it runs", func() bool { return strings.Contains(saved(), "second-token") })
	put(s.shared(authStore), `{"version":1,"creden`) // half written
	time.Sleep(planSaveEvery + 200*time.Millisecond)
	if !strings.Contains(saved(), "second-token") {
		t.Fatal("half a file took the place of a sign-in")
	}
	put(s.shared(authStore), login("third-token"))
	stop(s)
	if !strings.Contains(saved(), "third-token") {
		t.Fatal("the last change is lost")
	}

	s = start()
	if raw, _ := os.ReadFile(s.shared(authStore)); !strings.Contains(string(raw), "third-token") {
		t.Fatalf("%s", raw)
	}
	os.Remove(filepath.Join(s.claudeHome(), claudeLogin))
	stop(s)
	if strings.Contains(saved(), "claude-token") {
		t.Fatal("signed out, and still saved")
	}

	// An earlier release was used in between and signed in again.
	put(filepath.Join(old, sharedDir, authStore), login("fourth-token"))
	s = start()
	stop(s)
	if got := saved(); !strings.Contains(got, "fourth-token") || strings.Contains(got, "third-token") {
		t.Fatal(got)
	}
}
