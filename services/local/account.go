package main

// The owner's Azaris account, which is optional: everything here works without
// one. Signing in happens on azaris.ai in the owner's own browser. This server
// then learns the account's id and email address, and keeps them in one file.
// It gets no token, so an account here can't open anything in Azaris Cloud, and
// nothing about the workspace is sent. The daily count (count.go) stays
// anonymous: it never names the account.
//
// The browser comes back with a code. The code is worth nothing without the
// verifier kept here in memory (PKCE, S256), and only the sign-in this server
// started is taken.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	accountFile   = "account.json"
	accountSite   = "https://azaris.ai"
	accountReturn = "/account/return"
	accountLife   = 10 * time.Minute // azaris.ai allows a sign-in this long too
)

type azarisAccount struct {
	ID    string `json:"id"`
	Email string `json:"email"`
}

type accountStore struct {
	site   string
	client *http.Client

	mu       sync.Mutex
	path     string // "" where there are no accounts
	saved    azarisAccount
	state    string // the sign-in under way, or ""
	verifier string
	until    time.Time
}

func init() {
	handle("/api/account", route{shared: true, serve: (*server).handleAccount})
}

func (a *accountStore) open(dir string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.path, a.site = filepath.Join(dir, accountFile), accountSite
	a.client = &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if raw, err := os.ReadFile(a.path); err == nil && json.Unmarshal(raw, &a.saved) != nil {
		a.saved = azarisAccount{} // sign in again
	}
}

// start begins a sign-in and says where to send the browser. host is how the
// owner's browser reaches this server, which may be a forwarded port.
func (a *accountStore) start(host string) (string, error) {
	_, port, err := net.SplitHostPort(host)
	if err != nil {
		return "", err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.verifier = randomToken(32)
	challenge := sha256.Sum256([]byte(a.verifier))
	a.state = "acct_" + port + "_" + base64.RawURLEncoding.EncodeToString(challenge[:])
	a.until = time.Now().Add(accountLife)
	return a.site + "/desktop/signin?" + url.Values{"s": {a.state}}.Encode(), nil
}

// finish trades what the browser brought back for the account.
func (a *accountStore) finish(ctx context.Context, q url.Values) error {
	a.mu.Lock()
	state, verifier := a.state, a.verifier
	if a.path == "" || state == "" || q.Get("s") != state || time.Now().After(a.until) {
		a.mu.Unlock()
		return plainError("This sign-in isn’t open anymore. Start again.")
	}
	a.state, a.verifier = "", "" // one try
	site, client := a.site, a.client
	a.mu.Unlock()

	body, err := json.Marshal(map[string]string{"code": q.Get("code"), "code_verifier": verifier})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, site+"/api/community-app/exchange", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Azaris-Community")
	res, err := client.Do(req)
	if err != nil {
		return plainError("Azaris couldn’t be reached. Check your internet connection and try again.")
	}
	defer res.Body.Close()
	var got azarisAccount
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 4<<10)).Decode(&got) != nil || got.ID == "" || got.Email == "" {
		return plainError("Azaris didn’t accept this sign-in. Start again.")
	}
	return a.save(got)
}

func (a *accountStore) save(next azarisAccount) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if next == (azarisAccount{}) {
		a.state, a.verifier = "", ""
		if err := os.Remove(a.path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	} else {
		raw, err := json.Marshal(next)
		if err != nil {
			return err
		}
		if err := writePrivateFile(a.path, raw); err != nil {
			return plainError("The account could not be saved. Check the data volume.")
		}
	}
	a.saved = next
	return nil
}

type signInView struct {
	Available bool   `json:"available"` // this kind of workspace can have one
	Email     string `json:"email,omitempty"`
	URL       string `json:"url,omitempty"` // where a sign-in just started goes on
}

func (s *server) handleAccount(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	a := &s.agents.account
	a.mu.Lock()
	view := signInView{Available: a.path != "", Email: a.saved.Email}
	a.mu.Unlock()
	if r.Method == http.MethodPost {
		var change struct {
			Action string `json:"action"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 256)).Decode(&change) != nil || change.Action != "signin" && change.Action != "signout" {
			writeError(w, 400, "Expected signin or signout.")
			return
		}
		if !view.Available {
			writeError(w, 403, "Accounts require a Live workspace.")
			return
		}
		if change.Action == "signin" {
			address, err := a.start(r.Host)
			if err != nil {
				writeError(w, 400, "Open Azaris at its usual address and try again.")
				return
			}
			view.URL = address
		} else {
			if a.save(azarisAccount{}) != nil {
				writeError(w, 500, "Could not sign out. Check the data volume.")
				return
			}
			view.Email = ""
		}
	}
	writeJSON(w, 200, view)
}

// serveAccountReturn is the page azaris.ai sends the owner's browser back to.
// The state it carries is a secret made for this one sign-in, so the page
// works without a session, as serveReturn does.
func (s *server) serveAccountReturn(w http.ResponseWriter, r *http.Request) {
	page := returnPage(w)
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if r.URL.RawQuery == "" {
		page("You’re signed in", "Go back to Azaris. You can close this tab.")
		return
	}
	if err := s.agents.account.finish(r.Context(), r.URL.Query()); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		page("Not signed in", plainText(err)+" Azaris works without an account too.")
		return
	}
	// Drop the code from the address at once.
	http.Redirect(w, r, accountReturn, http.StatusSeeOther)
}
