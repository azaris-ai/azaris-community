package hostbundle

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const img = "nousresearch/hermes-agent@sha256:9469b3e78b9545b6d576eb8887a95352e9a0ea83730eaf31431cf862ca1010e1"

func sample() Bundle {
	return Bundle{
		Image:     img,
		APIPort:   8642,
		HomeMount: "/opt/data",
		Env:       map[string]string{"HERMES_HOME": "/opt/data", "API_SERVER_KEY": "k'ey\nwith newline", "Z": ""},
		Files: []File{
			{Path: "/tmp/azaris/hermes/SOUL.md", Content: []byte("# soul\n")},
			{Path: "/tmp/azaris/hermes/config.yaml", Content: []byte("model: x\n")},
		},
		Boot: "echo boot",
	}
}

func TestValidate(t *testing.T) {
	if err := sample().Validate(); err != nil {
		t.Fatal(err)
	}
	cases := map[string]func(*Bundle){
		"tag image":       func(b *Bundle) { b.Image = "nousresearch/hermes-agent:latest" },
		"bad port":        func(b *Bundle) { b.APIPort = 0 },
		"relative home":   func(b *Bundle) { b.HomeMount = "opt/data" },
		"empty boot":      func(b *Bundle) { b.Boot = "  " },
		"bad env key":     func(b *Bundle) { b.Env["A-B"] = "x" },
		"env injection":   func(b *Bundle) { b.Env["A=1; rm -rf /; B"] = "x" },
		"file outside":    func(b *Bundle) { b.Files = append(b.Files, File{Path: "/opt/hermes/run.py"}) },
		"file traversal":  func(b *Bundle) { b.Files = append(b.Files, File{Path: "/tmp/azaris/../../etc/passwd"}) },
		"file duplicated": func(b *Bundle) { b.Files = append(b.Files, File{Path: "/tmp/azaris/hermes/SOUL.md"}) },
	}
	for name, mutate := range cases {
		b := sample()
		b.Env = map[string]string{"HERMES_HOME": "/opt/data"}
		mutate(&b)
		if b.Validate() == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestRevIsContentAddressedAndOrderFree(t *testing.T) {
	a, b := sample(), sample()
	b.Files = []File{a.Files[1], a.Files[0]}
	if a.Rev() != b.Rev() {
		t.Fatal("file order changed the rev")
	}
	b.Env["HERMES_HOME"] = "/elsewhere"
	if a.Rev() == b.Rev() {
		t.Fatal("a content change kept the rev")
	}
	if len(a.Rev()) != 32 {
		t.Fatalf("rev %q", a.Rev())
	}
}

func TestEnvScriptSurvivesAShell(t *testing.T) {
	env := map[string]string{"A": "plain", "B": "it's \"quoted\" $HOME `x`", "C": "two\nlines", "D": ""}
	script := EnvScript(env) + `printf '%s|%s|%s|%s' "$A" "$B" "$C" "$D"`
	out, err := exec.Command("/bin/sh", "-c", script).Output()
	if err != nil {
		t.Fatal(err)
	}
	if got, want := string(out), "plain|it's \"quoted\" $HOME `x`|two\nlines|"; got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestWriteLayoutAndIdempotence(t *testing.T) {
	root := t.TempDir()
	rev, err := Write(root, sample())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, rev)
	m, err := ReadManifest(dir)
	if err != nil || m.Image != img || m.APIPort != 8642 || m.Rev != rev {
		t.Fatalf("manifest %+v %v", m, err)
	}
	soul, err := os.ReadFile(filepath.Join(dir, "files", "tmp", "azaris", "hermes", "SOUL.md"))
	if err != nil || string(soul) != "# soul\n" {
		t.Fatalf("staged file: %q %v", soul, err)
	}
	if fi, _ := os.Stat(filepath.Join(dir, "env.sh")); fi.Mode().Perm() != 0o600 {
		t.Fatalf("env.sh mode %v", fi.Mode().Perm())
	}
	if image, _ := os.ReadFile(filepath.Join(dir, "image")); string(image) != img+"\n" {
		t.Fatalf("image file %q", image)
	}
	if boot, _ := os.ReadFile(filepath.Join(dir, "boot.sh")); string(boot) != "echo boot" {
		t.Fatalf("boot.sh %q", boot)
	}
	// Writing again is a no-op; no temp dirs are left behind.
	if rev2, err := Write(root, sample()); err != nil || rev2 != rev {
		t.Fatalf("rewrite: %s %v", rev2, err)
	}
	entries, _ := os.ReadDir(root)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".tmp-") {
			t.Fatalf("temp dir left: %s", e.Name())
		}
	}
	// A manifest copied under the wrong directory name is refused.
	other := filepath.Join(root, "0123")
	_ = os.Rename(dir, other)
	if _, err := ReadManifest(other); err == nil {
		t.Fatal("misnamed bundle accepted")
	}
}

func TestWriteRefusesAnInvalidBundle(t *testing.T) {
	b := sample()
	b.Image = "nousresearch/hermes-agent:latest"
	if _, err := Write(t.TempDir(), b); err == nil {
		t.Fatal("unpinned image written")
	}
}

func TestParseEnvScriptRoundTrips(t *testing.T) {
	env := map[string]string{"A": "plain", "B": "it's \"quoted\" $HOME `x`", "C": "two\nlines\n", "D": "", "E": "'''", "F": "ends with quote'"}
	got, err := ParseEnvScript(EnvScript(env))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != len(env) {
		t.Fatalf("got %d keys", len(got))
	}
	for k, v := range env {
		if got[k] != v {
			t.Errorf("%s: got %q want %q", k, got[k], v)
		}
	}
	for _, bad := range []string{"A=1\n", "export A=unquoted\n", "export A='open\n", "export 1A='x'\n", "export A='x'junk\n", "export A='x'\nrm -rf /\n"} {
		if _, err := ParseEnvScript(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}
