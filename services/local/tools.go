package main

// Azaris' own tools for an agent: its routines, Updates, Review, chats and
// the owner's other agents. Each tool registers itself from its own file with
// addTool, and keeps its data behind a small interface.
//
// An agent reaches them over a Unix socket that only its own user can open.
// Hermes starts `azaris agent-tools`, which passes MCP messages between its
// stdin and that socket. Nothing listens on a port, and the commands an agent
// runs are on another computer, so they can't reach the socket at all.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
)

const (
	toolServer     = "azaris" // what Hermes calls it: mcp__azaris__post_update
	toolLineLimit  = 4 << 20
	toolCallsAtOne = 16
)

type agentTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	run         func(ctx context.Context, s *server, args json.RawMessage) (any, error)
	hidden      bool               // for the agent's program, not its model
	offered     func(*server) bool // nil: always
}

var agentTools = map[string]agentTool{}

// addTool registers a tool. T is a struct of its arguments: the json tag
// names one, doc describes it, enum lists its values, and omitempty makes it
// optional. An error made with plainError is shown to the agent as it is.
func addTool[T any](name, description string, run func(ctx context.Context, s *server, args T) (any, error)) {
	if _, taken := agentTools[name]; taken {
		panic("two tools are called " + name)
	}
	agentTools[name] = newTool(name, description, run)
}

func newTool[T any](name, description string, run func(ctx context.Context, s *server, args T) (any, error)) agentTool {
	return agentTool{name, description, schemaOf(reflect.TypeFor[T]()), func(ctx context.Context, s *server, raw json.RawMessage) (any, error) {
		var args T
		if len(raw) > 0 && json.Unmarshal(raw, &args) != nil {
			return nil, plainError("These arguments don't fit the tool. Check their names and types.")
		}
		return run(ctx, s, args)
	}, false, nil}
}

func schemaOf(t reflect.Type) map[string]any {
	switch t.Kind() {
	case reflect.Pointer:
		return schemaOf(t.Elem())
	case reflect.String:
		return map[string]any{"type": "string"}
	case reflect.Bool:
		return map[string]any{"type": "boolean"}
	case reflect.Int, reflect.Int64:
		return map[string]any{"type": "integer"}
	case reflect.Slice:
		return map[string]any{"type": "array", "items": schemaOf(t.Elem())}
	case reflect.Struct:
	default:
		panic("no schema for " + t.String())
	}
	fields, required := map[string]any{}, []string{}
	for _, f := range reflect.VisibleFields(t) {
		name, rest, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name == "" || f.Anonymous {
			continue
		}
		field := schemaOf(f.Type)
		if doc := f.Tag.Get("doc"); doc != "" {
			field["description"] = doc
		}
		if values := f.Tag.Get("enum"); values != "" {
			field["enum"] = strings.Split(values, "|")
		}
		if fields[name] = field; rest != "omitempty" {
			required = append(required, name)
		}
	}
	return map[string]any{"type": "object", "properties": fields, "required": required}
}

// inChat is part of the arguments of a tool that acts in a conversation.
type inChat struct {
	ChatID string `json:"chat_id,omitempty" doc:"The ID of the chat you are answering in, from your instructions."`
}

// --- the socket ---

// toolSet is what one socket offers: Azaris' own tools, or the owner's apps.
type toolSet interface {
	name() string
	list() []any
	// use answers a call. ok is false when there is no such tool.
	use(ctx context.Context, name string, args json.RawMessage) (result any, ok bool)
	// watch calls fn whenever the list has changed.
	watch(fn func()) (stop func())
}

type azarisTools struct {
	s     *server
	tools map[string]agentTool
}

func (t azarisTools) name() string        { return toolServer }
func (t azarisTools) watch(func()) func() { return func() {} }
func (t azarisTools) list() []any {
	list := make([]any, 0, len(t.tools))
	for _, name := range slices.Sorted(maps.Keys(t.tools)) {
		if tool := t.tools[name]; !tool.hidden && (tool.offered == nil || tool.offered(t.s)) {
			list = append(list, tool)
		}
	}
	return list
}

func (t azarisTools) use(ctx context.Context, name string, args json.RawMessage) (any, bool) {
	tool, ok := t.tools[name]
	if !ok {
		return nil, false
	}
	text, failed := t.s.useTool(ctx, tool, args)
	if failed {
		// Not isError: Hermes pauses all of these tools for a minute after
		// three such answers in a row.
		text = "Not done: " + text
	}
	return textResult(text), true
}

