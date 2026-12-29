package main

// Voices of the owner's own at ElevenLabs: Settings → Voices. What an agent
// says with one is sent there as text. What the owner says never is.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	elevenModel  = "eleven_flash_v2_5"
	elevenRate   = 24000
	ownVoicesMax = 50
	ownVoiceTry  = "Hi. This is how I sound when we talk."
)

var elevenID = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

type ownVoice struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	VoiceID string  `json:"voiceId"` // at ElevenLabs
	Speed   float64 `json:"speed"`
}

// savedVoice is one with its key, which never leaves the server.
type savedVoice struct {
	ownVoice
	Key string `json:"key"`
}

func (v *voiceBox) ownLocked(id string) *savedVoice {
	i := slices.IndexFunc(v.saved.Own, func(o savedVoice) bool { return o.ID == id })
	if i < 0 {
		return nil
	}
	own := v.saved.Own[i]
	return &own
}

func (v *voiceBox) own(id string) *savedVoice {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.ownLocked(id)
}

// saveOwn adds or changes a voice once ElevenLabs has said something with it.
func (v *voiceBox) saveOwn(ctx context.Context, next savedVoice) error {
	next.Name, next.VoiceID, next.Key = strings.Join(strings.Fields(next.Name), " "), strings.TrimSpace(next.VoiceID), strings.TrimSpace(next.Key)
	next.Speed = cmp.Or(next.Speed, 1)
	if next.ID != "" {
		old := v.own(next.ID)
		if old == nil {
			return errNotThere
		}
		next.Key = cmp.Or(next.Key, old.Key)
	}
	switch {
	case next.Name == "" || utf8.RuneCountInString(next.Name) > 64:
		return plainError("Give the voice a name of 1–64 characters.")
	case !elevenID.MatchString(next.VoiceID):
		return plainError("Enter a valid ElevenLabs Voice ID.")
	case len(next.Key) < 16 || validAPIKey(next.Key) != nil:
		return plainError("Enter a valid ElevenLabs API key.")
	case next.Speed < .7 || next.Speed > 1.2:
		return plainError("Speaking speed must be between 0.7 and 1.2.")
	}
	if _, err := v.eleven(ctx, next, ownVoiceTry, ""); err != nil {
		return err
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	before := v.saved.Own
	if next.ID == "" {
		if len(before) >= ownVoicesMax {
			return plainError("Remove a voice first. There is room for 50.")
		}
		next.ID = "own-" + randomID()[:16]
		v.saved.Own = append(slices.Clone(before), next)
	} else {
		i := slices.IndexFunc(before, func(o savedVoice) bool { return o.ID == next.ID })
		if i < 0 {
			return errNotThere
		}
		v.saved.Own = slices.Clone(before)
		v.saved.Own[i] = next
	}
	err := v.saveLocked()
	if err != nil {
		v.saved.Own = before
	}
	return err
}

// removeOwn forgets a voice. Agents that used it go back to the usual one.
func (v *voiceBox) removeOwn(id string) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.saved.Own = slices.DeleteFunc(slices.Clone(v.saved.Own), func(o savedVoice) bool { return o.ID == id })
	for agent, p := range v.saved.Agents {
		if p.Voice == id {
			p.Voice = ""
			v.saved.Agents[agent] = p
		}
	}
	return v.saveLocked()
}

// eleven has ElevenLabs say a text, and returns its samples.
func (v *voiceBox) eleven(ctx context.Context, with savedVoice, text, language string) ([]byte, error) {
	select { // small plans take two at a time
	case v.elevenTurn <- struct{}{}:
		defer func() { <-v.elevenTurn }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	ask := map[string]any{"text": text, "model_id": elevenModel, "voice_settings": map[string]any{"speed": with.Speed}}
	if language != "" {
		ask["language_code"] = language
	}
	raw, err := json.Marshal(ask)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, v.elevenURL+"/v1/text-to-speech/"+url.PathEscape(with.VoiceID)+"?output_format=pcm_24000", bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("xi-api-key", with.Key)
	resp, err := v.elevenClient.Do(req)
	if err != nil {
		return nil, plainError("Couldn’t reach ElevenLabs. Check your internet connection and try again.")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, elevenError(resp)
	}
	sound, err := io.ReadAll(io.LimitReader(resp.Body, voiceAnswer))
	if err == nil && len(sound) < 2 {
		err = errors.New("no sound")
	}
	if err != nil {
		return nil, plainError("ElevenLabs didn’t send any sound. Try again.")
	}
	return sound[:len(sound)&^1], nil
}

func elevenError(resp *http.Response) error {
	var body struct {
		Detail struct {
			Status string `json:"status"`
		} `json:"detail"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&body)
	log.Printf("voice: ElevenLabs answered %d", resp.StatusCode)
	switch status := body.Detail.Status; {
	case status == "quota_exceeded" || resp.StatusCode == http.StatusPaymentRequired:
		return plainError("Your ElevenLabs account has no characters left for this, or its plan doesn’t include this voice.")
	case status == "voice_not_found" || resp.StatusCode == http.StatusNotFound:
		return plainError("ElevenLabs doesn’t know this Voice ID. Check that the voice is in the account the API key belongs to.")
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return plainError("ElevenLabs didn’t accept this API key. Check that it is allowed to use Text to Speech.")
	case resp.StatusCode == http.StatusTooManyRequests:
		return plainError("ElevenLabs is busy or your plan’s limit is reached. Wait a moment and try again.")
	}
	return plainError("ElevenLabs couldn’t say this. Try again.")
}
