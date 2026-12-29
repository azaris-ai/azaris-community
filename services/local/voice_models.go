package main

// The two speech models: one hears and one speaks. They are about 1 GB, so
// they are downloaded when the owner first wants to talk and not with the app.
// Each comes from one fixed revision, and a file only gets its name once it
// has the size and hash written here.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"time"
)

type voiceFile struct {
	name string
	size int64
	hash string
}

type voiceModel struct {
	kind  string // the worker's name for it
	from  string
	files []voiceFile
}

// folder has the revision in its name, so a new one never mixes with the old.
func (m voiceModel) folder() string { return m.kind + "-" + filepath.Base(m.from)[:12] }

const (
	voiceHear  = "hear"
	voiceSpeak = "speak"
)

var voiceModels = []voiceModel{
	{
		kind: voiceHear, // NVIDIA Parakeet TDT 0.6B v3, CC-BY-4.0
		from: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/47ae16ffe8296c615b38407145d645adf5f9e8c0",
		files: []voiceFile{
			{"encoder.int8.onnx", 653312901, "269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8"},
			{"decoder.int8.onnx", 11845274, "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5"},
			{"joiner.int8.onnx", 6355277, "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98"},
			{"tokens.txt", 93939, "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"},
			{"bpe.vocab", 117408, "41d5e71b3591642eff088151efd7acd4e750124cc0054c8ba9fa3245187a4804"},
		},
	},
	{
		kind: voiceSpeak, // Kokoro 82M, Apache-2.0; espeak-ng-data GPL-3.0
		from: "https://huggingface.co/csukuangfj/kokoro-multi-lang-v1_0/resolve/f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b",
		files: []voiceFile{
			{"model.onnx", 325560556, "b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11"},
			{"voices.bin", 28200960, "1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29"},
			{"tokens.txt", 687, "6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425"},
			{"lexicon-us-en.txt", 5956885, "7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14"},
			{"lexicon-gb-en.txt", 6366635, "c4cbb37316f62210dff52718a7afcaae24f50c032cc75ab47ae67b831d1049e7"},
			{"espeak-ng-data/phontab", 55796, "886f3fa402cb0ba73d483aa8ad000af47a6b7cc06293c75a97913fba68a530f6"},
			{"espeak-ng-data/phonindex", 39074, "3ca7b8fa3b42624e4b0f152707e7a39245fce569aa99ea47c055d9e622fcf0c4"},
			{"espeak-ng-data/phondata", 550424, "4e0288957874029a8c3c9f41a8f517ad4bf18127046decbdd4b9d1d6807ce3a3"},
			{"espeak-ng-data/intonations", 2040, "3f8af65fd3eda9759a10f021d61361c120871f463515229c925995c7f90918cc"},
			{"espeak-ng-data/en_dict", 166944, "71bd330ba8a2e3e8076e631508208ef49449d6147c17b7bd2b4b1e1468292e35"},
			{"espeak-ng-data/es_dict", 49252, "3fa93e251eab80838a2d6207ee58c9c847270a65fe3fae98850e0185b5a2186c"},
			{"espeak-ng-data/fr_dict", 63727, "e399ab924c4d10beef1fc310b30ea56e4ddfd8b4b64b8ed978e9c65394d49b2d"},
			{"espeak-ng-data/it_dict", 152889, "111f968359c9ebe36b107a2565ba9f258bab337d3cbe37e44871980a8f21ce6b"},
			{"espeak-ng-data/pt_dict", 67817, "7e8398f15fa4a21db39a213381f28ec0d302b22663c644e865abb61a09c1b004"},
			{"espeak-ng-data/lang/gmw/en", 140, "4605d5330801de3641c6e366d15f129ea1f5ffbce8722642aba01ace07ab9c83"},
			{"espeak-ng-data/lang/gmw/en-US", 257, "41534c2a22df5dd4f1052ff9e1a33a3ea7bff5a26b5c02bdad5ba8ddb7524704"},
			{"espeak-ng-data/lang/gmw/en-GB-x-rp", 249, "d0625af7f58561b1b8cf96fd7f93eee6553bcb3eadb9020ae0757bf96e5115e5"},
			{"espeak-ng-data/lang/roa/es", 63, "966aa015ea5646d79f0ca4807cf5da7339aabd3782b55cfa5eb0d8c3fc8fc588"},
			{"espeak-ng-data/lang/roa/fr", 79, "95f44834b48c075dad13eace54d2c98ff79b81aa0074dd67eebaf66c2909eef8"},
			{"espeak-ng-data/lang/roa/it", 109, "0d9069eb9a96db1c55c131b2bb7d1f5255c68fbddc2199ffd3295b52519a3256"},
			{"espeak-ng-data/lang/roa/pt", 95, "a44060072f790e41912c57b7d52f7b6438c4383e0dabdb052f6fdb7aacc23493"},
			{"espeak-ng-data/lang/roa/pt-BR", 109, "84dd4e34c970fadbe32211eadecfdfaab52432479c0911e43300da88a33398ba"},
		},
	},
}

