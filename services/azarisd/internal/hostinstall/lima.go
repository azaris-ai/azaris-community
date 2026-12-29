package hostinstall

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// manifest is the Lima the app's build shipped: each file's SHA-256, as in
// lima/MANIFEST ("<sha256>  <path>" lines, written by build-host.mjs).
type manifest struct {
	version string
	sums    map[string]string // path under lima/ → hex SHA-256
}

// errLimaChanged asks for the fix that works: a fresh copy of the app.
var errLimaChanged = errors.New("files inside the Azaris app were changed; download it again from azaris.ai and replace it")

// readManifest loads src/MANIFEST, which must be the one this binary was
// built with, and the version it vouches for.
func readManifest(src, want string) (manifest, error) {
	m := manifest{sums: map[string]string{}}
	b, err := os.ReadFile(filepath.Join(src, "MANIFEST"))
	if err != nil {
		return m, err
	}
	if sum := sha256.Sum256(b); want == "" || hex.EncodeToString(sum[:]) != want {
		return m, errLimaChanged
	}
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		sum, p, ok := strings.Cut(line, "  ")
		if !ok || len(sum) != 2*sha256.Size || !filepath.IsLocal(p) {
			return m, fmt.Errorf("bad Lima MANIFEST line %q", line)
		}
		m.sums[p] = sum
	}
	v, err := os.ReadFile(filepath.Join(src, "VERSION"))
	if err != nil {
		return m, err
	}
	if sum := sha256.Sum256(v); hex.EncodeToString(sum[:]) != m.sums["VERSION"] {
		return m, errLimaChanged
	}
	m.version = strings.TrimSpace(string(v))
	if !versionRe.MatchString(m.version) {
		return m, fmt.Errorf("bad Lima VERSION %q", m.version)
	}
	return m, nil
}

// copyLima copies the manifest's files, and nothing else, from src into a
// new folder dst, root-owned with group/other write bits dropped. Each file
// is checked as it is copied, so changing src meanwhile gains nothing.
func (o fileOps) copyLima(src, dst string, m manifest) error {
	made := map[string]bool{}
	var mkdir func(string) error
	mkdir = func(dir string) error {
		if made[dir] {
			return nil
		}
		if dir != dst {
			if err := mkdir(filepath.Dir(dir)); err != nil {
				return err
			}
		}
		if err := os.Mkdir(dir, 0o755); err != nil {
			return err
		}
		made[dir] = true
		return o.chown(dir, 0, 0)
	}
	for p, want := range m.sums {
		target := filepath.Join(dst, p)
		if err := mkdir(filepath.Dir(target)); err != nil {
			return err
		}
		sum, err := copyFile(filepath.Join(src, p), target)
		if err != nil {
			return err
		}
		if sum != want {
			return errLimaChanged
		}
		if err := o.chown(target, 0, 0); err != nil {
			return err
		}
	}
	return nil
}

// copyFile copies a regular file (never through a link) to a new one and
// returns what it copied's SHA-256.
func copyFile(src, dst string) (string, error) {
	in, err := os.OpenFile(src, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", err
	}
	defer in.Close()
	fi, err := in.Stat()
	if err != nil {
		return "", err
	}
	if !fi.Mode().IsRegular() {
		return "", fmt.Errorf("unexpected file type at %s", src)
	}
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, fi.Mode().Perm()&^0o022)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(out, h), in)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	return hex.EncodeToString(h.Sum(nil)), err
}
