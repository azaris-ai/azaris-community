package main

// In the Live container the server is root (with a short list of
// capabilities) and every agent's processes run as that agent's own Unix
// user. The server's settings, keys and chats belong to root; an agent's
// Hermes folder and the few files its tools must read belong to the agent.
// So an agent process can read its own things, never the server's or
// another agent's.
//
// Anywhere else (a test, a server started by hand, an older compose file) an
// agent has no user of its own, everything works as one user, and the tools
// that need the separation stay off.

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
)

const (
	agentUsers    = 999   // h01-h999 here, a01-a999 on the agents' computer
	agentUserBase = 11000 // matches Dockerfile.live
	agentRunDir   = "/run/azaris"
	mailDir       = "mail"   // under the state folder; the mail tools read it
	claudeDir     = "claude" // under the state folder; what Claude Code keeps
)

// agentUser is one agent's Unix user. nil means there is no separation.
type agentUser struct{ slot int }

func (u *agentUser) id() int { return agentUserBase + u.slot }

// name is the agent's login on the agents' computer.
func (u *agentUser) name() string { return fmt.Sprintf("a%02d", u.slot) }

// home is the agent's folder on its computer. A folder of the same name is
// Hermes' HOME here, so "~" means the same thing on both sides.
func (u *agentUser) home() string { return "/data/" + u.name() }

func (u *agentUser) runDir() string { return filepath.Join(agentRunDir, u.name()) }

// runAs starts cmd as the agent. Call it after setProcessGroup.
func runAs(u *agentUser, cmd *exec.Cmd) {
	if u != nil {
		setUser(cmd, u.id())
	}
}

// as runs fn with the agent's own file permissions. Files it makes belong to
// the agent, and a link the agent planted can't lead the server anywhere the
// agent couldn't go by itself. fn must not start goroutines that touch files.
func as(u *agentUser, fn func() error) error {
	if u == nil {
		return fn()
	}
	return withFileUser(u.id(), fn)
}

// agentOwned are the folders under an agent's state folder its processes use.
var agentOwned = []string{claudeDir, oldProviderDir, mailDir}

// prepareAgent makes an agent's folders and gives each to its owner. It looks
// at the owners on every start rather than keeping a marker, so a volume that
// an older release used in between, or a move that was cut off, is put right.
func prepareAgent(dir string, u *agentUser) error {
	state, home := filepath.Join(dir, managedStateDir), filepath.Join(dir, managedHermesDir)
	if u == nil {
		for _, d := range []string{dir, state, home, filepath.Join(state, mailDir)} {
			if err := os.MkdirAll(d, 0o700); err != nil {
				return fmt.Errorf("managed dir: %w", err)
			}
			if err := os.Chmod(d, 0o700); err != nil {
				return fmt.Errorf("managed dir: %w", err)
			}
		}
		return moveMailState(state)
	}
	if err := ownFolder(dir, 0, 0o711); err != nil {
		return err
	}
	if err := ownTree(state, 0, 0o711, agentOwned...); err != nil {
		return err
	}
	if err := ownFolder(filepath.Join(state, mailDir), u.id(), 0o700); err != nil {
		return err
	}
	if err := moveMailState(state); err != nil {
		return err
	}
	for _, d := range agentOwned {
		if err := ownTree(filepath.Join(state, d), u.id(), 0o700); err != nil {
			return err
		}
	}
	if err := ownTree(filepath.Join(dir, "documents"), 0, 0o700); err != nil {
		return err
	}
	return ownTree(home, u.id(), 0o700)
}

// moveMailState moves the mail settings of an earlier release into the folder
// the mail tools may read.
func moveMailState(state string) error {
	from, to := filepath.Join(state, oldMailFile), filepath.Join(state, mailDir, oldMailFile)
	old, err := os.Lstat(from)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	// Both exist after going back to an earlier release. The newer one counts.
	if now, err := os.Lstat(to); err == nil && !old.ModTime().After(now.ModTime()) {
		return os.Remove(from)
	}
	info, err := os.Lstat(filepath.Dir(to))
	if err != nil {
		return err
	}
	if owner := fileOwner(info); owner != fileOwner(old) {
		if err := os.Lchown(from, owner, owner); err != nil {
			return err
		}
	}
	return os.Rename(from, to)
}

// ownFolder makes one folder, or corrects the owner and mode of the one that
// is there.
func ownFolder(dir string, uid int, mode fs.FileMode) error {
	if err := os.Mkdir(dir, mode); err != nil && !errors.Is(err, fs.ErrExist) {
		return fmt.Errorf("managed dir: %w", err)
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() {
		return errors.New("managed dir: not a plain folder")
	}
	if info.Mode().Perm() != mode {
		if err := os.Chmod(dir, mode); err != nil {
			return fmt.Errorf("managed dir: %w", err)
		}
	}
	if fileOwner(info) != uid {
		if err := os.Lchown(dir, uid, uid); err != nil {
			return fmt.Errorf("managed dir: %w", err)
		}
	}
	return nil
}

// ownTree is ownFolder for everything inside too, except the folders in skip.
// The top folder changes hands last: until then the work is not done, and the
// next start does it again.
func ownTree(dir string, uid int, mode fs.FileMode, skip ...string) error {
	info, err := os.Lstat(dir)
	if err == nil && info.IsDir() && fileOwner(info) != uid {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return fmt.Errorf("managed dir: %w", err)
		}
		defer root.Close()
		err = fs.WalkDir(root.FS(), ".", func(path string, d fs.DirEntry, err error) error {
			if err != nil || path == "." {
				return err
			}
			for _, name := range skip {
				if path == name {
					return fs.SkipDir
				}
			}
			return root.Lchown(path, uid, uid) // links are changed, never followed
		})
		if err != nil {
			return fmt.Errorf("managed dir: %w", err)
		}
	}
	return ownFolder(dir, uid, mode)
}
