// Package hostbundle is the boot bundle a hosting Mac starts its agents from:
// the image digest, environment, staged files and boot script the same agent
// would start from in Azaris Cloud, written to the VM's data disk so a reboot
// or an outage never needs a call to us.
//
// Azaris Cloud renders a bundle and azarisd stores it. The JSON, the revision
// hash and the files on disk are a contract between the two, so changing any
// of them breaks Macs that have not updated.
//
// On disk, one directory per revision:
//
//	<rev>/manifest.json   format, rev, image, ports, home mount, shared home
//	<rev>/image           the pinned image reference, one line (for the guest's start script)
//	<rev>/env.sh          `export KEY='value'` lines, sourced in the container
//	<rev>/files/<path>    each staged file at its absolute guest path
//	<rev>/boot.sh         the boot script
//
// rev is the SHA-256 of the canonical bundle, so the same render always lands
// in the same directory and a changed render never overwrites a good one.
package hostbundle

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// Format is the on-disk format version in manifest.json.
const Format = 1

// Bundle is one agent machine's launch, as staged on a Mac.
type Bundle struct {
	// Image must be pinned by digest (repo@sha256:…); a tag is refused, so a
	// Mac that is offline re-runs exactly what it last ran.
	Image string `json:"image"`
	// APIPort is the host agent's API inside the VM (8642).
	APIPort int `json:"api_port"`
	// HomeMount is where the data disk's agent home is mounted (/opt/data).
	HomeMount string `json:"home_mount"`
	// HomeOf and Profile run a former hosted profile as it ran in the
	// cloud: in Hermes profile mode over its main agent's home (HomeOf, an
	// agent id on the same Mac), from <that home>/profiles/<Profile>. The
	// profile's folder is mounted at HomeMount and the main agent's home at
	// SharedHomeMount, so the profile reads its main agent's auth store
	// (one ChatGPT sign-in, refreshed under Hermes's lock). Both or neither.
	HomeOf  string            `json:"home_of,omitempty"`
	Profile string            `json:"profile,omitempty"`
	Env     map[string]string `json:"env"`
	Files   []File            `json:"files"`
	// Boot is the script the container's /bin/sh runs.
	Boot string `json:"boot"`
}

// File is one staged file at an absolute guest path.
type File struct {
	Path    string `json:"path"`
	Content []byte `json:"content"`
}

// Manifest is manifest.json.
type Manifest struct {
	Format    int    `json:"format"`
	Rev       string `json:"rev"`
	Image     string `json:"image"`
	APIPort   int    `json:"api_port"`
	HomeMount string `json:"home_mount"`
	HomeOf    string `json:"home_of,omitempty"`
	Profile   string `json:"profile,omitempty"`
}

// SharedHomeMount is where a profile's main agent's home is mounted.
const SharedHomeMount = "/opt/host"

