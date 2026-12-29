package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeHoncho keeps facts and sessions as Honcho does. Its worker is the test.
type fakeHoncho struct {
	*httptest.Server
	mu       sync.Mutex
	down     bool
	facts    []fakeFact
	sessions map[string]string // name to its instructions
	said     []string
	gone     []string
	n        int
}

type fakeFact struct {
	ID       string `json:"id"`
	Content  string `json:"content"`
	Observer string `json:"observer_id"`
	Session  string `json:"session_id"`
	At       string `json:"created_at"`
}

func newFakeHoncho(t *testing.T) *fakeHoncho {
	f := &fakeHoncho{sessions: map[string]string{}}
	f.Server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeHoncho) learn(observer, session, content string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.add(observer, session, content)
}

func (f *fakeHoncho) add(observer, session, content string) {
	f.n++
	f.facts = append(f.facts, fakeFact{fmt.Sprintf("f%03d", f.n), content, observer, session, fmt.Sprintf("2026-12-01T00:%02d:%02dZ", f.n/60, f.n%60)})
}

func (f *fakeHoncho) contents(observer string) (out []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, x := range f.facts {
		if x.Observer == observer {
			out = append(out, x.Content)
		}
	}
	return out
}

func (f *fakeHoncho) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.down || strings.Count(r.Header.Get("Authorization"), ".") != 2 {
		http.Error(w, "no", 503)
		return
	}
	var body struct {
		ID      string
		Filters struct{ Observer string }
		Query   string
		TopK    int `json:"top_k"`

		Configuration struct {
			Reasoning struct {
				Instructions string `json:"custom_instructions"`
			}
		}
		Messages    []struct{ Content string }
		Conclusions []fakeFact
	}
	json.NewDecoder(r.Body).Decode(&body)
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/v3/workspaces"), "/")
	path := strings.Join(parts[min(2, len(parts)):], "/")
	var out any = map[string]any{}
	seen := []fakeFact{}
	for _, x := range f.facts {
		if x.Observer == body.Filters.Observer {
			seen = append(seen, x)
		}
	}
	slices.Reverse(seen)
	switch {
	case r.Method == "DELETE" && path == "":
		f.gone, f.facts, f.sessions = append(f.gone, parts[1]), nil, map[string]string{}
	case r.Method == "DELETE" && parts[2] == "conclusions":
		f.facts = slices.DeleteFunc(f.facts, func(x fakeFact) bool { return x.ID == parts[3] })
	case r.Method == "DELETE" && parts[2] == "sessions":
		delete(f.sessions, parts[3])
		f.facts = slices.DeleteFunc(f.facts, func(x fakeFact) bool { return x.Session == parts[3] })
	case path == "sessions":
		f.sessions[body.ID] = body.Configuration.Reasoning.Instructions
	case path == "sessions/list":
		items := []map[string]string{}
		for id := range f.sessions {
			items = append(items, map[string]string{"id": id})
		}
		out = map[string]any{"items": items, "pages": 1}
	case strings.HasSuffix(path, "/messages"):
		for _, m := range body.Messages {
			f.said = append(f.said, m.Content)
		}
	case path == "conclusions/list":
		out = map[string]any{"items": seen, "total": len(seen)}
	case path == "conclusions/query":
		out = seen[:min(len(seen), body.TopK)]
	case path == "conclusions":
		for _, c := range body.Conclusions {
			f.add(c.Observer, "", c.Content)
		}
	}
	writeJSON(w, 200, out)
}

func learningServer(t *testing.T, f *fakeHoncho, b backend) *server {
	t.Helper()
	dir := t.TempDir()
	s := chatServer(t, dir, b)
	s.agents.owner.info.Name = "Sam"
	if err := s.agents.learned.open(f.URL, dir, dir); err != nil {
		t.Fatal(err)
	}
	return s
}

func quietly(answer string) scripted {
	return func(_ context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		emit(answer)
		return evDone
	}
}

// prompted is a question of Honcho's about a chat.
func prompted(l *learnedMemory, agent, chat string, said ...string) string {
	return "Rules.\n" + learnedMark(peerOf(agent), chat) + "\n" + learnedInstructions + "\nTarget peer:\n" + l.saved.Workspace + "\n<messages>\n" + strings.Join(said, "\n") + "\n</messages>"
}

