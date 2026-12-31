package main

// Voice notes people send on a channel, turned into text with the model that
// hears the owner (voice.go), on this computer.

import (
	"context"
	"encoding/binary"
	"io"
	"log"
	"strings"
	"time"
)

const (
	noteMost  = 10 * time.Minute // of one recording
	noteRate  = 16000
	notePiece = 30 * noteRate // samples the model gets at once
)

// voiceNote tells the agent what was said in a recording, or why it can't
// know.
func (s *server) voiceNote(ctx context.Context, file chatFile) string {
	head := "[" + senderName(file.Name) + " is a voice note"
	v := s.agents.voice
	if !v.ready() {
		said := head + ", and Azaris can't turn those into text here. Unless one of your own tools can, say so and ask them to type it."
		if v.state().Available {
			said += " Your owner can change that by downloading the voice models under Agent settings, Voice. Tell only your owner that."
		}
		return said + "]"
	}
	text, cut, err := s.writeDown(ctx, file)
	switch {
	case err != nil:
		log.Printf("voice: a note could not be turned into text (%T)", err)
		return head + ", but it could not be turned into text. Say so and ask them to send it again or type it.]"
	case text == "":
		return head + ", but no words could be made out in it. Say so and ask them to send it again or type it.]"
	case cut:
		head += " of more than 10 minutes. This is what was said in the first 10, turned into text"
	default:
		head += ". This is what was said in it, turned into text"
	}
	return head + ":]\n" + text
}

func (s *server) writeDown(ctx context.Context, file chatFile) (text string, cut bool, err error) {
	_, f, err := s.openFile(file.ID)
	if err != nil {
		return "", false, err
	}
	raw, err := io.ReadAll(io.LimitReader(f, chatFileMax))
	f.Close()
	if err != nil {
		return "", false, err
	}
	w, words := s.agents.voice.workers[voiceHear], s.voiceWords()
	all, sound, err := w.do(ctx, map[string]any{"decode": int(noteMost.Seconds())}, raw)
	if err != nil {
		return "", false, err
	}
	var heard []string
	for len(sound) > 1 {
		n := noteCut(sound)
		// A piece at a time, so that the owner's own words get their turn.
		reply, _, err := w.do(ctx, map[string]any{"rate": noteRate, "words": hotwords(words)}, sound[:n])
		if err != nil {
			return "", false, err
		}
		if reply.Text != "" {
			heard = append(heard, reply.Text)
		}
		sound = sound[n:]
	}
	return spellWords(strings.Join(heard, " "), words), all.Cut, nil
}

// noteCut is how many bytes of the samples to hear next: all, or up to the
// quietest moment near the end of a piece, so that no word is cut in two.
func noteCut(sound []byte) int {
	const window = noteRate / 10
	if len(sound) <= 2*notePiece {
		return len(sound)
	}
	best, least := notePiece, int64(-1)
	for at := notePiece * 2 / 3; at+window <= notePiece; at += window {
		loud := int64(0)
		for i := at; i < at+window; i++ {
			loud += max(int64(int16(binary.LittleEndian.Uint16(sound[2*i:]))), -int64(int16(binary.LittleEndian.Uint16(sound[2*i:]))))
		}
		if least < 0 || loud < least {
			best, least = at+window/2, loud
		}
	}
	return 2 * best
}