var (
	envKeyRe  = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	agentIDRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	profileRe = regexp.MustCompile(`^[a-z0-9]{1,32}$`)
	digestRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9._/-]*(:[0-9]+)?/?[a-z0-9._/-]*@sha256:[0-9a-f]{64}$`)
	stagedDir = "/tmp/azaris/"
)

// Validate checks a bundle before it is written or started.
func (b Bundle) Validate() error {
	if !digestRe.MatchString(b.Image) {
		return fmt.Errorf("image %q is not pinned by digest", b.Image)
	}
	if b.APIPort <= 0 || b.APIPort > 65535 {
		return fmt.Errorf("api port %d out of range", b.APIPort)
	}
	if !strings.HasPrefix(b.HomeMount, "/") {
		return fmt.Errorf("home mount %q is not absolute", b.HomeMount)
	}
	if strings.TrimSpace(b.Boot) == "" {
		return errors.New("empty boot script")
	}
	if (b.HomeOf == "") != (b.Profile == "") {
		return errors.New("home_of and profile go together")
	}
	if b.HomeOf != "" && (!agentIDRe.MatchString(b.HomeOf) || !profileRe.MatchString(b.Profile)) {
		return fmt.Errorf("shared home %q / profile %q malformed", b.HomeOf, b.Profile)
	}
	for k := range b.Env {
		if !envKeyRe.MatchString(k) {
			return fmt.Errorf("env key %q is not a shell identifier", k)
		}
	}
	seen := map[string]bool{}
	for _, f := range b.Files {
		clean := path.Clean(f.Path)
		// Staged files only ever go under /tmp/azaris (the boot script moves
		// them into the home); anything else would let a bundle overwrite
		// the image's own files.
		if clean != f.Path || !strings.HasPrefix(clean, stagedDir) {
			return fmt.Errorf("file path %q is outside %s", f.Path, stagedDir)
		}
		if seen[clean] {
			return fmt.Errorf("file %q staged twice", f.Path)
		}
		seen[clean] = true
	}
	return nil
}

// Rev is the content hash naming this bundle's directory.
func (b Bundle) Rev() string {
	c := b
	c.Files = append([]File(nil), b.Files...)
	sort.Slice(c.Files, func(i, j int) bool { return c.Files[i].Path < c.Files[j].Path })
	// encoding/json sorts map keys, so this is canonical.
	raw, _ := json.Marshal(struct {
		Format int `json:"format"`
		Bundle
	}{Format, c})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])[:32]
}

// EnvScript renders env.sh: one `export KEY='value'` per key, sorted, with
// single quotes escaped, so any value (newlines included) survives.
func EnvScript(env map[string]string) string {
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var sb strings.Builder
	for _, k := range keys {
		sb.WriteString("export ")
		sb.WriteString(k)
		sb.WriteString("='")
		sb.WriteString(strings.ReplaceAll(env[k], "'", `'\''`))
		sb.WriteString("'\n")
	}
	return sb.String()
}

// Write stores the bundle under root/<rev> and returns rev. Writing is
// atomic per revision (a temp dir renamed into place) and idempotent: an
// existing revision directory is left as it is.
func Write(root string, b Bundle) (string, error) {
	if err := b.Validate(); err != nil {
		return "", err
	}
	rev := b.Rev()
	dst := filepath.Join(root, rev)
	if _, err := os.Stat(filepath.Join(dst, "manifest.json")); err == nil {
		return rev, nil
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return "", err
	}
	tmp, err := os.MkdirTemp(root, ".tmp-"+rev+"-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	write := func(rel string, data []byte, mode os.FileMode) error {
		p := filepath.Join(tmp, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		return os.WriteFile(p, data, mode)
	}
	man, _ := json.MarshalIndent(Manifest{Format: Format, Rev: rev, Image: b.Image, APIPort: b.APIPort, HomeMount: b.HomeMount, HomeOf: b.HomeOf, Profile: b.Profile}, "", "  ")
	if err := write("manifest.json", append(man, '\n'), 0o644); err != nil {
		return "", err
	}
	if err := write("image", []byte(b.Image+"\n"), 0o644); err != nil {
		return "", err
	}
	// env.sh holds the agent's own keys: readable by the owner of the
	// directory only (azarisd's service account; root inside the VM).
	if err := write("env.sh", []byte(EnvScript(b.Env)), 0o600); err != nil {
		return "", err
	}
	if err := write("boot.sh", []byte(b.Boot), 0o644); err != nil {
		return "", err
	}
	for _, f := range b.Files {
		if err := write(path.Join("files", strings.TrimPrefix(f.Path, "/")), f.Content, 0o644); err != nil {
			return "", err
		}
	}
	if err := os.Rename(tmp, dst); err != nil {
		if _, statErr := os.Stat(filepath.Join(dst, "manifest.json")); statErr == nil {
			return rev, nil // a concurrent writer got there first
		}
		return "", err
	}
	return rev, nil
}

// ReadManifest reads <dir>/manifest.json and checks it names dir's revision.
func ReadManifest(dir string) (Manifest, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return Manifest{}, err
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return Manifest{}, err
	}
	if m.Format != Format {
		return Manifest{}, fmt.Errorf("bundle format %d, this build reads %d", m.Format, Format)
	}
	if m.Rev != filepath.Base(dir) {
		return Manifest{}, fmt.Errorf("manifest rev %s doesn't match directory %s", m.Rev, filepath.Base(dir))
	}
	return m, nil
}

// ParseEnvScript reads env.sh back. It accepts only what EnvScript writes
// (`export KEY='…'` with '\” escapes, values spanning lines), so a file
// that was edited into anything else is refused rather than half-read.
func ParseEnvScript(script string) (map[string]string, error) {
	env := map[string]string{}
	rest := script
	for rest != "" {
		line, more, _ := strings.Cut(rest, "\n")
		if line == "" {
			rest = more
			continue
		}
		if !strings.HasPrefix(line, "export ") {
			return nil, fmt.Errorf("env.sh: unexpected line %q", truncate(line))
		}
		body := rest[len("export "):]
		eq := strings.Index(body, "='")
		if eq <= 0 || !envKeyRe.MatchString(body[:eq]) {
			return nil, fmt.Errorf("env.sh: bad assignment %q", truncate(line))
		}
		key := body[:eq]
		var val strings.Builder
		i := eq + 2
		closed := false
		for i < len(body) {
			if strings.HasPrefix(body[i:], `'\''`) {
				val.WriteByte('\'')
				i += 4
				continue
			}
			if body[i] == '\'' {
				closed = true
				i++
				break
			}
			val.WriteByte(body[i])
			i++
		}
		if !closed || (i < len(body) && body[i] != '\n') {
			return nil, fmt.Errorf("env.sh: unterminated value for %s", key)
		}
		env[key] = val.String()
		if i < len(body) {
			i++ // the newline
		}
		rest = body[i:]
	}
	return env, nil
}

// ReadEnv reads <dir>/env.sh.
func ReadEnv(dir string) (map[string]string, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "env.sh"))
	if err != nil {
		return nil, err
	}
	return ParseEnvScript(string(raw))
}

func truncate(s string) string {
	if len(s) > 40 {
		return s[:40] + "…"
	}
	return s
}