func askBridge(l *learnedMemory, key, prompt string) *httptest.ResponseRecorder {
	body, _ := json.Marshal(map[string]any{"messages": []map[string]string{{"role": "user", "content": prompt}}})
	r := httptest.NewRequest("POST", "/v1/chat/completions", strings.NewReader(string(body)))
	r.Header.Set("Authorization", "Bearer "+key)
	w := httptest.NewRecorder()
	l.serveBridge(w, r)
	return w
}

func TestOnlyTheOwnersPrivateWordsAreLearned(t *testing.T) {
	yes := savedTurn{queuedMessage: queuedMessage{Text: "I drink tea every morning."}}
	for name, change := range map[string]func(*chatRecord, *savedTurn){
		"a guest":               func(_ *chatRecord, t *savedTurn) { t.Access = accessGuest },
		"a group":               func(r *chatRecord, _ *savedTurn) { r.Shared = true },
		"another agent":         func(_ *chatRecord, t *savedTurn) { t.From = "Paper" },
		"a routine":             func(r *chatRecord, _ *savedTurn) { r.Source = "routine" },
		"an agent's job":        func(r *chatRecord, _ *savedTurn) { r.Source = chatSourceAgent },
		"what Azaris asked":     func(_ *chatRecord, t *savedTurn) { t.Greeting = true },
		"a goal's own turn":     func(_ *chatRecord, t *savedTurn) { t.GoalTurn = true },
		"a command":             func(_ *chatRecord, t *savedTurn) { t.Text = "/usage of today" },
		"nothing worth a model": func(_ *chatRecord, t *savedTurn) { t.Text = " ok " },
	} {
		rec, turn := &chatRecord{}, yes
		if !learnable(rec, turn) {
			t.Fatal("the owner's words are not learned from")
		}
		if change(rec, &turn); learnable(rec, turn) {
			t.Errorf("%s is learned from", name)
		}
	}
}

func TestAChatIsLearnedFrom(t *testing.T) {
	f := newFakeHoncho(t)
	s := learningServer(t, f, quietly(`Here: {"explicit": [{"content": " Tea  it is "}, {"content": ""}]}`))
	l, me := s.agents.learned, peerOf(s.id)
	owner := l.saved.Workspace
	chat := newUUID()
	if _, err := s.chats.send(&outgoing{chat: chat, queuedMessage: queuedMessage{ID: newUUID(), Text: "I drink tea. Call me Captain.", At: nowMs()}}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the turn", func() bool { l.mu.Lock(); defer l.mu.Unlock(); return len(l.saved.Heard) == 1 })

	// Honcho is away, and the turn waits, also over a restart.
	f.down = true
	if wait := l.step(t.Context()); wait != time.Minute || l.saved.Heard[0].Sent != 0 {
		t.Fatal(wait, l.saved.Heard)
	}
	raw, _ := os.ReadFile(l.path)
	if !strings.Contains(string(raw), "Captain") {
		t.Fatal(string(raw))
	}
	f.down = false
	l.step(t.Context())
	session := me[len("agent-"):] + "_" + chat
	if len(f.said) != 2 || !strings.HasPrefix(f.sessions[session], learnedMark(me, chat)) || l.saved.Heard[0].Sent == 0 {
		t.Fatal(f.said, f.sessions, l.saved.Heard)
	}
	l.step(t.Context())
	if len(f.said) != 2 {
		t.Fatal("sent twice")
	}

	// Honcho asks for the facts.
	prompt := prompted(l, s.id, chat, "I drink tea. Call me Captain.")
	key := memorySecret(l.key, "bridge")
	if w := askBridge(l, "wrong", prompt); w.Code != 401 {
		t.Fatal(w.Code)
	}
	if w := askBridge(l, key, strings.ReplaceAll(prompt, me, "agent-000000000000")); w.Code != 400 {
		t.Fatal("a chat of nobody's was read", w.Code)
	}
	w := askBridge(l, key, prompt)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `{\"explicit\":[{\"content\":\"Tea it is\"}]}`) {
		t.Fatal(w.Code, w.Body)
	}
	if len(l.saved.Heard) != 0 {
		t.Fatal("still waits", l.saved.Heard)
	}

	// It saves each in both views; one stays.
	for _, view := range []string{owner, me} {
		f.learn(view, session, owner+" drinks tea")
		f.learn(view, session, owner+" wants "+me+" to call them Captain")
	}
	l.untidy[s.id] = time.Now()
	l.step(t.Context())
	if got := f.contents(owner); !slices.Equal(got, []string{owner + " drinks tea"}) {
		t.Fatal(got)
	}
	if got := f.contents(me); !slices.Equal(got, []string{owner + " wants " + me + " to call them Captain"}) {
		t.Fatal(got)
	}
	got := l.recall(t.Context(), s.id, "tea?")
	if !slices.Equal(got.You, []string{"Sam wants you to call them Captain (2026-12-01)"}) || !slices.Equal(got.Owner, []string{"Sam drinks tea (2026-12-01)"}) {
		t.Fatal(got)
	}
	// Another agent has the one.
	if got := l.recall(t.Context(), "0123456789abcdef0123456789abcdef", "tea?"); len(got.You) != 0 || len(got.Owner) != 1 {
		t.Fatal(got)
	}

	// The chat goes, with Honcho's copy of it. The facts stay.
	l.chatGone(s.id, chat)
	l.step(t.Context())
	if len(f.sessions) != 0 || len(f.contents(owner)) != 1 || len(f.contents(me)) != 1 {
		t.Fatal(f.sessions, f.facts)
	}
	l.agentGone(s.id)
	l.step(t.Context())
	if len(f.contents(owner)) != 1 || len(f.contents(me)) != 0 || len(l.saved.Gone) != 0 {
		t.Fatal(f.facts, l.saved.Gone)
	}
}

