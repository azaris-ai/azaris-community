package main

// Saved keys are sealed on disk: model keys, connected apps, channel tokens,
// the voice key and the plan sign-ins (plan_secrets.go). What opens them is a
// random key in a folder of its own, AZARIS_KEY_DIR. In Live that is a second
// volume, so a copy or a backup of the data has nothing in it that works.
// Whoever controls Docker on this computer can read both.
//
// Without AZARIS_KEY_DIR, as in development, the files stay plain.

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
)

const (
	sealedMark = "azaris-sealed-1\n"
	lockedEnd  = ".locked" // what a file is called that this key doesn't open
	secretsKey = "key"
)

// secretsSeal is set once, before anything is read. nil keeps files plain,
// unless there should have been a key: then secretsOff says why there is none,
// and nothing new is saved.
var (
	secretsSeal cipher.AEAD
	secretsOff  error
)

// secretsKept: what is on the disk is sealed, or isn't written at all.
func secretsKept() bool { return secretsSeal != nil || secretsOff != nil }

// savedSecrets are the files under the data folder that hold keys.
var savedSecrets = func() (all []string) {
	for _, home := range []string{".", filepath.Join("agents", "*")} {
		for _, name := range []string{managedSettings, chatgptSaved, chatgptLimitsSaved, appsFile, "channel-*.json", "telegram.json", "gateway-key"} {
			all = append(all, filepath.Join(home, managedStateDir, name))
		}
	}
	return append(all, filepath.Join("voice", voiceSettingsFile))
}()

// openSecrets reads the key in keyDir, or makes one, and seals what an earlier
// release left plain in dataDir.
func openSecrets(keyDir, dataDir string) error {
	secretsOff = nil
	if keyDir == "" {
		return nil
	}
	path := filepath.Join(keyDir, secretsKey)
	key, err := os.ReadFile(path)
	if err == nil && len(key) != 32 {
		log.Print("the key for saved keys is damaged, so there is a new one")
		if err := os.Rename(path, path+lockedEnd); err != nil {
			return err
		}
		err = fs.ErrNotExist
	}
	if errors.Is(err, fs.ErrNotExist) {
		if key, err = makeSecretsKey(keyDir, path); err != nil {
			// A full disk must not keep the app closed, nor have it write keys
			// that anyone with the data can read.
			secretsSeal = nil
			secretsOff = fmt.Errorf("Azaris can't save keys or sign-ins, because it couldn't make the key that encrypts them. Free up some disk space and restart it (%w)", err)
			log.Print(secretsOff)
			return nil
		}
	}
	if err != nil {
		return err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	if secretsSeal, err = cipher.NewGCMWithRandomNonce(block); err != nil {
		return err
	}
	return eachSecret(dataDir, func(path string, raw []byte) error {
		if bytes.HasPrefix(raw, []byte(sealedMark)) {
			return nil
		}
		return writeSecret(path, raw)
	})
}

func makeSecretsKey(dir, path string) ([]byte, error) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return nil, err
	}
	if err := writePrivateFile(path, key); err != nil {
		return nil, err
	}
	// It has to be on the disk before anything that needs it.
	d, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	defer d.Close()
	return key, d.Sync()
}

// eachSecret goes on after a file that can't be changed: a full disk is no
// reason to stay closed.
func eachSecret(dataDir string, do func(path string, raw []byte) error) error {
	for _, pattern := range savedSecrets {
		paths, err := filepath.Glob(filepath.Join(dataDir, pattern))
		if err != nil {
			return err
		}
		for _, path := range paths {
			if info, err := os.Lstat(path); err != nil || !info.Mode().IsRegular() || info.Size() > 64<<20 {
				continue
			}
			raw, err := os.ReadFile(path)
			if err == nil {
				err = do(path, raw)
			}
			if err != nil {
				log.Printf("saved keys: %v", err)
			}
		}
	}
	return nil
}

// readSecret reads what writeSecret saved, or a plain file. One that this key
// doesn't open is set aside and counts as missing, so the owner connects it
// again rather than facing an app that won't start.
func readSecret(path string) ([]byte, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	text, err := unseal(path, raw)
	if err == nil {
		return text, nil
	}
	if secretsOff != nil {
		return nil, &fs.PathError{Op: "open", Path: path, Err: fs.ErrNotExist}
	}
	log.Printf("%s was saved with another key and has to be set up again; the old file is kept as %s", filepath.Base(path), filepath.Base(path)+lockedEnd)
	if err := os.Rename(path, path+lockedEnd); err != nil {
		return nil, err
	}
	return nil, &fs.PathError{Op: "open", Path: path, Err: fs.ErrNotExist}
}

// unseal gives a plain file back as it is. The name is part of the seal, so
// one file can't stand in for another.
func unseal(path string, raw []byte) ([]byte, error) {
	body, sealed := bytes.CutPrefix(raw, []byte(sealedMark))
	if !sealed {
		return raw, nil
	}
	if secretsSeal == nil {
		return nil, errors.New("no key")
	}
	return secretsSeal.Open(nil, nil, body, []byte(filepath.Base(path)))
}

// writeSecret is writePrivateFile for a file with keys in it.
func writeSecret(path string, data []byte) error {
	if secretsOff != nil {
		return secretsOff
	}
	if secretsSeal == nil {
		return writePrivateFile(path, data)
	}
	// Every seal is different, so putFile can't tell that nothing changed.
	if info, err := os.Lstat(path); err == nil && info.Mode() == 0o600 {
		if raw, err := os.ReadFile(path); err == nil && bytes.HasPrefix(raw, []byte(sealedMark)) {
			if text, err := unseal(path, raw); err == nil && bytes.Equal(text, data) {
				return nil
			}
		}
	}
	return writePrivateFile(path, append([]byte(sealedMark), secretsSeal.Seal(nil, nil, data, []byte(filepath.Base(path)))...))
}

// unsealAll makes the files plain again, for an earlier release. The app has
// to be stopped, and the next start of this one seals them.
func unsealAll(getenv func(string) string) error {
	keyDir, dataDir := getenv("AZARIS_KEY_DIR"), getenv("AZARIS_MANAGED_DIR")
	if keyDir == "" || dataDir == "" {
		return errors.New("this needs both volumes: see docs/hermes.md")
	}
	if _, err := os.Stat(filepath.Join(keyDir, secretsKey)); err != nil {
		return fmt.Errorf("no key to open them with: %w", err)
	}
	if err := openSecrets(keyDir, dataDir); err != nil {
		return err
	}
	failed := 0
	err := eachSecret(dataDir, func(path string, raw []byte) error {
		text, err := unseal(path, raw)
		if err == nil {
			err = writePrivateFile(path, text)
		}
		if err != nil {
			failed++
		}
		return err
	})
	if err == nil && failed > 0 {
		err = fmt.Errorf("%d files stay sealed", failed)
	}
	return err
}
