package main

// iMessage through the owner's own Inkbox account, and WhatsApp Business
// through their own Meta app.

import (
	"bytes"
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	inkboxAPI       = "https://inkbox.ai/api/v1/imessage/"
	inkboxPage      = 200
	inkboxFileLimit = 10 << 20
	inkboxLimit     = 1800
	whatsappLimit   = 4000
	whatsappMedia   = 16 << 20
	whatsappDoc     = 100 << 20
	// How long after a person's last message a business may still write.
	whatsappWindow = 24*time.Hour - 5*time.Minute
)

type inkboxMessage struct {
	ID           string    `json:"id"`
	Conversation string    `json:"conversation_id"`
	Remote       string    `json:"remote_number"`
	Sender       string    `json:"sender_number"`
	Group        bool      `json:"is_group"`
	Blocked      bool      `json:"is_blocked"`
	Direction    string    `json:"direction"`
	Text         string    `json:"content"`
	Created      time.Time `json:"created_at"`
	Media        []struct {
		Type string `json:"content_type"`
		URL  string `json:"url"`
		Name string `json:"filename"`
		Size int64  `json:"size"`
	} `json:"media"`
}

func (s *channelSession) inkbox(ctx context.Context, method, path string, body, out any) error {
	rec := s.record()
	h := jsonHeader("")
	h.Set("X-API-Key", rec.Token)
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	answer, err := s.manager.request(ctx, method, inkboxAPI+path, h, raw)
	if err != nil || out == nil {
		return err
	}
	return json.Unmarshal(answer, out)
}

// Poll from activation, never import an identity's old conversations.
func (s *channelSession) pollInkbox() {
	// The clock on the wall: the other one stops while the computer sleeps.
	now := func() time.Time { return time.Now().UTC().Round(0) }
	since := now()
	if read := s.record().Read; read != 0 {
		since = time.UnixMilli(read).UTC()
		if oldest := now().Add(-inkboxBack); since.Before(oldest) {
			since = oldest
		}
	} else {
		s.readUntil(since)
	}
	for s.ctx.Err() == nil {
		retry := 5 * time.Second
		began := now()
		if err := s.readInbox(since); err == nil {
			// Overlap recent polls for delayed delivery without repeatedly
			// fetching the first page of a long-lived identity's inbox.
			if next := began.Add(-2 * time.Minute); next.After(since) {
				since = next
				s.readUntil(since)
			}
			s.apologize()
		} else {
			s.status("error", "Inkbox didn't accept the request. Check your key and identity ID. Trying again shortly.")
			if !refusedWith(err, 401, 403, 404, 422) {
				s.status("error", "Inkbox can't be reached. Trying again shortly.")
			}
			retry = time.Minute
		}
		if !pause(s.ctx, retry) {
			return
		}
	}
}

// inkboxBack is how old a text may be to get an answer still, after a time
// without the app.
const inkboxBack = 7 * 24 * time.Hour

// readUntil keeps how far the inbox was read, now and then: a text that is
// read twice is still answered once.
func (s *channelSession) readUntil(at time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if at.UnixMilli()-s.rec.Read >= time.Minute.Milliseconds() {
		s.rec.Read = at.UnixMilli()
		s.saveLocked()
	}
}

