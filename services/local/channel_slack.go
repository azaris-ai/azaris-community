package main

// Slack's Web API: checking a token, posting, files and the channels the bot
// is in. Messages arrive through integrations/channel_chat.py.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

const (
	slackAPI       = "https://slack.com/api/"
	slackLimit     = 3500 // characters of one message
	slackFileLimit = 200 << 20
)

// slackError is Slack answering ok:false with a code.
type slackError string

func (e slackError) Error() string { return "slack: " + string(e) }

func (m *channelManager) slack(ctx context.Context, token, method string, params url.Values, out any) error {
	h := jsonHeader("Bearer " + token)
	h.Set("Content-Type", "application/x-www-form-urlencoded")
	raw, err := m.request(ctx, http.MethodPost, slackAPI+method, h, []byte(params.Encode()))
	if err != nil {
		return err
	}
	var answer struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if json.Unmarshal(raw, &answer) != nil {
		return errUnreachable
	}
	if !answer.OK {
		return slackError(cmp.Or(answer.Error, "unknown_error"))
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(raw, out)
}

func slackRefusal(name, prefix, fix string, err error) error {
	var said slackError
	if errors.As(err, &said) {
		return badChannel("Slack didn't accept that " + name + " (" + string(said) + "). " + fix)
	}
	return nil // no answer from Slack never blocks a save
}

const (
	slackBotFix = "Copy the Bot User OAuth Token (xoxb-…) again from Install App in your Slack app's settings."
	slackAppFix = "Generate one under Basic Information → App-Level Tokens with the connections:write scope, and paste its xapp-… value."
)

type slackChannel struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Private bool   `json:"private,omitempty"`
}

// slackBot is what Slack says about a bot token.
type slackBot struct {
	Team               string         `json:"team"`
	BotUserID          string         `json:"botUserId"`
	BotName            string         `json:"botName,omitempty"`
	AppID              string         `json:"appId,omitempty"`
	OwnerID            string         `json:"ownerId,omitempty"`
	OwnerName          string         `json:"ownerName,omitempty"`
	Channels           []slackChannel `json:"channels,omitempty"`
	ChannelsPublicOnly bool           `json:"channelsPublicOnly,omitempty"`
	// ChannelsError: missing_scope or unavailable. The list then says nothing
	// about where the bot is.
	ChannelsError string `json:"channelsError,omitempty"`
}

func (m *channelManager) lookAtSlack(ctx context.Context, token, owner string) (*slackBot, error) {
	var auth struct {
		Team   string `json:"team"`
		UserID string `json:"user_id"`
		BotID  string `json:"bot_id"`
	}
	if !strings.HasPrefix(token, "xoxb-") {
		return nil, badChannel("A Slack bot token starts with xoxb-.")
	}
	if err := m.slack(ctx, token, "auth.test", nil, &auth); err != nil {
		if refused := slackRefusal("bot token", "xoxb-", slackBotFix, err); refused != nil {
			return nil, refused
		}
		return nil, badChannel("Couldn't reach Slack to check the token. Try again in a moment.")
	}
	bot := &slackBot{Team: auth.Team, BotUserID: auth.UserID}
	if auth.BotID != "" {
		var info struct {
			Bot struct {
				AppID string `json:"app_id"`
				Name  string `json:"name"`
			} `json:"bot"`
		}
		if m.slack(ctx, token, "bots.info", url.Values{"bot": {auth.BotID}}, &info) == nil {
			bot.AppID, bot.BotName = info.Bot.AppID, info.Bot.Name
		}
	}
	if owner != "" {
		var who struct {
			User slackUser `json:"user"`
		}
		if strings.Contains(owner, "@") {
			who.User, _ = m.slackByEmail(ctx, token, owner)
			bot.OwnerID, bot.OwnerName = who.User.ID, who.User.name()
		} else if m.slack(ctx, token, "users.info", url.Values{"user": {owner}}, &who) == nil {
			bot.OwnerID, bot.OwnerName = who.User.ID, who.User.name()
		}
	}
	bot.Channels, bot.ChannelsPublicOnly, bot.ChannelsError, _ = m.slackChannels(ctx, token)
	return bot, nil
}

type slackUser struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	RealName string `json:"real_name"`
	Deleted  bool   `json:"deleted"`
	Bot      bool   `json:"is_bot"`
	Profile  struct {
		DisplayName string `json:"display_name"`
		Title       string `json:"title"`
		Email       string `json:"email"`
	} `json:"profile"`
}

func (u slackUser) name() string { return cmp.Or(u.Profile.DisplayName, u.RealName, u.Name) }

// slackChannels lists the channels the bot is in, and the one to post
// routines in when nobody chose: #general, or else the first.
func (m *channelManager) slackChannels(ctx context.Context, token string) (list []slackChannel, publicOnly bool, problem string, home slackChannel) {
	types := "public_channel,private_channel"
	cursor := ""
	for range 10 {
		var page struct {
			Channels []struct {
				ID       string `json:"id"`
				Name     string `json:"name"`
				General  bool   `json:"is_general"`
				Archived bool   `json:"is_archived"`
				Private  bool   `json:"is_private"`
			} `json:"channels"`
			Meta struct {
				Next string `json:"next_cursor"`
			} `json:"response_metadata"`
		}
		q := url.Values{"types": {types}, "exclude_archived": {"true"}, "limit": {"200"}}
		if cursor != "" {
			q.Set("cursor", cursor)
		}
		err := m.slack(ctx, token, "users.conversations", q, &page)
		if err == slackError("missing_scope") && !publicOnly {
			types, publicOnly, cursor, list = "public_channel", true, "", nil
			continue
		}
		if err == slackError("missing_scope") {
			return nil, false, "missing_scope", home
		}
		if err != nil {
			return nil, false, "unavailable", home
		}
		for _, c := range page.Channels {
			if c.Archived || c.ID == "" {
				continue
			}
			item := slackChannel{c.ID, c.Name, c.Private}
			list = append(list, item)
			if c.General || home.ID == "" {
				home = item
			}
		}
		if cursor = page.Meta.Next; cursor == "" {
			break
		}
	}
	return list, publicOnly, "", home
}