func toolSocket(u *agentUser, set string) string {
	return filepath.Join(agentRunDir, "tools", u.name()+"-"+set+".sock")
}

// serveTools opens a socket for the agent. It returns "" when the agent has
// no user of its own, which would leave the socket open to every agent.
func (s *server) serveTools(ctx context.Context, set toolSet) (string, error) {
	if s.user == nil {
		return "", nil
	}
	path := toolSocket(s.user, set.name())
	for _, dir := range []string{agentRunDir, filepath.Dir(path)} {
		if err := ownFolder(dir, 0, 0o711); err != nil {
			return "", err
		}
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return "", err
	}
	if err := errors.Join(os.Chmod(path, 0o600), os.Lchown(path, s.user.id(), s.user.id())); err != nil {
		l.Close()
		return "", err
	}
	context.AfterFunc(ctx, func() { l.Close() })
	go func() {
		for {
			conn, err := l.AcceptUnix()
			if err != nil {
				return
			}
			if peerUser(conn) != s.user.id() {
				conn.Close()
				continue
			}
			go func() {
				defer conn.Close()
				defer context.AfterFunc(ctx, func() { conn.Close() })()
				speakMCP(ctx, set, conn, conn)
			}()
		}
	}()
	return path, nil
}

// toolEntry is what Hermes needs to start the bridge.
func toolEntry(socket string, more ...string) map[string]any {
	return map[string]any{"command": "/usr/local/bin/azaris", "args": append([]string{"agent-tools", socket}, more...),
		"timeout": promptTimeout + int(appCallTime.Seconds()) + 60}
}

func init() {
	subcommands["agent-tools"] = func(args []string) error {
		if len(args) != 1 && (len(args) != 2 || toolsFor[args[1]] == "") {
			return errors.New("usage: azaris agent-tools <socket> [customers|guests]")
		}
		conn, err := net.Dial("unix", args[0])
		if err != nil {
			return err
		}
		if len(args) == 2 {
			fmt.Fprintf(conn, "{\"method\":%q}\n", toolsFor[args[1]])
		}
		go func() {
			io.Copy(conn, os.Stdin)
			conn.(*net.UnixConn).CloseWrite()
		}()
		_, err = io.Copy(os.Stdout, conn)
		return err
	}
}

// openToolStores opens what the tools keep in dir, or in memory without one.
func (s *server) openToolStores(dir string) (err error) {
	file := func(name string) string {
		if dir == "" {
			return ""
		}
		return filepath.Join(dir, name)
	}
	if s.updates, err = openUpdates(file("updates.json")); err != nil {
		return fmt.Errorf("updates: %w", err)
	}
	if s.review, err = openReview(file("review.json")); err != nil {
		return fmt.Errorf("review: %w", err)
	}
	return nil
}

// --- the protocol ---

// The first line of a connection that only offers what other people's turns
// may use.
const (
	customersOnly = "azaris/customers"
	guestsOnly    = "azaris/guests"
)

var toolsFor = map[string]string{"customers": customersOnly, "guests": guestsOnly}

type mcpMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type mcpReply struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *mcpError       `json:"error,omitempty"`
}

