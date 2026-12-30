package main

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var runKey = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,200}$`)

func (h *hermesBackend) runRequest(ctx context.Context, path, session string, body any) (*http.Response, error) {
	method := http.MethodGet
	var rdr io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rdr = bytes.NewReader(data)
		method = http.MethodPost
	}
	path, query, _ := strings.Cut(path, "?")
	req, err := http.NewRequestWithContext(ctx, method, h.endpoint("/v1/runs"+path), rdr)
	if err != nil {
		return nil, err
	}
	req.URL.RawQuery = query
	req.Header.Set("Authorization", "Bearer "+h.key)
	if session != "" {
		req.Header.Set("X-Hermes-Session-Id", session)
		if s, ok := ctx.Value(activityKey{}).(*activityStream); ok && s.key != "" {
			req.Header.Set("Idempotency-Key", s.key)
		}
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if strings.HasSuffix(path, "/events") {
		req.Header.Set("Accept", "text/event-stream")
	}
	return h.client.Do(req)
}

// A prompt belongs to one generation of a run. Check it is still pending
// before responding, even when delivery was delayed or a card was stale.
func (h *hermesBackend) respond(ctx context.Context, run, id, kind, answer string, generation int64) bool {
	resp, err := h.runRequest(ctx, "/"+run, "", nil)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var data struct {
		Pending []struct {
			Kind       string `json:"kind"`
			ID         string `json:"prompt_id"`
			Generation *int64 `json:"execution_generation"`
		} `json:"pending_controls"`
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data) != nil {
		return false
	}
	for _, p := range data.Pending {
		if p.ID != id || p.Kind != kind || p.Generation == nil || *p.Generation != generation {
			continue
		}
		payload := map[string]any{"request_id": id, "execution_generation": p.Generation}
		if kind == "approval" {
			payload["choice"] = answer
		} else {
			payload["answer"] = answer
		}
		res, err := h.runRequest(ctx, "/"+run+"/"+kind, "", payload)
		if err != nil {
			return false
		}
		res.Body.Close()
		return res.StatusCode >= 200 && res.StatusCode < 300
	}
	return false
}

type runFrame struct {
	Event       string          `json:"event"`
	Seq         int64           `json:"seq"`
	Tool        string          `json:"tool"`
	Call        string          `json:"tool_call_id"`
	Preview     string          `json:"preview"`
	Delta       string          `json:"delta"`
	Output      string          `json:"output"`
	Error       json.RawMessage `json:"error"`
	Prompt      string          `json:"prompt_id"`
	Question    string          `json:"question"`
	Options     []string        `json:"choices"`
	Multi       bool            `json:"multi_select"`
	Generation  *int64          `json:"execution_generation"`
	Command     string          `json:"command"`
	Description string          `json:"description"`
	Subagent    string          `json:"subagent_id"`
	Goal        string          `json:"goal"`
	Status      string          `json:"status"`
	Summary     string          `json:"summary"`
	Seconds     float64         `json:"duration_seconds"`
	Index       int             `json:"task_index"`
	Plan        []planItem      `json:"plan"`
}

type runStatus struct {
	Status     string          `json:"status"`
	Output     string          `json:"output"`
	Error      json.RawMessage `json:"error"`
	Admission  string          `json:"admission_id"`
	Generation *int64          `json:"execution_generation"`
}

// errClosing cancels turns when the app shuts down. The run is left alone:
// the gateway finishes what it can, and the next start picks the turn up.
var errClosing = errors.New("closing")

const (
	startBusyWait = 2 * time.Minute  // a full gateway usually frees up
	lostRunWait   = 90 * time.Second // a restarting gateway comes back
)

// failure is a run's own error, explained.
func (h *hermesBackend) failure(raw json.RawMessage) event {
	text := ""
	if json.Unmarshal(raw, &text) != nil {
		var e struct{ Message string }
		json.Unmarshal(raw, &e)
		text = e.Message
	}
	if text == "unknown_execution" {
		return evInterrupted
	}
	if h.key != "" {
		text = strings.ReplaceAll(text, h.key, "")
	}
	e := explainError(text)
	return event{Type: "error", Message: e.Message, Err: e}
}

// inputParts is the user's message, with its pictures when it has any.
func inputParts(ctx context.Context, message string) any {
	s, _ := ctx.Value(activityKey{}).(*activityStream)
	if s == nil || len(s.images) == 0 {
		return message
	}
	parts := []map[string]any{{"type": "text", "text": message}}
	for _, url := range s.images {
		parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": url}})
	}
	return parts
}

// Only a definitive missing endpoint can fall back to chat completions.
// Never submit a second turn after a timeout or an ambiguous response.
func (h *hermesBackend) run(ctx context.Context, session, message string, emit func(string) error, s *activityStream) (event, bool) {
	f := &runFollower{h: h, id: s.resume, session: session, emit: emit, s: s, calls: map[string]bool{}}
	if s.resume == "" {
		f.markTranscript(ctx)
		id, end, supported := h.startRun(ctx, session, message, s)
		if id == "" {
			return end, supported
		}
		f.id = id
		if s.started != nil && s.started(id) != nil {
			h.stopRun(id)
			return evInterrupted, true
		}
	} else {
		f.text.WriteString(s.partial)
		f.behind = true
	}
	end := f.follow(ctx)
	if !f.ended && !errors.Is(context.Cause(ctx), errClosing) {
		// A disconnected event stream alone does not cancel a run.
		h.stopRun(f.id)
	}
	return end, true
}

func (h *hermesBackend) startRun(ctx context.Context, session, message string, s *activityStream) (id string, end event, supported bool) {
	body := h.apply(ctx, map[string]any{"input": message, "session_id": session})
	if len(s.images) > 0 {
		body["input"] = []map[string]any{{"role": "user", "content": inputParts(ctx, message)}}
	}
	if s.instructions != "" {
		body["instructions"] = s.instructions
	}
	for began := time.Now(); ; {
		start, err := h.runRequest(ctx, "", session, body)
		if err != nil {
			if ctx.Err() != nil {
				return "", evInterrupted, true
			}
			return "", evUnreachable, true
		}
		raw, _ := io.ReadAll(io.LimitReader(start.Body, 65536))
		start.Body.Close()
		var result struct {
			ID    string          `json:"run_id"`
			Error json.RawMessage `json:"error"`
		}
		json.Unmarshal(raw, &result)
		switch code := start.StatusCode; {
		case code == 404 || code == 405:
			return "", evUnreachable, false
		case code == 401 || code == 403:
			return "", evAuth, true
		case code == 429 || code == 503:
			// Refused outright, so asking again cannot run it twice.
			if time.Since(began) > startBusyWait || !pause(ctx, 2*time.Second) {
				return "", evBusy, true
			}
			continue
		case code/100 != 2:
			return "", h.failure(result.Error), true
		case !runKey.MatchString(result.ID):
			return "", evError(msgUnreadable), true
		}
		return result.ID, event{}, true
	}
}

func pause(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

func (h *hermesBackend) stopRun(id string) {
	for try := range 3 {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		resp, err := h.runRequest(ctx, "/"+id+"/stop", "", struct{}{})
		cancel()
		if err == nil {
			resp.Body.Close()
			return
		}
		time.Sleep(time.Duration(try) * 300 * time.Millisecond)
	}
}

func (h *hermesBackend) status(ctx context.Context, id string) (st runStatus, code int, err error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	resp, err := h.runRequest(ctx, "/"+id, "", nil)
	if err != nil {
		return st, 0, err
	}
	defer resp.Body.Close()
	err = json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&st)
	return st, resp.StatusCode, err
}

// release frees a conversation from a run that a killed gateway lost track
// of. Until then every later message in it is refused.
func (h *hermesBackend) release(ctx context.Context, id string, st runStatus) {
	if st.Status != "unknown" || st.Generation == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	resp, err := h.runRequest(ctx, "/"+id+"/resolve-unknown", "", map[string]any{"admission_id": st.Admission, "execution_generation": *st.Generation})
	if err == nil {
		resp.Body.Close()
	}
}

// runFollower turns one run's events into a reply. It survives a dropped
// connection by asking for the events after the last one it saw.
type runFollower struct {
	h       *hermesBackend
	id      string
	session string
	emit    func(string) error
	s       *activityStream
	seq     int64
	text    strings.Builder // everything emitted
	ended   bool            // the run is over, so there is nothing to stop
	row     int64           // last transcript row read
	calls   map[string]bool // tool calls whose thinking was already read
	behind  bool            // the app restarted: what the run did since is unknown
	split   string          // the last call that handed work to helpers
	owed    map[string]bool // such calls whose results are not read yet
}

// replay starts over with the run's first event, for a run that goes on or
// left nothing here.
func (f *runFollower) replay(st runStatus) bool {
	switch st.Status {
	case "completed":
		if f.text.Len() > 0 {
			return false
		}
	case "failed", "cancelled", "interrupted", "unknown":
		return false
	}
	f.behind = false
	f.text.Reset()
	f.s.reset()
	return true
}

func (f *runFollower) say(text string) bool {
	f.text.WriteString(text)
	return f.emit(text) == nil
}

func (f *runFollower) follow(ctx context.Context) event {
	heard := time.Now()
	for {
		before := f.seq
		if !f.behind {
			if end, over := f.read(ctx); over {
				return end
			}
		}
		if ctx.Err() != nil {
			return evInterrupted
		}
		if f.seq != before {
			heard = time.Now()
		}
		st, code, err := f.h.status(ctx, f.id)
		switch {
		case code == 404:
			f.ended = true
			return evInterrupted
		case err != nil || code != 200:
			if time.Since(heard) > lostRunWait {
				return evInterrupted
			}
		case f.behind && f.replay(st):
			heard = time.Now()
			continue
		case st.Status == "completed":
			f.ended = true
			return f.finish(ctx, st.Output)
		case st.Status == "failed":
			f.ended = true
			return f.h.failure(st.Error)
		case st.Status == "cancelled" || st.Status == "interrupted":
			f.ended = true
			return evInterrupted
		case st.Status == "unknown":
			f.ended = true
			f.h.release(ctx, f.id, st)
			return evInterrupted
		default:
			heard = time.Now()
		}
		if !pause(ctx, 500*time.Millisecond) {
			return evInterrupted
		}
	}
}

// finish adds what the event stream did not deliver. The run's own output is
// its last stretch of text, which usually arrived already.
func (f *runFollower) finish(ctx context.Context, output string) event {
	f.think(ctx)
	have, output := f.text.String(), strings.TrimSpace(output)
	if output == "" || strings.Contains(have, output) {
		return evDone
	}
	overlap := min(len(have), len(output))
	for overlap > 0 && !strings.HasSuffix(have, output[:overlap]) {
		overlap--
	}
	if overlap == 0 && have != "" {
		output = "\n\n" + output
	}
	if !f.say(output[overlap:]) {
		return evInterrupted
	}
	return evDone
}

// read handles events until the stream closes. over is false when the run
// may still be going.
func (f *runFollower) read(ctx context.Context) (end event, over bool) {
	path := "/" + f.id + "/events"
	if f.seq > 0 {
		path += "?last_seq=" + strconv.FormatInt(f.seq, 10)
	}
	res, err := f.h.runRequest(ctx, path, "", nil)
	if err != nil {
		return evInterrupted, false
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return evInterrupted, false
	}
	scan := bufio.NewScanner(res.Body)
	scan.Buffer(make([]byte, 16384), 8<<20)
	for scan.Scan() {
		data, ok := strings.CutPrefix(scan.Text(), "data:")
		if !ok {
			continue
		}
		var fr runFrame
		if json.Unmarshal([]byte(strings.TrimSpace(data)), &fr) != nil {
			return evInterrupted, false
		}
		if fr.Seq > 0 {
			if fr.Seq <= f.seq {
				continue
			}
			f.seq = fr.Seq
		}
		if end, over := f.handle(ctx, fr); over {
			return end, true
		}
	}
	return evInterrupted, false
}

func (f *runFollower) handle(ctx context.Context, fr runFrame) (event, bool) {
	switch fr.Event {
	case "message.delta":
		if fr.Delta != "" && !f.say(fr.Delta) {
			return evInterrupted, true
		}
	case "reasoning.delta":
		if fr.Delta != "" && f.s.musing != nil {
			f.s.musing(fr.Delta)
		}
	case "summary.started", "summary.done": // both from run_news.py, like the one above
		if f.s.summing != nil {
			f.s.summing(fr.Event == "summary.done")
		}
	case "tool.started":
		if fr.Tool == "" || f.s.tool == nil {
			break
		}
		call := cmp.Or(fr.Call, fr.Tool)
		if !f.calls[call] {
			f.think(ctx)
		}
		f.s.tool(call, fr.Tool, fr.Preview)
		if fr.Tool == delegateTool {
			f.handOut(ctx, call)
		}
	case "tool.completed":
		if f.s.result != nil && fr.Tool != "" {
			f.s.result(cmp.Or(fr.Call, fr.Tool), string(fr.Error) == "true")
		}
		f.handIn(ctx, false)
	case "plan.updated": // from run_plan.py
		if f.s.plan != nil {
			f.s.plan(fr.Plan)
		}
	case "subagent.start", "subagent.complete":
		if f.s.helper != nil {
			id := cmp.Or(fr.Subagent, strconv.Itoa(fr.Index)+" "+fr.Goal)
			if f.split != "" {
				id = helperID(f.split, fr.Index)
			}
			f.s.helper(helperNews{id: id, goal: fr.Goal, over: fr.Event == "subagent.complete",
				status: fr.Status, found: cmp.Or(fr.Summary, fr.Preview), seconds: fr.Seconds})
		}
	case "approval.request", "clarify.request":
		kind, _, _ := strings.Cut(fr.Event, ".")
		p := prompt{key: fr.Prompt, approval: kind == "approval", choices: fr.Options, multi: fr.Multi}
		if p.approval {
			p.label, p.detail = fr.Description, fr.Command
			if p.label == "" {
				p.label = "It wants to run a command, and its safety check asks you first."
			}
			if len(p.choices) == 0 {
				p.choices = []string{"once", "deny"}
			}
		} else {
			p.label, _, _ = strings.Cut(fr.Question, "\nReply \"skip\"")
		}
		if fr.Prompt == "" || p.label == "" || fr.Generation == nil || f.s.ask == nil {
			return evError("Your agent asked something this app can't show. Update Azaris and try again."), true
		}
		p.respond = func(c context.Context, answer string) bool {
			return f.h.respond(c, f.id, fr.Prompt, kind, answer, *fr.Generation)
		}
		f.s.ask(p)
	case "approval.settled", "clarify.settled":
		if f.s.settle != nil {
			f.s.settle(fr.Prompt)
		}
	case "run.completed":
		f.ended = true
		f.handIn(ctx, true)
		return f.finish(ctx, fr.Output), true
	case "run.failed":
		f.ended = true
		return f.h.failure(fr.Error), true
	case "run.cancelled", "run.interrupted":
		f.ended = true
		return evInterrupted, true
	}
	return event{}, false
}

// --- the agent's own transcript: what it thought, and what it calls a chat ---

type transcriptRow struct {
	ID        json.Number `json:"id"`
	Role      string      `json:"role"`
	Reasoning string      `json:"reasoning"`
	Content   string      `json:"reasoning_content"`
	Calls     []struct {
		ID       string `json:"id"`
		Function struct {
			Arguments json.RawMessage `json:"arguments"`
		} `json:"function"`
	} `json:"tool_calls"`
	Call string          `json:"tool_call_id"`
	Text json.RawMessage `json:"content"`
}

func (h *hermesBackend) session(ctx context.Context, method, path string, out any) bool {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, h.endpoint("/api/sessions")+path, nil)
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+h.key)
	resp, err := h.client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == 200 && (out == nil || json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(out) == nil)
}

func (f *runFollower) rows(ctx context.Context, limit string) []transcriptRow {
	return f.rowsWith(ctx, limit, 1)
}

// rowsWith also reads what the tools gave, up to a number of characters.
func (f *runFollower) rowsWith(ctx context.Context, limit string, chars int) []transcriptRow {
	var page struct {
		Data []transcriptRow `json:"data"`
	}
	f.h.session(ctx, http.MethodGet, "/"+f.session+"/messages?order=latest&tool_preview_chars="+strconv.Itoa(chars)+"&limit="+limit, &page)
	return page.Data
}

// markTranscript remembers where this turn starts.
func (f *runFollower) markTranscript(ctx context.Context) {
	for _, row := range f.rows(ctx, "1") {
		if id, err := row.ID.Int64(); err == nil {
			f.row = max(f.row, id)
		}
	}
}

// think reports thoughts written since the last call. Runs have no event for
// them, but the agent saves each one before the tool call that follows it.
func (f *runFollower) think(ctx context.Context) {
	if f.s.thought == nil || f.s.resume != "" {
		return
	}
	for _, row := range f.rows(ctx, "50") {
		id, err := row.ID.Int64()
		if err != nil || id <= f.row {
			continue
		}
		f.row = id
		for _, call := range row.Calls {
			f.calls[call.ID] = true
		}
		if text := strings.TrimSpace(cmp.Or(row.Reasoning, row.Content)); row.Role == "assistant" && text != "" {
			f.s.thought(text)
		}
	}
}

// Title waits for the agent's own short name for a new conversation. It
// writes one after the first turn anyway, so this costs no model call.
func (h *hermesBackend) Title(ctx context.Context, session, sent string) string {
	sent = strings.Join(strings.Fields(sent), " ")
	for _, wait := range []time.Duration{0, 2, 4, 8, 15, 30} {
		if !pause(ctx, wait*time.Second) {
			return ""
		}
		var reply struct {
			Title   string `json:"title"`
			Session struct {
				Title string `json:"title"`
			} `json:"session"`
		}
		if !h.session(ctx, http.MethodGet, "/"+session, &reply) {
			continue
		}
		title := strings.Join(strings.Fields(cmp.Or(reply.Title, reply.Session.Title)), " ")
		// Until then it shows the start of the message.
		if title != "" && !strings.HasPrefix(sent, strings.TrimSuffix(title, "…")) {
			return title
		}
	}
	return ""
}

func (h *hermesBackend) Forget(ctx context.Context, session string) {
	h.session(ctx, http.MethodDelete, "/"+session, nil)
}
