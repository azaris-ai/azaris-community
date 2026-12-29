package hostbundle

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// Azaris Cloud renders bundles and Macs keep them, so these bytes can't change.
// A new hash for the same bundle also restarts every agent it names.
func TestBundleFormatIsUnchanged(t *testing.T) {
	b := sample()
	if got, want := b.Rev(), "8806154246b27d7dc639f6ec3279f476"; got != want {
		t.Errorf("rev %s, want %s", got, want)
	}
	raw, _ := json.Marshal(b)
	if want := `{"image":"` + img + `","api_port":8642,"home_mount":"/opt/data","env":{"API_SERVER_KEY":"k'ey\nwith newline","HERMES_HOME":"/opt/data","Z":""},"files":[{"path":"/tmp/azaris/hermes/SOUL.md","content":"IyBzb3VsCg=="},{"path":"/tmp/azaris/hermes/config.yaml","content":"bW9kZWw6IHgK"}],"boot":"echo boot"}`; string(raw) != want {
		t.Errorf("json %s\nwant %s", raw, want)
	}
	b.HomeOf, b.Profile = "0b6f2a4e-3c1d-4e5f-8a9b-0c1d2e3f4a5b", "p1"
	rev, err := Write(t.TempDir(), b)
	if err != nil || rev != "98fd60fff8bf79eaf91efb50bdb8e6b2" {
		t.Errorf("profile's rev %s %v", rev, err)
	}

	root := t.TempDir()
	if rev, err = Write(root, b); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{
		"manifest.json": "{\n  \"format\": 1,\n  \"rev\": \"" + rev + "\",\n  \"image\": \"" + img + "\",\n  \"api_port\": 8642,\n  \"home_mount\": \"/opt/data\",\n  \"home_of\": \"0b6f2a4e-3c1d-4e5f-8a9b-0c1d2e3f4a5b\",\n  \"profile\": \"p1\"\n}\n",
		"image":         img + "\n",
		"env.sh":        "export API_SERVER_KEY='k'\\''ey\nwith newline'\nexport HERMES_HOME='/opt/data'\nexport Z=''\n",
		"boot.sh":       "echo boot",
	} {
		if got, _ := os.ReadFile(filepath.Join(root, rev, name)); string(got) != want {
			t.Errorf("%s:\n%s\nwant:\n%s", name, got, want)
		}
	}
	if SharedHomeMount != "/opt/host" {
		t.Errorf("shared home at %s", SharedHomeMount)
	}
}
