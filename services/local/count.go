package main

// How many workspaces are in use. Once a day a workspace that is on sends
// azaris.ai one message that says so. This file is all there is to it:
//
//   - What it holds is in countMessage. It has no id, so two messages can't be
//     told to come from the same workspace.
//   - It waits until the page has said so on screen, and stops for good when
//     the owner turns it off there or in Settings → Account, or when
//     DO_NOT_TRACK is set.
//   - Replay, the private local version and external gateways send nothing.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	countFile = "count.json"
	countURL  = "https://azaris.ai/api/workspace-count"
	countWait = time.Hour // between two looks at whether today's is due
)

// countMessage is everything that is sent.
type countMessage struct {
	Version string `json:"version"` // of Azaris: "0.8.0"
	System  string `json:"system"`  // "mac", "windows", "linux" or "other"
	App     bool   `json:"app"`     // run by the desktop app, not from the source
	// Is this the first message of this workspace in this week or month, or at all?
	Week  bool `json:"week"`
	Month bool `json:"month"`
	New   bool `json:"new"`
}

type countState struct {
	Off   bool   `json:"off,omitempty"`
	Shown bool   `json:"shown,omitempty"` // the owner has seen that it exists
	Last  string `json:"last,omitempty"`  // the day of the last one, in UTC: "2026-12-28"
}

type counter struct {
	url    string
	client *http.Client
	now    func() time.Time
	system string
	app    bool
	never  bool // DO_NOT_TRACK

	mu    sync.Mutex
	path  string // "" where nothing is counted
	saved countState
}

func init() {
	handle("/api/count", route{shared: true, serve: (*server).handleCount})
}

func (c *counter) open(ctx context.Context, dir string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	path := filepath.Join(dir, countFile)
	raw, err := os.ReadFile(path)
	if err == nil {
		err = json.Unmarshal(raw, &c.saved)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return // it may say off
	}
	c.path, c.url, c.now = path, countURL, time.Now
	c.client = &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	c.system, c.app = countSystem(os.Getenv("AZARIS_HOST_SYSTEM"))
	dnt := strings.ToLower(strings.TrimSpace(os.Getenv("DO_NOT_TRACK")))
	c.never = dnt != "" && dnt != "0" && dnt != "false"
	go c.run(ctx)
}

// countSystem reads what the desktop app ("app-darwin") or make ("Darwin")
// says this computer is. A container can't tell.
func countSystem(host string) (system string, app bool) {
	host, app = strings.CutPrefix(strings.ToLower(strings.TrimSpace(host)), "app-")
	switch {
	case host == "darwin":
		return "mac", app
	case host == "linux":
		return "linux", app
	case strings.HasPrefix(host, "win"), strings.HasPrefix(host, "mingw"), strings.HasPrefix(host, "msys"):
		return "windows", app
	}
	return "other", app
}

func (c *counter) run(ctx context.Context) {
	tick := time.NewTicker(countWait)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			_ = c.send(ctx) // no internet, say: the next look tries again
		}
	}
}

// countedVersion is what the message says: a nightly build counts as the
// release it leads up to.
func countedVersion(version string) string {
	release, _, _ := strings.Cut(version, "-")
	return release
}

// due is the message to send now, or false.
func (c *counter) due() (countMessage, string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.path == "" || c.never || c.saved.Off || !c.saved.Shown {
		return countMessage{}, "", false
	}
	now := c.now().UTC()
	today := now.Format(time.DateOnly)
	if today <= c.saved.Last { // a clock set back doesn't count twice
		return countMessage{}, "", false
	}
	m := countMessage{Version: countedVersion(version), System: c.system, App: c.app, Week: true, Month: true, New: c.saved.Last == ""}
	if last, err := time.Parse(time.DateOnly, c.saved.Last); err == nil {
		y, w := now.ISOWeek()
		ly, lw := last.ISOWeek()
		m.Week = y != ly || w != lw
		m.Month = now.Year() != last.Year() || now.Month() != last.Month()
	}
	return m, today, true
}

func (c *counter) send(ctx context.Context) error {
	m, today, ok := c.due()
	if !ok {
		return nil
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Azaris-Community")
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<10))
	if res.StatusCode != http.StatusNoContent {
		return errors.New("not counted: " + res.Status)
	}
	return c.change(func(s *countState) { s.Last = today })
}

func (c *counter) change(edit func(*countState)) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	next := c.saved
	edit(&next)
	if next == c.saved || c.path == "" {
		return nil
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return err
	}
	if err := writePrivateFile(c.path, raw); err != nil {
		return err
	}
	c.saved = next
	return nil
}

type countView struct {
	Available bool `json:"available"` // this kind of workspace is counted
	On        bool `json:"on"`
	Shown     bool `json:"shown"`
	Never     bool `json:"never"` // DO_NOT_TRACK is set
}

func (s *server) handleCount(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	c := &s.agents.count
	if r.Method == http.MethodPost {
		var change struct {
			On    *bool `json:"on"`
			Shown bool  `json:"shown"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 256)).Decode(&change) != nil {
			writeError(w, 400, "Expected on or shown.")
			return
		}
		if err := c.change(func(s *countState) {
			s.Shown = s.Shown || change.Shown
			if change.On != nil {
				s.Off = !*change.On
			}
		}); err != nil {
			writeError(w, 500, "Could not save this. Check the data volume.")
			return
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	writeJSON(w, 200, countView{Available: c.path != "", On: c.path != "" && !c.saved.Off && !c.never, Shown: c.saved.Shown, Never: c.never})
}
