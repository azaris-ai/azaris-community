package main

// Hermes and Claude Code read and renew the plan sign-ins themselves, as plain
// files. So those files are in memory only, in /run/plans, and this server
// keeps a sealed copy of them on the disk that it renews when they change.

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"maps"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	plansRunDir   = "/run/plans" // a tmpfs in compose.live.yaml
	plansSaved    = "plans.json" // under the state folder
	planSaveEvery = 500 * time.Millisecond
	planSaveAgain = 5 * time.Second // after a save that failed
)

// What is worth keeping of the plans folder, and how each file is made.
var keptPlans = map[string]fs.FileMode{
	filepath.Join(sharedDir, authStore):     sharedFileMode,
	filepath.Join(claudeDir, claudeLogin):   0o600,
	filepath.Join(claudeDir, claudeAccount): 0o600,
}

type planCopy struct {
	path string            // the sealed copy
	last map[string][]byte // what is in it
	stop chan struct{}
	done chan struct{}
	once sync.Once
}

// planFiles reads the sign-ins below dir. before stands in for a file that is
// only half written.
func planFiles(dir string, before map[string][]byte) (map[string][]byte, error) {
	found := map[string][]byte{}
	for name := range keptPlans {
		path := filepath.Join(dir, name)
		info, err := os.Lstat(path)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() || info.Size() > 4<<20 {
			continue
		}
		raw, err := os.ReadFile(path)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		if err == nil && !json.Valid(raw) {
			raw = before[name]
		}
		if raw != nil {
			found[name] = raw
		}
	}
	return found, nil
}

// load fills the folder in memory from the sealed copy at path, and keeps the
// copy up to date from then on. old is where the files were on the disk: they
// come first, since an earlier release may have renewed them there, and go once
// they are sealed.
func (s *planSessions) load(path, old string) error {
	saved := map[string][]byte{}
	raw, err := readSecret(path)
	if err == nil && json.Unmarshal(raw, &saved) != nil {
		log.Print("plans: the saved sign-ins can't be read")
		saved = map[string][]byte{}
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	plain, err := planFiles(old, nil)
	if err != nil {
		return err
	}
	now := maps.Clone(saved)
	maps.Copy(now, plain)
	err = as(s.user, func() error {
		for name, mode := range keptPlans {
			if raw, ok := now[name]; ok {
				if s.user == nil {
					mode = 0o600
				}
				if err := putFile(filepath.Join(s.dir, name), raw, mode); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.copy = &planCopy{path: path, last: saved, stop: make(chan struct{}), done: make(chan struct{})}
	if err := s.saveCopy(); err != nil {
		log.Printf("plans: could not seal the sign-ins: %v", err)
	} else if err := os.RemoveAll(old); err != nil {
		log.Printf("plans: could not remove the unsealed sign-ins: %v", err)
	}
	go s.keepCopy()
	return nil
}

func (s *planSessions) saveCopy() error {
	var now map[string][]byte
	err := as(s.user, func() (err error) {
		now, err = planFiles(s.dir, s.copy.last)
		return err
	})
	if err != nil || maps.EqualFunc(now, s.copy.last, bytes.Equal) {
		return err
	}
	raw, err := json.Marshal(now)
	if err != nil {
		return err
	}
	if err := writeSecret(s.copy.path, raw); err != nil {
		return err
	}
	s.copy.last = now
	return nil
}

func (s *planSessions) keepCopy() {
	defer close(s.copy.done)
	failed := false
	for wait := planSaveEvery; ; {
		stopped := false
		select {
		case <-s.copy.stop:
			stopped = true
		case <-time.After(wait):
		}
		err := s.saveCopy()
		if err != nil && !failed {
			log.Printf("plans: could not save the sign-ins, and a restart would end them: %v", err)
		}
		if failed, wait = err != nil, planSaveEvery; failed {
			wait = planSaveAgain
		}
		if stopped {
			return
		}
	}
}

// settle saves the sign-ins one last time. Every agent has stopped, so nobody
// renews one any more.
func (s *planSessions) settle() {
	if s == nil || s.copy == nil {
		return
	}
	s.copy.once.Do(func() { close(s.copy.stop) })
	<-s.copy.done
}