type mcpError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func speakMCP(ctx context.Context, set toolSet, in io.Reader, out io.Writer) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var mu sync.Mutex // guards out and calls
	calls := map[string]context.CancelFunc{}
	var running sync.WaitGroup
	defer running.Wait()
	defer cancel()
	write := func(raw []byte) {
		mu.Lock()
		defer mu.Unlock()
		out.Write(append(raw, '\n'))
	}
	send := func(id json.RawMessage, result any, problem *mcpError) {
		raw, err := json.Marshal(mcpReply{"2.0", id, result, problem})
		if err != nil {
			raw, _ = json.Marshal(mcpReply{"2.0", id, nil, &mcpError{-32603, "The result could not be sent."}})
		}
		write(raw)
	}
	// Hermes asks for the list again, so a change counts from the next message.
	changes := make(chan struct{}, 1)
	defer set.watch(func() {
		select {
		case changes <- struct{}{}:
		default:
		}
	})()
	running.Go(func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-changes:
				write([]byte(`{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}`))
			}
		}
	})
	slots := make(chan struct{}, toolCallsAtOne)
	reader := bufio.NewReaderSize(in, 64<<10)
	for {
		line, err := readLine(reader, toolLineLimit)
		if err != nil {
			return
		}
		var m mcpMessage
		if json.Unmarshal(line, &m) != nil {
			continue
		}
		if m.ID == nil {
			if own, ok := set.(azarisTools); ok && m.Method == customersOnly {
				own.tools = customerTools
				set = own
			}
			if apps, ok := set.(appTools); ok && m.Method == guestsOnly {
				apps.guests = true
				set = apps
			}
			if m.Method == "notifications/cancelled" {
				var p struct {
					RequestID json.RawMessage `json:"requestId"`
				}
				json.Unmarshal(m.Params, &p)
				mu.Lock()
				if stop := calls[string(p.RequestID)]; stop != nil {
					stop()
				}
				mu.Unlock()
			}
			continue
		}
		switch m.Method {
		case "initialize":
			var p struct {
				ProtocolVersion string `json:"protocolVersion"`
			}
			json.Unmarshal(m.Params, &p)
			send(m.ID, map[string]any{"protocolVersion": p.ProtocolVersion, "capabilities": map[string]any{"tools": map[string]any{"listChanged": true}},
				"serverInfo": map[string]string{"name": set.name(), "version": version}}, nil)
		case "ping":
			send(m.ID, map[string]any{}, nil)
		case "tools/list":
			send(m.ID, map[string]any{"tools": set.list()}, nil)
		case "tools/call":
			var p struct {
				Name      string          `json:"name"`
				Arguments json.RawMessage `json:"arguments"`
			}
			if json.Unmarshal(m.Params, &p) != nil {
				send(m.ID, nil, &mcpError{-32602, "Unknown tool."})
				continue
			}
			call, stop := context.WithCancel(ctx)
			mu.Lock()
			calls[string(m.ID)] = stop
			mu.Unlock()
			slots <- struct{}{}
			running.Go(func() {
				defer func() {
					stop()
					mu.Lock()
					delete(calls, string(m.ID))
					mu.Unlock()
					<-slots
				}()
				result, ok := set.use(call, p.Name, p.Arguments)
				if !ok {
					send(m.ID, nil, &mcpError{-32602, "Unknown tool."})
					return
				}
				send(m.ID, result, nil)
			})
		default:
			send(m.ID, nil, &mcpError{-32601, "Unknown method."})
		}
	}
}

func (s *server) useTool(ctx context.Context, t agentTool, args json.RawMessage) (text string, failed bool) {
	defer func() {
		if p := recover(); p != nil {
			log.Printf("tools: %s failed: %v\n%s", t.Name, p, debug.Stack())
			text, failed = "This didn't work because of a problem in Azaris.", true
		}
	}()
	result, err := t.run(ctx, s, args)
	if err != nil {
		var plain plainError
		var schedule *scheduleError
		switch {
		case errors.As(err, &plain):
			return string(plain), true
		case errors.As(err, &schedule):
			return schedule.msg, true
		case errors.Is(err, errNoFile):
			return "This file doesn't exist. Check the path.", true
		case errors.Is(err, errComputerOff):
			return computerOffMessage, true
		}
		log.Printf("tools: %s: %T", t.Name, err)
		return "This didn't work because of a problem in Azaris.", true
	}
	if text, ok := result.(string); ok {
		return text, false
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return "The result could not be read.", true
	}
	return string(raw), false
}

// ownersOwn reports whether a call for this chat is part of an answer to the
// owner. When that can't be told, it is only if nobody else is answered now.
func (c *chats) ownersOwn(chat string) bool {
	if t, err := c.turnFor(chat); err == nil {
		return !outsider(t.saved.Access)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, t := range c.running {
		if outsider(t.saved.Access) {
			return false
		}
	}
	return true
}

// turnFor is the reply a tool call belongs to. Hermes doesn't say which, so
// the agent names the chat; one that forgets still gets the right one when
// only one reply is running.
func (c *chats) turnFor(chat string) (*turn, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if chat = strings.ToLower(strings.TrimSpace(chat)); chat != "" {
		if t := c.running[chat]; t != nil {
			return t, nil
		}
		return nil, plainError("You aren't answering in that chat right now. Use the chat ID from your instructions.")
	}
	if len(c.running) == 1 {
		for _, t := range c.running {
			return t, nil
		}
	}
	return nil, plainError("Pass chat_id: the ID of the chat you are answering in, from your instructions.")
}