func (m *channelManager) inspectSlack(ctx context.Context, rec *channelRecord) error {
	if refused := slackRefusal("app-level token", "xapp-", slackAppFix, m.slack(ctx, rec.AppToken, "apps.connections.open", nil, nil)); refused != nil {
		return refused
	}
	bot, err := m.lookAtSlack(ctx, rec.Token, rec.Owner)
	var bad badChannel
	if errors.As(err, &bad) && strings.HasPrefix(string(bad), "Slack didn't") {
		return err
	}
	if err != nil {
		return nil
	}
	rec.Facts["team"], rec.Facts["bot"], rec.Facts["app"], rec.Facts["ownerName"] = bot.Team, bot.BotName, bot.AppID, bot.OwnerName
	rec.Facts["botUser"] = bot.BotUserID
	return nil
}

func (s *channelSession) postSlack(ctx context.Context, to destination, r channelReply) error {
	token := s.record().Token
	_, err := s.manager.slackText(ctx, token, to, r.text)
	for _, file := range r.files {
		if err != nil {
			return err
		}
		err = s.slackUpload(ctx, token, to, file)
	}
	return slackPlain(err)
}

// slackPlain explains a refusal the owner can do something about.
func slackPlain(err error) error {
	switch err {
	case slackError("not_in_channel"), slackError("channel_not_found"):
		return plainError("The bot isn't in that Slack channel. Type /invite and its name there.")
	case slackError("missing_scope"):
		return plainError("The Slack app is missing a permission. Update it from the manifest in the setup guide and reinstall it.")
	}
	return err
}

func (m *channelManager) slackText(ctx context.Context, token string, to destination, text string) (first string, err error) {
	for _, part := range splitReply(text, slackLimit) {
		q := url.Values{"channel": {to.place}, "text": {slackMarkup.render(part)}, "unfurl_links": {"false"}, "unfurl_media": {"false"}}
		if to.thread != "" {
			q.Set("thread_ts", to.thread)
		}
		var sent struct {
			TS string `json:"ts"`
		}
		if err := m.slack(ctx, token, "chat.postMessage", q, &sent); err != nil {
			return first, err
		}
		first = cmp.Or(first, sent.TS)
	}
	return first, nil
}

func (s *channelSession) slackUpload(ctx context.Context, token string, to destination, file chatFile) error {
	raw, err := s.readFile(file, slackFileLimit)
	if err != nil {
		return err
	}
	var slot struct {
		URL string `json:"upload_url"`
		ID  string `json:"file_id"`
	}
	if err := s.manager.slack(ctx, token, "files.getUploadURLExternal", url.Values{"filename": {file.Name}, "length": {strconv.Itoa(len(raw))}}, &slot); err != nil {
		return err
	}
	if !hostIs(slot.URL, "slack.com") {
		return errUnreachable
	}
	if _, err := s.manager.request(ctx, http.MethodPost, slot.URL, http.Header{"Content-Type": {"application/octet-stream"}}, raw); err != nil {
		return err
	}
	list, _ := json.Marshal([]map[string]string{{"id": slot.ID, "title": file.Name}})
	q := url.Values{"files": {string(list)}, "channel_id": {to.place}}
	if to.thread != "" {
		q.Set("thread_ts", to.thread)
	}
	return s.manager.slack(ctx, token, "files.completeUploadExternal", q, nil)
}

func (s *channelSession) slackFile(ctx context.Context, f channelFileLink) (io.ReadCloser, error) {
	if !hostIs(f.URL, "slack.com") {
		return nil, errNoFile
	}
	body, err := s.manager.stream(ctx, f.URL, http.Header{"Authorization": {"Bearer " + s.record().Token}})
	if err != nil {
		return nil, err
	}
	// Without files:read Slack answers with its sign-in page.
	head := make([]byte, 15)
	n, _ := io.ReadFull(body, head)
	if strings.EqualFold(string(head[:n]), "<!DOCTYPE html>") && !strings.Contains(f.Type, "html") {
		body.Close()
		return nil, plainError("the Slack app may not read files. Add files:read from the manifest and reinstall it.")
	}
	return struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader(head[:n]), body), body}, nil
}

// hostIs reports whether an address is https on domain or a name under it.
func hostIs(address, domain string) bool {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "https" || u.User != nil || (u.Port() != "" && u.Port() != "443") {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == domain || strings.HasSuffix(host, "."+domain)
}

func (s *channelSession) tellSlack(ctx context.Context, rec channelRecord, r channelReply) (landing, error) {
	if rec.Home != "" {
		ts, err := s.manager.slackText(ctx, rec.Token, destination{place: rec.Home}, r.text)
		return landing{key: placeKey(rec.Home, ts), shared: true, title: placeTitle("#"+cmp.Or(rec.HomeName, rec.Home), r.text)}, slackPlain(err)
	}
	var dm struct {
		Channel struct {
			ID string `json:"id"`
		} `json:"channel"`
	}
	if err := s.manager.slack(ctx, rec.Token, "conversations.open", url.Values{"users": {rec.Owner}}, &dm); err != nil {
		return landing{}, slackPlain(err)
	}
	if dm.Channel.ID == "" {
		return landing{}, errUnreachable
	}
	return landing{key: rec.Owner}, s.postSlack(ctx, destination{place: dm.Channel.ID}, r)
}
