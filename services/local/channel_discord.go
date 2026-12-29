package main

// Discord's API: reading a bot from its token, the servers it is in, posting
// and files. Messages arrive through integrations/channel_chat.py.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

const (
	discordAPI       = "https://discord.com/api/v10"
	discordLimit     = 1900 // Discord takes 2000
	discordFileLimit = 10 << 20
	discordFilesAt1  = 10

	// Application flags. A bot in fewer than 100 servers sets the "limited"
	// ones itself.
	discordPresenceLimited = 1 << 13
	discordMembersLimited  = 1 << 15
	discordContent         = 1 << 18
	discordContentLimited  = 1 << 19

	// View Channel, Send Messages, Send Messages in Threads, Create Public
	// Threads, Read Message History, Embed Links, Attach Files, Add Reactions.
	discordInvite = "309237763136"
)

const (
	discordRejected = badChannel("Discord didn't accept that bot token. Copy it again from the Bot page of your app (Reset Token) and paste it here.")
	discordSilent   = badChannel("We couldn't reach Discord to read your bot just now. Try again in a minute, or add your Discord user ID under Advanced and connect.")
)

func (m *channelManager) discord(ctx context.Context, method, token, path string, body, out any) error {
	h := jsonHeader("Bot " + token)
	h.Set("User-Agent", "DiscordBot (https://azaris.ai, 1.0)")
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	answer, err := m.request(ctx, method, discordAPI+path, h, raw)
	if err != nil || out == nil {
		return err
	}
	return json.Unmarshal(answer, out)
}

func refusedWith(err error, codes ...int) bool {
	var said *httpProblem
	return errors.As(err, &said) && slices.Contains(codes, said.status)
}

type discordUser struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Flags    int64  `json:"flags"`
	Public   int64  `json:"public_flags"`
}

type discordApp struct {
	ID        string       `json:"id"`
	Flags     int64        `json:"flags"`
	CodeGrant bool         `json:"bot_require_code_grant"`
	Owner     *discordUser `json:"owner"`
	Team      *struct {
		Owner string `json:"owner_user_id"`
	} `json:"team"`
}

// person is who owns the app. A team shows up as a made-up user.
func (a discordApp) person() string {
	const team = 1 << 10
	if a.Owner != nil && (a.Owner.Flags|a.Owner.Public)&team == 0 {
		return a.Owner.ID
	}
	if a.Team != nil {
		return a.Team.Owner
	}
	return ""
}

func onOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}

// inspectDiscord reads the bot and its app, switches on what it needs to read
// messages, and finds the owner when nobody named one.
func (m *channelManager) inspectDiscord(ctx context.Context, rec *channelRecord) error {
	unread := func(err error) error {
		switch {
		case refusedWith(err, 401, 403):
			return discordRejected
		case rec.Owner == "":
			return discordSilent
		}
		return nil
	}
	var bot discordUser
	if err := m.discord(ctx, "GET", rec.Token, "/users/@me", nil, &bot); err != nil {
		return unread(err)
	}
	var app discordApp
	if err := m.discord(ctx, "GET", rec.Token, "/applications/@me", nil, &app); err != nil {
		return unread(err)
	}
	want := int64(0)
	if app.Flags&(discordContent|discordContentLimited) == 0 {
		want |= discordContentLimited
	}
	if want != 0 {
		flags := app.Flags&(discordPresenceLimited|discordMembersLimited|discordContentLimited) | want
		if m.discord(ctx, "PATCH", rec.Token, "/applications/@me", map[string]int64{"flags": flags}, nil) == nil {
			var again discordApp
			if m.discord(ctx, "GET", rec.Token, "/applications/@me", nil, &again) == nil {
				app.Flags = again.Flags
			}
		}
	}
	rec.Owner = cmp.Or(rec.Owner, app.person())
	f := rec.Facts
	f["app"], f["bot"], f["botUser"] = app.ID, bot.Username, bot.ID
	f["invite"] = "https://discord.com/oauth2/authorize?client_id=" + url.QueryEscape(app.ID) + "&permissions=" + discordInvite + "&scope=bot%20applications.commands"
	f["botPage"] = "https://discord.com/developers/applications/" + url.PathEscape(app.ID) + "/bot"
	f["content"] = onOff(app.Flags&(discordContent|discordContentLimited) != 0)
	f["codeGrant"] = onOff(app.CodeGrant)
	delete(f, "ownerName")
	if app.Owner != nil && app.Owner.ID == rec.Owner {
		f["ownerName"] = app.Owner.Username
	} else if rec.Owner != "" {
		var who discordUser
		if m.discord(ctx, "GET", rec.Token, "/users/"+url.PathEscape(rec.Owner), nil, &who) == nil {
			f["ownerName"] = who.Username
		}
	}
	return nil
}

type discordPlace struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Server string `json:"server"`
}

type discordPlaces struct {
	Channels []discordPlace `json:"channels"`
	Pick     string         `json:"pick,omitempty"` // where routines go when nobody chose
}

type discordRole struct {
	ID          string `json:"id"`
	Permissions string `json:"permissions"`
}

