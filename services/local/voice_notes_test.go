package main

import (
	"context"
	"encoding/binary"
	"io"
	"strings"
	"testing"
)

func TestVoiceNotesBecomeText(t *testing.T) {
	dir := tempDir(t)
	s := chatServer(t, dir, scripted(func(_ context.Context, _, prompt string, _ *activityStream, emit func(string) error) event {
		emit(prompt)
		return evDone
	}))
	s.agents.voice = readyVoice(t).agents.voice
	desk, box := newChannelDesk(s), &inbox{}
	for _, c := range []struct {
		body        string
		has, hasNot []string
	}{
		{"5", []string{"voice.ogg is a voice note. This is what was said in it, turned into text:]\n160000 at 16000"}, []string{"type it", "10 minutes"}},
		{"70", []string{" at 16000, job", " at 16000, job"}, []string{"2240000"}}, // in pieces
		{"700", []string{"more than 10 minutes"}, nil},
		{"noise", []string{"could not be turned into text", "type it"}, []string{" at 16000"}},
	} {
		file := channelFile{name: "voice.ogg", voice: true, open: func(context.Context) (io.ReadCloser, error) {
			return io.NopCloser(strings.NewReader(c.body)), nil
		}}
		desk.take(t.Context(), channelMessage{channel: "telegram", key: "42", files: []channelFile{file}}, box.post)()
		said := box.last().text
		for _, want := range c.has {
			if !strings.Contains(said, want) {
				t.Errorf("%s: no %q in %q", c.body, want, said)
			}
		}
		for _, not := range c.hasNot {
			if strings.Contains(said, not) {
				t.Errorf("%s: %q in %q", c.body, not, said)
			}
		}
	}
}

func TestVoiceNotesAreCutWhereItIsQuiet(t *testing.T) {
	sound := make([]byte, 2*50*noteRate)
	for i := range len(sound) / 2 {
		if second := i / noteRate; second != 25 { // the only pause
			binary.LittleEndian.PutUint16(sound[2*i:], 8000)
		}
	}
	if at := noteCut(sound) / 2; at < 25*noteRate || at >= 26*noteRate {
		t.Errorf("cut at %d", at/noteRate)
	}
	if short := sound[:2*notePiece]; noteCut(short) != len(short) {
		t.Error("a short one is cut")
	}
	loud := make([]byte, 2*50*noteRate)
	for i := range len(loud) / 2 {
		binary.LittleEndian.PutUint16(loud[2*i:], 0x8000) // the lowest there is
	}
	if n := noteCut(loud); n <= 0 || n%2 != 0 || n > 2*notePiece {
		t.Error(n)
	}
}
