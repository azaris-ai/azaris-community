package main

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestCuratedSkillsCatalogSafety(t *testing.T) {
	if len(curatedSkills) < 5 || len(curatedSkills) > 6 {
		t.Fatalf("expected 5-6 curated skills, got %d", len(curatedSkills))
	}
	if _, ok := curatedSkillByID["store-briefing"]; !ok {
		t.Fatal("curated catalog must include store-briefing")
	}
	pathRE := regexp.MustCompile(`^skills/[a-z0-9-]+/[a-z0-9-]+/SKILL\.md$`)
	forbidden := []string{
		"http://", "https://", "curl ", "wget ", "#!/",
		"api_key", "private_key", "bearer ", "ghp_", "sk-", "azaris.ai",
		"```bash", "```sh", "```python", "```js", "```javascript",
	}
	seenPaths := map[string]bool{}
	for _, skill := range curatedSkills {
		if !pathRE.MatchString(skill.RelPath) {
			t.Fatalf("skill %q has unexpected RelPath %q", skill.ID, skill.RelPath)
		}
		if seenPaths[skill.RelPath] {
			t.Fatalf("duplicate RelPath %q", skill.RelPath)
		}
		seenPaths[skill.RelPath] = true
		if !strings.HasPrefix(skill.Content, "---\nname: "+skill.ID+"\n") {
			t.Fatalf("skill %q missing Hermes YAML frontmatter", skill.ID)
		}
		if !strings.Contains(skill.Content, "\n---\n") {
			t.Fatalf("skill %q missing closing YAML frontmatter fence", skill.ID)
		}
		lower := strings.ToLower(skill.Content)
		for _, bad := range forbidden {
			if strings.Contains(lower, strings.ToLower(bad)) {
				t.Fatalf("skill %q contains forbidden pattern %q", skill.ID, bad)
			}
		}
	}
}

// liveWorkspace is a managed workspace whose agents have no model yet.
func liveWorkspace(t *testing.T, dir string) *server {
	t.Helper()
	s := newServer(config{Port: 3210}, replayBackend{})
	if err := s.configureManaged(t.Context(), dir, managedGatewayPort); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.agents.shutdown)
	if err := s.agents.restore(t.Context(), dir); err != nil {
		t.Fatal(err)
	}
	return s
}