type discordOverwrite struct {
	ID    string `json:"id"`
	Type  int    `json:"type"` // 0 role, 1 member
	Allow string `json:"allow"`
	Deny  string `json:"deny"`
}

type discordChannel struct {
	ID         string             `json:"id"`
	Name       string             `json:"name"`
	Type       int                `json:"type"`
	Position   int                `json:"position"`
	Parent     string             `json:"parent_id"`
	Overwrites []discordOverwrite `json:"permission_overwrites"`
}

type discordServer struct {
	ID     string        `json:"id"`
	Name   string        `json:"name"`
	System string        `json:"system_channel_id"`
	Roles  []discordRole `json:"roles"`
}

// discordPlaces lists the channels the bot can post in.
func (m *channelManager) discordPlaces(ctx context.Context, token string) (*discordPlaces, error) {
	unread := badChannel("Discord didn't answer. Open this card again in a moment.")
	var bot discordUser
	if m.discord(ctx, "GET", token, "/users/@me", nil, &bot) != nil {
		return nil, unread
	}
	var servers []discordServer
	if m.discord(ctx, "GET", token, "/users/@me/guilds", nil, &servers) != nil {
		return nil, unread
	}
	found := &discordPlaces{Channels: []discordPlace{}}
	for _, server := range servers[:min(len(servers), 10)] {
		var full discordServer
		var all []discordChannel
		var me struct {
			Roles []string `json:"roles"`
		}
		path := "/guilds/" + url.PathEscape(server.ID)
		if m.discord(ctx, "GET", token, path, nil, &full) != nil || m.discord(ctx, "GET", token, path+"/channels", nil, &all) != nil ||
			m.discord(ctx, "GET", token, path+"/members/"+url.PathEscape(bot.ID), nil, &me) != nil {
			continue // the other servers still count
		}
		list, pick := full.places(bot.ID, me.Roles, all)
		found.Channels = append(found.Channels, list...)
		found.Pick = cmp.Or(found.Pick, pick)
	}
	return found, nil
}

// places is one server's channels the bot can write in, in sidebar order, and
// the one to pick: the server's system channel, general, or the first.
func (g discordServer) places(bot string, roles []string, all []discordChannel) (list []discordPlace, pick string) {
	category := map[string]int{}
	for _, ch := range all {
		if ch.Type == 4 {
			category[ch.ID] = ch.Position + 1
		}
	}
	open := slices.DeleteFunc(slices.Clone(all), func(ch discordChannel) bool {
		return (ch.Type != 0 && ch.Type != 5) || !g.canPost(bot, roles, ch)
	})
	slices.SortStableFunc(open, func(a, b discordChannel) int {
		return cmp.Or(cmp.Compare(category[a.Parent], category[b.Parent]), cmp.Compare(a.Position, b.Position), strings.Compare(a.ID, b.ID))
	})
	general := ""
	for _, ch := range open {
		list = append(list, discordPlace{ch.ID, ch.Name, g.Name})
		if ch.ID == g.System {
			pick = ch.ID
		}
		if general == "" && strings.EqualFold(ch.Name, "general") {
			general = ch.ID
		}
	}
	if pick == "" && len(list) > 0 {
		pick = cmp.Or(general, list[0].ID)
	}
	return list, pick
}

// canPost follows Discord's order: the server's roles, then the channel's own
// rules for everyone, for the bot's roles and for the bot.
func (g discordServer) canPost(bot string, roles []string, ch discordChannel) bool {
	bits := func(s string) int64 { n, _ := strconv.ParseInt(s, 10, 64); return n }
	perms := int64(0)
	for _, r := range g.Roles {
		if r.ID == g.ID || slices.Contains(roles, r.ID) {
			perms |= bits(r.Permissions)
		}
	}
	if perms&(1<<3) != 0 { // administrator
		return true
	}
	var allow, deny int64
	var everyone, member discordOverwrite
	for _, ow := range ch.Overwrites {
		switch {
		case ow.Type == 0 && ow.ID == g.ID:
			everyone = ow
		case ow.Type == 0 && slices.Contains(roles, ow.ID):
			allow, deny = allow|bits(ow.Allow), deny|bits(ow.Deny)
		case ow.Type == 1 && ow.ID == bot:
			member = ow
		}
	}
	perms = perms&^bits(everyone.Deny) | bits(everyone.Allow)
	perms = perms&^deny | allow
	perms = perms&^bits(member.Deny) | bits(member.Allow)
	const need = 1<<10 | 1<<11 // view and send
	return perms&need == need
}

// discordThread starts a thread on a message, so the conversation keeps apart
// from the channel.
func (s *channelSession) discordThread(e channelEvent) (string, error) {
	name := strings.Join(strings.Fields(e.Text), " ")
	var thread struct {
		ID string `json:"id"`
	}
	err := s.manager.discord(s.ctx, "POST", s.record().Token, "/channels/"+url.PathEscape(e.Place)+"/messages/"+url.PathEscape(e.ID)+"/threads",
		map[string]any{"name": cmp.Or(limitText(name, 80), "Conversation"), "auto_archive_duration": 1440}, &thread)
	if err == nil && thread.ID == "" {
		err = errUnreachable
	}
	return thread.ID, err
}