const (
	voiceStall = 45 * time.Second // without a byte
	voiceTries = 6
	voiceSpare = 500 << 20 // left free on the disk
)

var errVoiceRoom = plainError("There isn't enough free disk space for the voice models. Free up 2 GB and try again.")

// have says how much of the models is here, counting files cut off part way.
func (v *voiceBox) have() (have, all int64) {
	for _, m := range v.models {
		for _, f := range m.files {
			all += f.size
			path := filepath.Join(v.dir, m.folder(), f.name)
			if hasFile(path, f.size) {
				have += f.size
			} else if info, err := os.Lstat(path + ".part"); err == nil {
				have += min(info.Size(), f.size)
			}
		}
	}
	return have, all
}

func hasFile(path string, size int64) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && info.Size() == size
}

func (v *voiceBox) complete() bool {
	for _, m := range v.models {
		for _, f := range m.files {
			if !hasFile(filepath.Join(v.dir, m.folder(), f.name), f.size) {
				return false
			}
		}
	}
	return true
}

// fetch downloads what is missing. progress gets the bytes there are so far.
func (v *voiceBox) fetch(ctx context.Context, progress func(int64)) error {
	have, all := v.have()
	if _, free, err := roomIn(v.dir); err == nil && free < all-have+voiceSpare {
		return errVoiceRoom
	}
	done := int64(0)
	for _, m := range v.models {
		for _, f := range m.files {
			path := filepath.Join(v.dir, m.folder(), f.name)
			if !hasFile(path, f.size) {
				// The user that runs the models has to be able to read them.
				if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
					return err
				}
				if err := v.fetchFile(ctx, m.from+"/"+f.name, path, f, func(n int64) { progress(done + n) }); err != nil {
					return err
				}
			}
			done += f.size
			progress(done)
		}
	}
	return nil
}

func (v *voiceBox) fetchFile(ctx context.Context, url, path string, f voiceFile, progress func(int64)) error {
	part := path + ".part"
	var err error
	for failed, tries := 0, 0; failed < voiceTries && tries < 500; tries++ {
		if tries > 0 && !pause(ctx, v.wait<<min(failed, 4)) {
			return ctx.Err()
		}
		var n int64
		n, err = v.fetchPart(ctx, url, part, f.size, progress)
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case errors.Is(err, syscall.ENOSPC):
			return errVoiceRoom
		case err != nil && n > 1<<20:
			failed = 0 // it got somewhere, so a slow line gets its time
			continue
		case err != nil:
			failed++
			continue
		}
		if err = checkHash(part, f); err != nil {
			os.Remove(part) // from the start again
			failed += 2
			continue
		}
		if err = os.Chmod(part, 0o644); err != nil {
			return err
		}
		return os.Rename(part, path)
	}
	return err
}

// fetchPart goes on where the last try stopped. n is how much it added.
func (v *voiceBox) fetchPart(ctx context.Context, url, part string, size int64, progress func(int64)) (n int64, err error) {
	out, err := os.OpenFile(part, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return 0, err
	}
	defer out.Close()
	info, err := out.Stat()
	if err != nil {
		return 0, err
	}
	at := info.Size()
	if at == size {
		return 0, nil
	}
	if at > size {
		at = 0
		if err := out.Truncate(0); err != nil {
			return 0, err
		}
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stalled := time.AfterFunc(voiceStall, cancel)
	defer stalled.Stop()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", "azaris-community")
	req.Header.Set("Accept-Encoding", "identity")
	if at > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", at))
	}
	res, err := v.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusPartialContent && at > 0:
	case res.StatusCode == http.StatusOK:
		at = 0
		if err := out.Truncate(0); err != nil {
			return 0, err
		}
	default:
		return 0, fmt.Errorf("the download answered %d", res.StatusCode)
	}
	buf := make([]byte, 256<<10)
	body := io.LimitReader(res.Body, size-at)
	for {
		got, readErr := body.Read(buf)
		if got > 0 {
			stalled.Reset(voiceStall)
			if _, err := out.Write(buf[:got]); err != nil {
				return n, err
			}
			n += int64(got)
			progress(at + n)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return n, readErr
		}
	}
	if at+n != size {
		return n, io.ErrUnexpectedEOF
	}
	return n, out.Close()
}

func checkHash(path string, f voiceFile) error {
	in, err := os.Open(path)
	if err != nil {
		return err
	}
	defer in.Close()
	sum := sha256.New()
	if _, err := io.Copy(sum, in); err != nil {
		return err
	}
	if hex.EncodeToString(sum.Sum(nil)) != f.hash {
		return errors.New("a voice file arrived damaged")
	}
	return nil
}

// tidy removes the models of an earlier release.
func (v *voiceBox) tidy() {
	keep := []string{voiceSettingsFile}
	for _, m := range v.models {
		keep = append(keep, m.folder())
	}
	entries, _ := os.ReadDir(v.dir)
	for _, e := range entries {
		if !slices.Contains(keep, e.Name()) {
			os.RemoveAll(filepath.Join(v.dir, e.Name()))
		}
	}
}