func (s *channelSession) readInbox(start time.Time) error {
	rec := s.record()
	q := url.Values{"agent_identity_id": {rec.Address}, "include_groups": {"false"}, "limit": {strconv.Itoa(inkboxPage)}, "start_datetime": {start.Format(time.RFC3339)}}
	var messages []inkboxMessage
	for range 20 { // newest first; more than a page only after a long time away
		var page []inkboxMessage
		if err := s.inkbox(s.ctx, "GET", "messages?"+q.Encode(), nil, &page); err != nil {
			return err
		}
		messages = append(messages, page...)
		if len(page) < inkboxPage {
			break
		}
		q.Set("offset", strconv.Itoa(len(messages)))
	}
	s.status("connected", "")
	slices.SortStableFunc(messages, func(a, b inkboxMessage) int { return a.Created.Compare(b.Created) })
	for _, msg := range messages {
		if msg.Direction != "inbound" || msg.Group || msg.Blocked || (msg.Sender != "" && msg.Sender != msg.Remote) || msg.Conversation == "" || msg.Created.Before(start) || msg.Created.After(time.Now().Add(time.Minute)) {
			continue
		}
		e := channelEvent{ID: msg.ID, Text: msg.Text, Sender: msg.Remote, Name: msg.Remote, Place: msg.Conversation, Private: true, at: msg.Created}
		for i, f := range msg.Media {
			name := f.Name
			if name == "" {
				name = "attachment-" + strconv.Itoa(i+1) + extensionFor(f.Type)
			}
			e.Files = append(e.Files, channelFileLink{Name: name, Type: f.Type, Size: f.Size, URL: f.URL, Voice: f.Type == "audio/amr" || f.Type == "audio/x-caf"})
		}
		if msg.Remote == rec.Owner && rec.Facts["conversation"] != msg.Conversation {
			s.learn(map[string]string{"conversation": msg.Conversation}) // where to reach the owner
			rec = s.record()
		}
		s.hear(e)
	}
	return nil
}