func TestAModelThatDoesNotAnswerIsAskedLater(t *testing.T) {
	f := newFakeHoncho(t)
	end, answer := appError("usage_limit", "Your plan is used up."), ""
	s := learningServer(t, f, scripted(func(_ context.Context, _, _ string, _ *activityStream, emit func(string) error) event {
		emit(answer)
		return end
	}))
	l := s.agents.learned
	key := memorySecret(l.key, "bridge")
	l.hear(heardTurn{Agent: s.id, Chat: "c1", At: nowMs(), Said: "I drink tea."})
	l.step(t.Context())
	prompt := prompted(l, s.id, "c1", "I drink tea.")
	if w := askBridge(l, key, prompt); w.Code != 400 {
		t.Fatal(w.Code)
	}
	l.step(t.Context())
	if l.saved.Heard[0].Sent != 0 || l.saved.Heard[0].Tries != 0 || len(f.said) != 1 {
		t.Fatal("asked again at once", l.saved.Heard)
	}
	// Later the plan works, but the model says something else, three times.
	end, answer = evDone, "I would love some tea!"
	for i := range heardTries {
		l.rest[s.id] = time.Time{}
		l.step(t.Context())
		if len(f.said) != 2+i {
			t.Fatal(i, f.said)
		}
		askBridge(l, key, prompt)
	}
	if l.step(t.Context()); len(l.saved.Heard) != 0 {
		t.Fatal("tried for ever", l.saved.Heard)
	}
}

func TestManyFactsAreSearched(t *testing.T) {
	f := newFakeHoncho(t)
	s := learningServer(t, f, quietly(""))
	l := s.agents.learned
	for i := range 60 {
		f.learn(l.saved.Workspace, "", fmt.Sprintf("%s fact %d", l.saved.Workspace, i))
	}
	if got := l.recall(t.Context(), s.id, "which"); len(got.Owner) != factsFound {
		t.Fatal(len(got.Owner))
	}
	f.mu.Lock()
	f.down = true
	f.mu.Unlock()
	if got := l.recall(t.Context(), s.id, "which"); len(got.Owner) != factsFound || got.Owner[0] != "Sam fact 59 (2026-12-01)" {
		t.Fatal("the newest are not there when the search is away", got)
	}
}

