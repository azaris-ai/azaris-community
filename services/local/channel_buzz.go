package main

// Buzz has no web API to call: its own program signs every message. So what
// goes out passes through integrations/channel_buzz.py, on its input, and
// each request is answered on its output.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	buzzLimit     = 16000 // characters of one message
	buzzFileLimit = 20 << 20
	buzzPatience  = 3 * time.Minute
)

type buzzRequest struct {
	ID      string     `json:"id"`
	Op      string     `json:"op"`              // send, fetch or places
	Place   string     `json:"place,omitempty"` // a channel, or dm:<person>
	ReplyTo string     `json:"replyTo,omitempty"`
	Text    string     `json:"text,omitempty"`
	URL     string     `json:"url,omitempty"`
	File    *buzzBytes `json:"file,omitempty"`
	Places  *[]string  `json:"places,omitempty"` // the only channels to listen in; none means all
}

type buzzBytes struct {
	Name string `json:"name"`
	Data string `json:"data"` // base64
}

type buzzAnswer struct {
	ID    string `json:"id"`
	Code  string `json:"code"` // "" worked; refused, connection or missing
	Event string `json:"event"`
	Data  string `json:"data"`
}

type buzzWire struct {
	mu    sync.Mutex
	in    io.Writer     // nil while the program isn't there
	up    chan struct{} // closed when it is
	next  int
	waits map[string]chan buzzAnswer
	write sync.Mutex
}

func newBuzzWire() *buzzWire {
	return &buzzWire{up: make(chan struct{}), waits: map[string]chan buzzAnswer{}}
}

func (w *buzzWire) open(in io.Writer) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.in = in
	close(w.up)
}

func (w *buzzWire) isOpen() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.in != nil
}

// close lets everybody who waits for an answer go: none will come.
func (w *buzzWire) close() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.in, w.up = nil, make(chan struct{})
	for id, wait := range w.waits {
		wait <- buzzAnswer{Code: "connection"}
		delete(w.waits, id)
	}
}

func (w *buzzWire) arrived(raw []byte) {
	var a buzzAnswer
	if json.Unmarshal(raw, &a) != nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if wait := w.waits[a.ID]; wait != nil {
		wait <- a
		delete(w.waits, a.ID)
	}
}

const errBuzzRefused = plainError("Buzz refused it: the agent may not write there. Add it to that channel in Buzz.")

func (w *buzzWire) ask(ctx context.Context, r buzzRequest) (buzzAnswer, error) {
	ctx, cancel := context.WithTimeout(ctx, buzzPatience)
	defer cancel()
	w.mu.Lock()
	for w.in == nil { // it may be on its way back
		up := w.up
		w.mu.Unlock()
		select {
		case <-up:
		case <-ctx.Done():
			return buzzAnswer{}, errUnreachable
		}
		w.mu.Lock()
	}
	in := w.in
	w.next++
	r.ID = "r" + strconv.Itoa(w.next)
	wait := make(chan buzzAnswer, 1)
	w.waits[r.ID] = wait
	w.mu.Unlock()
	defer func() {
		w.mu.Lock()
		delete(w.waits, r.ID)
		w.mu.Unlock()
	}()
	line, _ := json.Marshal(r)
	w.write.Lock()
	_, err := in.Write(append(line, '\n'))
	w.write.Unlock()
	if err != nil {
		return buzzAnswer{}, errUnreachable
	}
	select {
	case a := <-wait:
		switch a.Code {
		case "":
			return a, nil
		case "refused":
			return a, errBuzzRefused
		}
		return a, errUnreachable
	case <-ctx.Done():
		return buzzAnswer{}, ctx.Err()
	}
}

// lookIn has the running program listen in other channels. It reports false
// when the program has to start again to do that.
func (s *channelSession) lookIn(ctx context.Context, places []string) (bool, error) {
	if !s.wire.isOpen() {
		return false, nil
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	places = append([]string{}, places...)
	_, err := s.wire.ask(ctx, buzzRequest{Op: "places", Places: &places})
	if err == errBuzzRefused {
		return false, badChannel("Buzz doesn't let the agent read one of these channels. Check the ID, add the agent to that channel in Buzz, then save again.")
	}
	return err == nil, nil
}

// postBuzz sends a reply and returns the first message's ID.
func (s *channelSession) postBuzz(ctx context.Context, to destination, r channelReply) (first string, err error) {
	for _, part := range splitReply(r.text, buzzLimit) {
		sent, err := s.wire.ask(ctx, buzzRequest{Op: "send", Place: to.place, ReplyTo: to.thread, Text: part})
		if err != nil {
			return first, err
		}
		first = cmp.Or(first, sent.Event)
	}
	for _, file := range r.files {
		req := buzzRequest{Op: "send", Place: to.place, ReplyTo: to.thread}
		if file.Size > buzzFileLimit {
			req.Text = leftOver(file)
		} else {
			raw, err := s.readFile(file, buzzFileLimit)
			if err != nil {
				return first, err
			}
			req.File = &buzzBytes{Name: fileName(file.Name), Data: base64.StdEncoding.EncodeToString(raw)}
		}
		sent, err := s.wire.ask(ctx, req)
		if err != nil {
			return first, err
		}
		first = cmp.Or(first, sent.Event)
	}
	return first, nil
}

func (s *channelSession) buzzFile(ctx context.Context, f channelFileLink) (io.ReadCloser, error) {
	if f.Size > buzzFileLimit {
		return nil, plainError("files from Buzz can be up to 20 MB.")
	}
	got, err := s.wire.ask(ctx, buzzRequest{Op: "fetch", URL: f.URL})
	if err != nil {
		return nil, err
	}
	raw, err := base64.StdEncoding.DecodeString(got.Data)
	if err != nil {
		return nil, errUnreachable
	}
	return io.NopCloser(bytes.NewReader(raw)), nil
}

// buzzPerson is a person's key as hex, however it was written. "" when it is
// not a key.
func buzzPerson(id string) string {
	id = strings.ToLower(strings.TrimSpace(id))
	data, npub := strings.CutPrefix(id, "npub1")
	if !npub {
		if raw, err := hex.DecodeString(id); err != nil || len(raw) != 32 {
			return ""
		}
		return id
	}
	// Bech32: five bits a letter, six letters of checksum at the end.
	const letters = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
	check := 1
	step := func(v int) {
		top := check >> 25
		check = (check&0x1ffffff)<<5 ^ v
		for i, g := range []int{0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3} {
			if top>>i&1 == 1 {
				check ^= g
			}
		}
	}
	for _, r := range "npub" {
		step(int(r) >> 5)
	}
	step(0)
	for _, r := range "npub" {
		step(int(r) & 31)
	}
	var out []byte
	acc, bits := 0, 0
	for i, r := range data {
		v := strings.IndexRune(letters, r)
		if v < 0 {
			return ""
		}
		step(v)
		if i >= len(data)-6 {
			continue
		}
		acc, bits = (acc<<5|v)&0xfff, bits+5
		if bits >= 8 {
			bits -= 8
			out = append(out, byte(acc>>bits))
		}
	}
	if check != 1 || len(out) != 32 {
		return ""
	}
	return hex.EncodeToString(out)
}
