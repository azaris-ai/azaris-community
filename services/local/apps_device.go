package main

// Microsoft 365: the owner enters a code on Microsoft's own page. Azaris uses
// the public client of the open Microsoft 365 connector, so nobody has to
// register an app first, unless their organisation asks for its own.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const m365Client = "084a3e9f-a9f4-43f7-89f9-d229cf97853e"

var (
	m365Personal = []string{"User.Read", "Mail.Read", "Mail.ReadWrite", "Mail.Send", "Calendars.Read", "Calendars.ReadWrite", "Files.Read", "Files.ReadWrite", "Contacts.Read", "Contacts.ReadWrite", "Tasks.Read", "Tasks.ReadWrite"}
	m365Teams    = append([]string{"Chat.Read", "Chat.ReadWrite", "ChatMessage.Send", "Team.ReadBasic.All", "Channel.ReadBasic.All", "Sites.Read.All"}, m365Personal...)
)

type deviceSignIn struct {
	account, label    string
	values            map[string]string
	grant             appGrant
	code              string
	expires, nextPoll time.Time
	every             time.Duration
}

type deviceStart struct {
	State string `json:"state"`
	Code  string `json:"code"`
	URL   string `json:"url"`
	Every int    `json:"every"` // seconds between two looks
}

func m365Scopes(v map[string]string) []string {
	list, prefix := m365Personal, ""
	switch v["account_type"] {
	case "work_teams":
		list = m365Teams
	case "gcc_high":
		prefix = "https://graph.microsoft.us/"
	}
	out := []string{"offline_access"}
	for _, scope := range list {
		if v["read_only"] == "yes" && (strings.Contains(scope, "ReadWrite") || strings.HasSuffix(scope, ".Send")) {
			continue
		}
		out = append(out, prefix+scope)
	}
	return out
}

func (h *appsHub) startDevice(ctx context.Context, spec *appSpec, account, label string, values map[string]string) (deviceStart, error) {
	host, tenant := "https://login.microsoftonline.com", "organizations"
	switch values["account_type"] {
	case "personal":
		tenant = "consumers"
	case "gcc_high":
		host = "https://login.microsoftonline.us"
	}
	client := m365Client
	if values["client_id"] != "" {
		client, tenant = values["client_id"], values["tenant_id"]
	}
	base := h.rewrite(host + "/" + url.PathEscape(tenant) + "/oauth2/v2.0/")
	d := &deviceSignIn{account: account, label: label, values: values,
		grant: appGrant{TokenURL: base + "token", ClientID: client, Scope: strings.Join(m365Scopes(values), " ")}}
	form := url.Values{"client_id": {client}, "scope": {d.grant.Scope}}
	status, _, raw, err := h.do(ctx, http.MethodPost, base+"devicecode", map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, []byte(form.Encode()))
	if err != nil {
		return deviceStart{}, err
	}
	var got struct {
		Device   string `json:"device_code"`
		User     string `json:"user_code"`
		URL      string `json:"verification_uri"`
		Expires  int    `json:"expires_in"`
		Interval int    `json:"interval"`
	}
	if json.Unmarshal(raw, &got) != nil || status != 200 || got.Device == "" || got.User == "" || !strings.HasPrefix(got.URL, "https://") {
		return deviceStart{}, plainError("Microsoft didn't start the sign-in. Check the account type and the IDs, then try again.")
	}
	d.code, d.every = got.Device, time.Duration(max(got.Interval, 5))*time.Second
	d.expires = h.now().Add(time.Duration(min(max(got.Expires, 60), 1800)) * time.Second)
	state := randomToken(24)
	h.mu.Lock()
	defer h.mu.Unlock()
	for k, old := range h.devices {
		if h.now().After(old.expires) {
			delete(h.devices, k)
		}
	}
	h.devices[state] = d
	return deviceStart{state, got.User, got.URL, int(d.every / time.Second)}, nil
}

// pollDevice looks whether the owner has finished. It returns nil while they
// haven't.
func (h *appsHub) pollDevice(ctx context.Context, state string) (*appAccount, error) {
	h.mu.Lock()
	d := h.devices[state]
	now := h.now()
	if d == nil || now.After(d.expires) {
		delete(h.devices, state)
		h.mu.Unlock()
		return nil, plainError("This code has expired. Start again.")
	}
	if now.Before(d.nextPoll) {
		h.mu.Unlock()
		return nil, nil
	}
	d.nextPoll = now.Add(d.every - time.Second)
	h.mu.Unlock()
	form := url.Values{"grant_type": {"urn:ietf:params:oauth:grant-type:device_code"}, "client_id": {d.grant.ClientID}, "device_code": {d.code}}
	status, _, raw, err := h.do(ctx, http.MethodPost, d.grant.TokenURL, map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, []byte(form.Encode()))
	if err != nil {
		return nil, nil // a dropped connection; the next look tries again
	}
	var got struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
		Expires int64  `json:"expires_in"`
		Error   string `json:"error"`
	}
	json.Unmarshal(raw, &got)
	switch got.Error {
	case "authorization_pending":
		return nil, nil
	case "slow_down":
		h.mu.Lock()
		d.every += 5 * time.Second
		h.mu.Unlock()
		return nil, nil
	}
	h.mu.Lock()
	_, open := h.devices[state]
	delete(h.devices, state)
	h.mu.Unlock()
	switch {
	case !open:
		return nil, plainError("This sign-in isn't open anymore. Start again.")
	case got.Error == "authorization_declined" || got.Error == "access_denied":
		return nil, plainError("Microsoft didn't give access. Start again if you want to connect it.")
	case got.Error == "expired_token":
		return nil, plainError("This code has expired. Start again.")
	case status != 200 || got.Access == "":
		return nil, plainError("Microsoft didn't accept this sign-in. Your organisation may need to allow it first.")
	}
	grant := d.grant
	grant.Access, grant.Refresh, grant.Expires = got.Access, got.Refresh, h.now().Unix()+max(got.Expires, 300)
	return h.connect(ctx, &appAccount{ID: d.account, App: "m365", Label: d.label, Values: d.values, Grant: &grant})
}