func TestTheOwnerDecidesWhatIsKept(t *testing.T) {
	f := newFakeHoncho(t)
	s := learningServer(t, f, quietly(""))
	l, me := s.agents.learned, peerOf(s.id)
	s.workspace = &workspace{}
	f.learn(l.saved.Workspace, "", l.saved.Workspace+" owns a bakery")
	if text, failed := useTool(t, s, "save_to_long_term_memory", map[string]any{"fact": "Keep replies short.", "for": "only me"}); failed {
		t.Fatal(text)
	}
	read := func() (v learnedView) {
		w := httptest.NewRecorder()
		l.serve(s, w, httptest.NewRequest("GET", "/api/local-memory", nil))
		json.Unmarshal(w.Body.Bytes(), &v)
		return v
	}
	post := func(body string) int {
		w := httptest.NewRecorder()
		l.serve(s, w, httptest.NewRequest("POST", "/api/local-memory", strings.NewReader(body)))
		return w.Code
	}
	v := read()
	if len(v.Items) != 2 || v.Items[0].Content != "Keep replies short." || v.Items[0].Scope != "agent" || v.Items[1].Content != "Sam owns a bakery" || v.Items[1].Scope != "shared" || !v.On || v.Away {
		t.Fatalf("%+v", v)
	}
	if got := l.recall(t.Context(), s.id, "x"); !slices.Equal(got.You, []string{"Keep replies short. (2026-12-01)"}) {
		t.Fatal(got)
	}
	if post(`{"forget":"`+v.Items[0].ID+`"}`) != 200 || len(read().Items) != 1 || len(f.contents(me)) != 0 {
		t.Fatal(f.facts)
	}
	for _, bad := range []string{`{}`, `{"forget":"../x"}`, `no`} {
		if post(bad) != 400 {
			t.Error(bad)
		}
	}
	if post(`{"on":false}`) != 200 || read().On {
		t.Fatal("still on")
	}
	l.hear(heardTurn{Agent: s.id, Chat: "c", At: nowMs(), Said: "A secret plan."})
	if got := l.recall(t.Context(), s.id, "x"); len(l.saved.Heard) != 0 || len(got.Owner) != 0 {
		t.Fatal("learned or recalled while off", l.saved.Heard, got)
	}
	if text, failed := useTool(t, s, "search_long_term_memory", map[string]any{"query": "bakery"}); !failed || !strings.Contains(text, "turned learning off") {
		t.Fatal(text)
	}
	post(`{"on":true}`)
	// Clearing counts at once, also while Honcho is away.
	before := l.saved.Workspace
	f.mu.Lock()
	f.sessions[me[len("agent-"):]+"_"+newUUID()] = ""
	f.down = true
	f.mu.Unlock()
	if post(`{"clear":true}`) != 200 || l.saved.Workspace == before || len(read().Items) != 0 || !read().Away {
		t.Fatal(read())
	}
	f.mu.Lock()
	f.down = false
	f.mu.Unlock()
	l.step(t.Context())
	if len(f.sessions) != 0 || !slices.Equal(f.gone, []string{before}) || len(l.saved.Old) != 0 {
		t.Fatal(f.gone, l.saved.Old)
	}
}

func TestLearnedToolsNeedTheMemory(t *testing.T) {
	names := func(s *server) (out []string) {
		for _, tool := range (azarisTools{s, agentTools}).list() {
			out = append(out, tool.(agentTool).Name)
		}
		return out
	}
	without := names(chatServer(t, t.TempDir(), quietly("")))
	with := names(learningServer(t, newFakeHoncho(t), quietly("")))
	if len(with) != len(without)+3 || slices.Contains(with, recallTool) || slices.Contains(without, "search_long_term_memory") {
		t.Fatal(without, with)
	}
}

func TestReadFacts(t *testing.T) {
	for reply, want := range map[string]int{
		`{"explicit": []}`: 0, "```json\n{\"explicit\":[{\"content\":\"a\"},{\"content\":\"b\"}]}\n```": 2,
		`{"explicit":[{"content":"` + strings.Repeat("x", factLimit+1) + `"}]}`: 0,
		`{"facts":[]}`: -1, `Sure!`: -1, `} {`: -1, `{"explicit":"none"}`: -1,
	} {
		facts, ok := readFacts(reply)
		if ok != (want >= 0) || ok && len(facts) != want {
			t.Errorf("%.40s: %v %v", reply, facts, ok)
		}
	}
}

func TestMemoryKeyIsShared(t *testing.T) {
	dir := t.TempDir()
	key, err := memoryKey(dir)
	again, _ := memoryKey(dir)
	info, _ := os.Stat(filepath.Join(dir, "key"))
	if err != nil || key != again || info.Mode().Perm() != 0o600 {
		t.Fatal(key, again, err)
	}
	out, err := exec.Command("python3", "-B", "-c", "import sys; sys.path.insert(0, '../memory'); import run; print(run.secret('"+key+"', 'honcho'))").Output()
	if err != nil {
		t.Skip("no python3")
	}
	if strings.TrimSpace(string(out)) != memorySecret(key, "honcho") {
		t.Fatal("the container derives another secret")
	}
}