func writeSkill(t *testing.T, home, dir, text string) {
	t.Helper()
	path := filepath.Join(home, "skills", dir, "SKILL.md")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func skillsOf(t *testing.T, s *server, agent string, body any) skillsResponse {
	t.Helper()
	return into[skillsResponse](t, request(s, agent, "skills", body), 200)
}

func hasSkill(resp skillsResponse, dir, origin string) bool {
	return slices.ContainsFunc(resp.Skills, func(v skillView) bool { return v.Dir == dir && v.Origin == origin })
}

func canAdd(resp skillsResponse, dir, origin string) bool {
	return slices.ContainsFunc(resp.Removed, func(v removedSkill) bool { return v.Dir == dir && v.Origin == origin })
}

func TestSkillsAreWhatTheAgentHas(t *testing.T) {
	image := filepath.Join(t.TempDir(), "skills")
	hermesSkills = image
	defer func() { hermesSkills = "/opt/hermes/skills" }()
	writeSkill(t, filepath.Dir(image), "research/arxiv", "---\nname: arxiv\ndescription: Papers.\n---\nImage copy")
	writeSkill(t, filepath.Dir(image), "apple/findmy", "---\nname: findmy\nplatforms: [macos]\n---\n")
	home := t.TempDir()
	files := newProfileStore(home, "managed", nil)
	saved := 0
	files.saved = func() { saved++ }
	store := newSkillStore(files)
	store.hands = true
	if err := store.seed(); err != nil {
		t.Fatal(err)
	}
	s := newServer(config{Port: 3210}, replayBackend{})
	s.workspace.files, s.workspace.skills = files, store
	if resp := skillsOf(t, s, "", nil); len(resp.Skills) != 5 || !canAdd(resp, "operations/store-briefing", "bundled") {
		t.Fatalf("a new agent starts with %+v", resp)
	}
	writeSkill(t, home, "research/arxiv", "---\nname: arxiv\n---\n")
	writeSkill(t, home, "apple/findmy", "---\nname: findmy\nplatforms: [macos]\n---\n")
	writeSkill(t, home, "garden/seed-order", "---\nname: seed-order\ndescription: >-\n  Order seeds\n  on time.\n---\nCall the shop.")
	writeSkill(t, home, documentSkill, "---\nname: reference-documents\n---\n")
	if err := os.WriteFile(filepath.Join(home, bundledManifest), []byte("arxiv:1\nfindmy:1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(home, filepath.Join(home, "skills", "linked")); err != nil {
		t.Fatal(err)
	}
	resp := skillsOf(t, s, "", nil)
	if len(resp.Skills) != 8 || !hasSkill(resp, "research/arxiv", "bundled") || !hasSkill(resp, "garden/seed-order", "local") || hasSkill(resp, "apple/findmy", "bundled") {
		t.Fatalf("%+v", resp.Skills)
	}
	for _, v := range resp.Skills {
		if v.ID == "seed-order" && (v.Summary != "Order seeds on time." || v.Command != "/seed-order") {
			t.Fatalf("%+v", v)
		}
	}

	// The one Documents keeps can be read, like any other, but not changed.
	r := request(s, "", "files?file="+documentIndexFile, nil)
	if r.Code != 200 || !strings.Contains(r.Body.String(), "name: reference-documents") {
		t.Fatal(r.Code, r.Body)
	}
	if err := files.save(profileDocument{File: documentIndexFile, Content: "x"}); err == nil {
		t.Fatal("the documents skill was written")
	}

	// Removed ones can come back, except the agent's own.
	for _, dir := range []string{"research/arxiv", "writing/clear-writing-editor", "garden/seed-order"} {
		resp = skillsOf(t, s, "", map[string]string{"action": "remove", "dir": dir})
		if slices.ContainsFunc(resp.Skills, func(v skillView) bool { return v.Dir == dir }) || canAdd(resp, dir, "bundled") != (dir != "garden/seed-order") {
			t.Fatalf("after removing %s: %+v", dir, resp)
		}
	}
	if skillsOf(t, s, "", map[string]string{"action": "add", "dir": "research/arxiv"}); saved != 4 {
		t.Fatalf("the agent was told %d times", saved)
	}
	if text, _ := os.ReadFile(filepath.Join(home, "skills/research/arxiv/SKILL.md")); !strings.HasSuffix(string(text), "Image copy") {
		t.Fatalf("came back as %q", text)
	}
	for _, dir := range []string{documentSkill, "../azaris", "garden", "/etc", "linked"} {
		if code := request(s, "", "skills", map[string]string{"action": "remove", "dir": dir}).Code; code == 200 {
			t.Fatal("removed", dir)
		}
	}
	// An update leaves an agent's choices alone.
	if err := store.seed(); err != nil || hasSkill(skillsOf(t, s, "", nil), "writing/clear-writing-editor", "bundled") {
		t.Fatal("a removed skill came back by itself", err)
	}
}

// Skills an earlier version installed stay, and nothing is added to them.
func TestOldAgentsKeepTheirSkills(t *testing.T) {
	dir := t.TempDir()
	home := filepath.Join(dir, managedHermesDir)
	old := curatedSkillByID["decision-brief"]
	writeSkill(t, home, "productivity/decision-brief", old.Content)
	s := liveWorkspace(t, dir)
	resp := skillsOf(t, s, "", nil)
	if len(resp.Skills) != 1 || !hasSkill(resp, "productivity/decision-brief", "bundled") || len(resp.Removed) != 5 {
		t.Fatalf("%+v", resp)
	}
}

func TestSkillsSharedWithEveryAgent(t *testing.T) {
	dir := t.TempDir()
	s := liveWorkspace(t, dir)
	fern, moss := newAgent(t, s, "Fern", 201), newAgent(t, s, "Moss", 201)
	home := func(agent string) string {
		if agent == "" {
			return filepath.Join(dir, managedHermesDir)
		}
		return filepath.Join(s.agents.profileDir(agent), managedHermesDir)
	}
	text := func(agent string) string {
		raw, _ := os.ReadFile(filepath.Join(home(agent), "skills/garden/seed-order/SKILL.md"))
		return string(raw)
	}
	sync := func() {
		s.agents.skills.mu.Lock()
		s.agents.skills.synced = time.Time{}
		s.agents.skills.mu.Unlock()
		s.agents.skills.sync(s.agents)
	}
	const one = "garden/seed-order"
	writeSkill(t, home(""), one, "first")
	if err := os.MkdirAll(filepath.Join(home(""), "skills", one, "scripts"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home(""), "skills", one, "scripts/run.sh"), []byte("echo"), 0o700); err != nil {
		t.Fatal(err)
	}
	writeSkill(t, home(moss), one, "moss has its own")

	resp := skillsOf(t, s, "", map[string]string{"action": "share", "dir": one})
	if len(resp.Results) != 2 || resp.Results[0] != (shareResult{"Fern", "ok"}) || resp.Results[1] != (shareResult{"Moss", "own"}) || !hasSkill(resp, one, "shared") {
		t.Fatalf("%+v", resp)
	}
	if info, err := os.Stat(filepath.Join(home(fern), "skills", one, "scripts/run.sh")); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatal("the script didn't come along", err)
	}
	if text(fern) != "first" || text(moss) != "moss has its own" || !hasSkill(skillsOf(t, s, moss, nil), one, "local") {
		t.Fatal("wrong copies")
	}

	// An edit on any agent reaches the others.
	writeSkill(t, home(fern), one, "second")
	if sync(); text("") != "second" {
		t.Fatalf("got %q", text(""))
	}
	doc := into[struct{ File profileDocument }](t, request(s, "", "files?file=skills/"+one+"/SKILL.md", nil), 200).File
	into[map[string]any](t, request(s, "", "files", map[string]string{"file": doc.File, "revision": doc.Revision, "content": "third"}), 200)
	if sync(); text(fern) != "third" || text(moss) != "moss has its own" {
		t.Fatalf("got %q", text(fern))
	}

	// One agent can go without, and take it back.
	if resp := skillsOf(t, s, fern, map[string]string{"action": "remove", "dir": one}); !canAdd(resp, one, "shared") {
		t.Fatalf("%+v", resp)
	}
	if sync(); text(fern) != "" {
		t.Fatal("came back by itself")
	}
	if skillsOf(t, s, fern, map[string]string{"action": "add", "dir": one}); text(fern) != "third" {
		t.Fatal("didn't come back")
	}

	// A new agent gets it, also after a restart.
	s.agents.shutdown()
	s = liveWorkspace(t, dir)
	late := newAgent(t, s, "Late", 201)
	if sync(); text(late) != "third" {
		t.Fatal("a new agent has no copy")
	}
	resp = skillsOf(t, s, "", map[string]string{"action": "unshare", "dir": one})
	if text("") != "third" || text(fern)+text(late) != "" || text(moss) == "" || !hasSkill(resp, one, "local") {
		t.Fatalf("%+v", resp)
	}
}