func (s *channelSession) discordTyping(ctx context.Context, to destination) {
	_ = s.manager.discord(ctx, "POST", s.record().Token, "/channels/"+url.PathEscape(to.place)+"/typing", nil, nil)
}

func (s *channelSession) postDiscord(ctx context.Context, to destination, r channelReply) error {
	rec := s.record()
	path := "/channels/" + url.PathEscape(to.place) + "/messages"
	for i, part := range splitReply(r.text, discordLimit) {
		body := map[string]any{"content": part, "allowed_mentions": rec.pings(), "flags": 1 << 2} // no link previews
		if to.quote != "" && (rec.ReplyStyle == "all" || (rec.ReplyStyle == "" && i == 0)) {
			body["message_reference"] = map[string]any{"message_id": to.quote, "fail_if_not_exists": false}
		}
		var sent struct {
			ID string `json:"id"`
		}
		if err := s.manager.discord(ctx, "POST", rec.Token, path, body, &sent); err != nil {
			return discordPlain(err)
		}
		r.went(sent.ID)
	}
	for start := 0; start < len(r.files); start += discordFilesAt1 {
		id, err := s.discordUpload(ctx, rec.Token, path, r.files[start:min(len(r.files), start+discordFilesAt1)])
		if err != nil {
			return discordPlain(err)
		}
		r.went(id)
	}
	return nil
}

// discordPings are the mentions that reach people unless the owner says otherwise.
var discordPings = map[string]bool{"everyone": false, "roles": false, "users": true, "replied": true}

func (c channelRules) pings() map[string]any {
	may := maps.Clone(discordPings)
	maps.Copy(may, c.Mentions)
	parse := []string{}
	for _, kind := range []string{"everyone", "roles", "users"} {
		if may[kind] {
			parse = append(parse, kind)
		}
	}
	return map[string]any{"parse": parse, "replied_user": may["replied"]}
}

func discordPlain(err error) error {
	if refusedWith(err, 403) {
		return plainError("Discord refused it: the bot may not write there, or that person doesn't take messages from it.")
	}
	return err
}

// discordUpload sends files in one message, with a note about those that are
// too large, and returns its ID.
func (s *channelSession) discordUpload(ctx context.Context, token, path string, files []chatFile) (id string, err error) {
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	note, total := "", 0
	for i, file := range files {
		raw, err := s.readFile(file, discordFileLimit)
		if err == nil && total+len(raw) > discordFileLimit*2 {
			err = plainError(leftOver(file))
		}
		if err != nil {
			note += leftOver(file) + "\n"
			continue
		}
		total += len(raw)
		part, err := form.CreatePart(textproto.MIMEHeader{"Content-Type": {file.Type},
			"Content-Disposition": {`form-data; name="files[` + strconv.Itoa(i) + `]"; filename="` + strings.NewReplacer(`"`, "", "\\", "", "\r", "", "\n", "").Replace(file.Name) + `"`}})
		if err != nil {
			return "", err
		}
		part.Write(raw)
	}
	payload, _ := json.Marshal(map[string]any{"content": strings.TrimSpace(note), "allowed_mentions": map[string]any{"parse": []string{}}})
	form.WriteField("payload_json", string(payload))
	form.Close()
	answer, err := s.manager.request(ctx, "POST", discordAPI+path, http.Header{"Authorization": {"Bot " + token}, "Content-Type": {form.FormDataContentType()},
		"User-Agent": {"DiscordBot (https://azaris.ai, 1.0)"}}, buf.Bytes())
	var sent struct {
		ID string `json:"id"`
	}
	if err == nil {
		_ = json.Unmarshal(answer, &sent) // the files are there, whatever this says
	}
	return sent.ID, err
}

func (s *channelSession) discordFile(ctx context.Context, f channelFileLink) (io.ReadCloser, error) {
	if !hostIs(f.URL, "discordapp.com") && !hostIs(f.URL, "discordapp.net") {
		return nil, errNoFile
	}
	return s.manager.stream(ctx, f.URL, nil)
}

func (s *channelSession) tellDiscord(ctx context.Context, rec channelRecord, r channelReply) (landing, error) {
	if rec.Home != "" {
		home := cmp.Or(rec.HomeThread, rec.Home) // a thread is a channel of its own
		return landing{key: placeKey(home, ""), shared: true, title: placeTitle("#"+cmp.Or(rec.HomeName, rec.Home), r.text)},
			s.postDiscord(ctx, destination{place: home}, r)
	}
	var dm struct {
		ID string `json:"id"`
	}
	if err := s.manager.discord(ctx, "POST", rec.Token, "/users/@me/channels", map[string]string{"recipient_id": rec.Owner}, &dm); err != nil {
		return landing{}, discordPlain(err)
	}
	if dm.ID == "" {
		return landing{}, errUnreachable
	}
	return landing{key: rec.Owner}, s.postDiscord(ctx, destination{place: dm.ID}, r)
}