func (s *channelSession) postInkbox(ctx context.Context, to destination, r channelReply) error {
	send := func(content map[string]any) error {
		content["conversation_id"] = to.place
		return s.inkbox(ctx, "POST", "messages?agent_identity_id="+url.QueryEscape(s.record().Address), content, nil)
	}
	for _, part := range splitReply(r.text, inkboxLimit) {
		if err := send(map[string]any{"text": plainMarkup.render(part)}); err != nil {
			return err
		}
	}
	for _, file := range r.files {
		link, err := s.inkboxUpload(ctx, file)
		if err == nil {
			err = send(map[string]any{"media_urls": []string{link}})
		}
		var plain plainError
		if errors.As(err, &plain) {
			err = send(map[string]any{"text": string(plain)})
		} else if refusedWith(err, 400, 403, 413, 422) { // not every line may send files
			err = send(map[string]any{"text": "I made " + file.Name + ". It is in this chat in Azaris."})
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// inkboxUpload stores a file at Inkbox, which sends it from there.
func (s *channelSession) inkboxUpload(ctx context.Context, file chatFile) (string, error) {
	raw, err := s.readFile(file, inkboxFileLimit)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	part, err := form.CreatePart(textproto.MIMEHeader{"Content-Type": {cmp.Or(file.Type, "application/octet-stream")},
		"Content-Disposition": {mime.FormatMediaType("form-data", map[string]string{"name": "file", "filename": fileName(file.Name)})}})
	if err != nil {
		return "", err
	}
	part.Write(raw)
	form.Close()
	answer, err := s.manager.request(ctx, "POST", inkboxAPI+"media", http.Header{"X-Api-Key": {s.record().Token}, "Content-Type": {form.FormDataContentType()}}, buf.Bytes())
	if err != nil {
		return "", err
	}
	var made struct {
		URL string `json:"media_url"`
	}
	if json.Unmarshal(answer, &made) != nil || made.URL == "" {
		return "", errUnreachable
	}
	return made.URL, nil
}

func (s *channelSession) inkboxTyping(ctx context.Context, to destination) {
	for _, path := range []string{"mark-read", "typing"} {
		_ = s.inkbox(ctx, "POST", path+"?agent_identity_id="+url.QueryEscape(s.record().Address), map[string]string{"conversation_id": to.place}, nil)
	}
}

// inkboxFile fetches an attachment from the storage address Inkbox signed for
// it. The key never goes along.
func (s *channelSession) inkboxFile(ctx context.Context, f channelFileLink) (io.ReadCloser, error) {
	if !hostIs(f.URL, "inkbox.ai") && !hostIs(f.URL, "amazonaws.com") && !hostIs(f.URL, "cloudfront.net") && !hostIs(f.URL, "r2.cloudflarestorage.com") {
		return nil, errNoFile
	}
	return s.manager.stream(ctx, f.URL, nil)
}

func extensionFor(kind string) string {
	switch kind, _, _ = strings.Cut(kind, ";"); kind {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/heic":
		return ".heic"
	case "image/gif":
		return ".gif"
	case "video/mp4":
		return ".mp4"
	case "audio/ogg":
		return ".ogg"
	case "audio/mpeg":
		return ".mp3"
	case "audio/mp4":
		return ".m4a"
	case "audio/amr":
		return ".amr"
	case "application/pdf":
		return ".pdf"
	}
	return ""
}

const whatsappBase = "https://graph.facebook.com/v25.0/"

func (m *channelManager) graph(ctx context.Context, method, token, path string, body, out any) error {
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	answer, err := m.request(ctx, method, whatsappBase+path, jsonHeader("Bearer "+token), raw)
	if err != nil || out == nil {
		return err
	}
	return json.Unmarshal(answer, out)
}

// inspectWhatsApp reads the number with a proof made from the app secret, so
// one call checks the number's ID, the token and the secret.
func (m *channelManager) inspectWhatsApp(ctx context.Context, rec *channelRecord) error {
	mac := hmac.New(sha256.New, []byte(rec.AppToken))
	mac.Write([]byte(rec.Token))
	q := url.Values{"fields": {"display_phone_number,verified_name,quality_rating"}, "appsecret_proof": {hex.EncodeToString(mac.Sum(nil))}}
	var number struct {
		Phone   string `json:"display_phone_number"`
		Name    string `json:"verified_name"`
		Quality string `json:"quality_rating"`
	}
	if err := m.graph(ctx, "GET", rec.Token, rec.Address+"?"+q.Encode(), nil, &number); err != nil {
		var said *httpProblem
		if errors.As(err, &said) {
			return graphProblem(said)
		}
		return badChannel("Couldn't reach Meta to check the number. Try again in a moment.")
	}
	if strings.TrimSpace(number.Phone) == "" {
		return badChannel("That ID is not a WhatsApp Business phone number. Copy the phone number ID from WhatsApp → API Setup.")
	}
	maps.Copy(rec.Facts, map[string]string{"phone": number.Phone, "name": number.Name, "quality": number.Quality})
	return nil
}

type graphError struct {
	Error struct {
		Message string `json:"message"`
		Code    int    `json:"code"`
		Subcode int    `json:"error_subcode"`
	} `json:"error"`
}

// graphProblem says what to fix, in words for the card. Meta's own message is
// matched, never shown.
func graphProblem(e *httpProblem) error {
	var said graphError
	_ = json.Unmarshal(e.body, &said)
	code := said.Error.Code
	switch {
	case strings.Contains(strings.ToLower(said.Error.Message), "appsecret_proof"):
		return badChannel("The app secret doesn't belong to the Meta app that made the access token. Copy it from App settings → Basic in the same app.")
	case code == 190 || e.status == 401:
		return badChannel("Meta rejected the access token (expired or revoked). Generate a permanent system-user token with whatsapp_business_messaging and whatsapp_business_management.")
	case code == 131047:
		return badChannel(graphCode(code))
	case code == 10 || code == 200 || e.status == 403:
		return badChannel("The access token can't use this number. Give its system user the WhatsApp account and the whatsapp_business_messaging and whatsapp_business_management permissions.")
	case code == 4 || code == 80007 || e.status == 429:
		return badChannel("Meta's rate limit was hit. Try again in a few minutes.")
	case code == 100 || e.status == 404 || e.status == 400:
		return badChannel("Meta doesn't know that phone number ID for this token. Copy it from WhatsApp → API Setup in the same app.")
	}
	return badChannel("Meta couldn't check the number. Try again shortly.")
}

// graphCode words a reply Meta took but could not deliver.
func graphCode(code int) string {
	switch code {
	case 131047:
		return "WhatsApp only lets a business reply within 24 hours of a person's last message. Ask them to write first."
	case 131026:
		return "WhatsApp could not reach that number."
	case 131042:
		return "Meta needs a payment method on the WhatsApp Business account."
	}
	return "Meta could not deliver it."
}

// whatsApp answers what the webhook hears. The number is checked first: a
// revoked token says so on the card instead of failing on the first reply.
func (s *channelSession) whatsApp() {
	for {
		rec := s.record()
		if rec.Facts == nil {
			rec.Facts = map[string]string{}
		}
		err := s.manager.inspectWhatsApp(s.ctx, &rec)
		if s.ctx.Err() != nil {
			return
		}
		if err == nil {
			s.learn(rec.Facts)
			break
		}
		s.status("error", err.Error()+" Trying again shortly.")
		if !pause(s.ctx, time.Minute) {
			return
		}
	}
	s.mu.Lock()
	s.phoneReady = true
	s.state, s.problem = "waiting", ""
	if s.rec.Verified {
		s.state = "connected"
	}
	s.mu.Unlock()
	s.apologize()
	for {
		select {
		case <-s.ctx.Done():
			return
		case e := <-s.inbox:
			s.hear(e)
		}
	}
}

func (s *channelSession) postWhatsApp(ctx context.Context, to destination, r channelReply) error {
	rec := s.record()
	send := func(kind string, content any) error {
		err := s.manager.graph(ctx, "POST", rec.Token, rec.Address+"/messages", map[string]any{
			"messaging_product": "whatsapp", "recipient_type": "individual", "to": to.place, "type": kind, kind: content}, nil)
		var said *httpProblem
		if errors.As(err, &said) {
			return plainError(graphProblem(said).Error())
		}
		return err
	}
	for _, part := range splitReply(r.text, whatsappLimit) {
		if err := send("text", map[string]any{"body": whatsAppMarkup.render(part), "preview_url": false}); err != nil {
			return err
		}
	}
	for _, file := range r.files {
		kind, limit := "document", int64(whatsappDoc)
		switch file.Type {
		case "image/jpeg", "image/png":
			kind, limit = "image", 5<<20
		case "video/mp4":
			kind, limit = "video", whatsappMedia
		}
		if file.Size > limit && kind != "document" {
			kind, limit = "document", whatsappDoc
		}
		raw, err := s.readFile(file, limit)
		var plain plainError
		if errors.As(err, &plain) {
			err = send("text", map[string]any{"body": string(plain), "preview_url": false})
			if err != nil {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		id, err := s.whatsAppUpload(ctx, rec, file, raw)
		if err != nil {
			return err
		}
		content := map[string]any{"id": id}
		if kind == "document" {
			content["filename"] = file.Name
		}
		if err := send(kind, content); err != nil {
			return err
		}
	}
	return nil
}

func (s *channelSession) whatsAppUpload(ctx context.Context, rec channelRecord, file chatFile, raw []byte) (string, error) {
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	form.WriteField("messaging_product", "whatsapp")
	form.WriteField("type", file.Type)
	part, err := form.CreatePart(textproto.MIMEHeader{"Content-Type": {file.Type}, "Content-Disposition": {`form-data; name="file"; filename="file` + filepath.Ext(fileName(file.Name)) + `"`}})
	if err != nil {
		return "", err
	}
	part.Write(raw)
	form.Close()
	answer, err := s.manager.request(ctx, "POST", whatsappBase+rec.Address+"/media", http.Header{"Authorization": {"Bearer " + rec.Token}, "Content-Type": {form.FormDataContentType()}}, buf.Bytes())
	if err != nil {
		return "", err
	}
	var made struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(answer, &made) != nil || made.ID == "" {
		return "", errUnreachable
	}
	return made.ID, nil
}

// whatsAppTyping marks the message as read and shows that an answer is coming.
func (s *channelSession) whatsAppTyping(ctx context.Context, to destination) {
	rec := s.record()
	_ = s.manager.graph(ctx, "POST", rec.Token, rec.Address+"/messages", map[string]any{
		"messaging_product": "whatsapp", "status": "read", "message_id": to.quote, "typing_indicator": map[string]string{"type": "text"}}, nil)
}

func (s *channelSession) whatsAppFile(ctx context.Context, f channelFileLink) (io.ReadCloser, error) {
	token := s.record().Token
	var media struct {
		URL  string `json:"url"`
		Size int64  `json:"file_size"`
	}
	if err := s.manager.graph(ctx, "GET", token, url.PathEscape(f.ID), nil, &media); err != nil {
		return nil, err
	}
	if media.Size > chatFileMax {
		return nil, plainError("files can be up to 25 MB.")
	}
	if !hostIs(media.URL, "fbsbx.com") && !hostIs(media.URL, "facebook.com") && !hostIs(media.URL, "whatsapp.net") {
		return nil, errNoFile
	}
	return s.manager.stream(ctx, media.URL, http.Header{"Authorization": {"Bearer " + token}})
}

type metaMedia struct {
	ID      string `json:"id"`
	Type    string `json:"mime_type"`
	Caption string `json:"caption"`
	Name    string `json:"filename"`
	Voice   bool   `json:"voice"`
}

type metaMessage struct {
	ID        string `json:"id"`
	From      string `json:"from"`
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	Text      struct {
		Body string `json:"body"`
	} `json:"text"`
	Image    *metaMedia `json:"image"`
	Document *metaMedia `json:"document"`
	Video    *metaMedia `json:"video"`
	Audio    *metaMedia `json:"audio"`
	Sticker  *metaMedia `json:"sticker"`
	Button   struct {
		Text string `json:"text"`
	} `json:"button"`
	Interactive struct {
		Button struct {
			Title string `json:"title"`
		} `json:"button_reply"`
		List struct {
			Title string `json:"title"`
		} `json:"list_reply"`
	} `json:"interactive"`
	Location *struct {
		Latitude  float64 `json:"latitude"`
		Longitude float64 `json:"longitude"`
		Name      string  `json:"name"`
		Address   string  `json:"address"`
	} `json:"location"`
}

// event is the message as text and files. "" and none means there is nothing
// to answer, like a reaction.
func (m metaMessage) event() channelEvent {
	e := channelEvent{ID: m.ID, Sender: m.From, Place: m.From, Private: true,
		Text: m.Text.Body + m.Button.Text + m.Interactive.Button.Title + m.Interactive.List.Title}
	for _, media := range []*metaMedia{m.Image, m.Document, m.Video, m.Audio, m.Sticker} {
		if media == nil || media.ID == "" {
			continue
		}
		name := media.Name
		if name == "" {
			name = m.Type + extensionFor(media.Type)
		}
		e.Text += media.Caption
		e.Files = append(e.Files, channelFileLink{Name: name, Type: media.Type, ID: media.ID, Voice: media.Voice})
	}
	if l := m.Location; l != nil {
		e.Text += strings.TrimSpace(l.Name+" "+l.Address) + " (location " + strconv.FormatFloat(l.Latitude, 'f', 6, 64) + ", " + strconv.FormatFloat(l.Longitude, 'f', 6, 64) + ")"
	}
	return e
}

type metaChange struct {
	Field string `json:"field"`
	Value struct {
		Metadata struct {
			PhoneID string `json:"phone_number_id"`
		} `json:"metadata"`
		Contacts []struct {
			ID      string `json:"wa_id"`
			Profile struct {
				Name string `json:"name"`
			} `json:"profile"`
		} `json:"contacts"`
		Messages []metaMessage `json:"messages"`
		Statuses []struct {
			Status string `json:"status"`
			Errors []struct {
				Code int `json:"code"`
			} `json:"errors"`
		} `json:"statuses"`
	} `json:"value"`
}

// This is a separate listener. Never delegate a callback to the app router.
// Route by a random per-installation path, not a user-controlled agent ID.
func (r *agentRegistry) receiveWhatsApp(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/plain")
	key, ok := strings.CutPrefix(req.URL.Path, "/hooks/whatsapp/")
	if !ok || !agentIDPattern.MatchString(key) {
		w.WriteHeader(404)
		return
	}
	r.mu.Lock()
	var found *channelManager
	for _, slot := range r.slots {
		if slot == nil {
			continue
		}
		m := slot.server.workspace.channels
		if m == nil {
			continue
		}
		m.mu.Lock()
		if s := m.active["whatsapp_cloud"]; s != nil && s.record().Path == key && !m.closed {
			found = m
			break
		}
		m.mu.Unlock()
	}
	r.mu.Unlock()
	if found == nil {
		w.WriteHeader(404)
		return
	}
	s := found.active["whatsapp_cloud"]
	found.mu.Unlock()
	s.handleMeta(w, req)
}

func (s *channelSession) handleMeta(w http.ResponseWriter, r *http.Request) {
	rec := s.record()
	switch r.Method {
	case "GET":
		q := r.URL.Query()
		challenge := q.Get("hub.challenge")
		if q.Get("hub.mode") != "subscribe" || !hmac.Equal([]byte(q.Get("hub.verify_token")), []byte(rec.Verify)) || len(challenge) > 128 || challenge == "" {
			w.WriteHeader(403)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.ctx.Err() != nil {
			w.WriteHeader(410)
			return
		}
		before := s.rec.Verified
		s.rec.Verified = true
		if !s.saveLocked() {
			s.rec.Verified = before
			w.WriteHeader(503)
			return
		}
		if s.phoneReady {
			s.state, s.problem = "connected", ""
		}
		io.WriteString(w, challenge)
	case "POST":
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if err != nil {
			w.WriteHeader(413)
			return
		}
		mac := hmac.New(sha256.New, []byte(rec.AppToken))
		mac.Write(raw)
		if !hmac.Equal([]byte(r.Header.Get("X-Hub-Signature-256")), []byte("sha256="+hex.EncodeToString(mac.Sum(nil)))) {
			w.WriteHeader(403)
			return
		}
		var payload struct {
			Object string `json:"object"`
			Entry  []struct {
				Changes []metaChange `json:"changes"`
			} `json:"entry"`
		}
		if json.Unmarshal(raw, &payload) != nil || payload.Object != "whatsapp_business_account" {
			w.WriteHeader(400)
			return
		}
		s.mu.Lock()
		active := s.rec.Verified && s.phoneReady
		s.mu.Unlock()
		if !active {
			w.WriteHeader(503)
			return
		}
		for _, entry := range payload.Entry {
			for _, change := range entry.Changes {
				if change.Field != "messages" || change.Value.Metadata.PhoneID != rec.Address {
					continue
				}
				for _, st := range change.Value.Statuses {
					if st.Status == "failed" && len(st.Errors) > 0 {
						s.mu.Lock()
						s.unsent = "The last reply could not be sent. " + graphCode(st.Errors[0].Code)
						s.mu.Unlock()
					}
				}
				for _, msg := range change.Value.Messages {
					if len(msg.From) == 0 || len(msg.From) > 20 {
						continue
					}
					e := msg.event()
					// Meta keeps trying for days when this computer is off.
					if ts, err := strconv.ParseInt(msg.Timestamp, 10, 64); err == nil {
						e.at = time.Unix(ts, 0)
						e.expired = time.Since(e.at) > whatsappWindow
					}
					for _, who := range change.Value.Contacts {
						if who.ID == msg.From {
							e.Name = who.Profile.Name + " (+" + msg.From + ")"
						}
					}
					select {
					case <-s.ctx.Done():
						w.WriteHeader(410)
						return
					case s.inbox <- e:
					default:
						w.WriteHeader(503)
						return
					}
				}
			}
		}
		w.WriteHeader(200)
	default:
		w.WriteHeader(405)
	}
}
