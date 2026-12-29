package hostipc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"sync"
)

// Verifier identifies the process on the other end of a freshly accepted
// connection. It must use kernel-provided identity (audit token), never
// anything the peer sends.
type Verifier interface {
	Verify(conn *net.UnixConn) (Peer, error)
}

// Handler runs one verb. args is the raw "args" object (may be nil).
// Return an *Error for an expected failure. ctx lasts as long as the
// caller's connection, so a verb can hold something for exactly that long.
type Handler func(ctx context.Context, peer Peer, args json.RawMessage) (any, error)

// StreamHandler runs a streaming verb: emit sends one event frame to the
// caller (in order, before the final response); an emit error means the
// caller is gone and the handler should stop.
type StreamHandler func(ctx context.Context, peer Peer, args json.RawMessage, emit func(event any) error) (any, error)

// Verb is one entry in the daemon's fixed verb list: Handle, or Stream for a
// verb that sends events before its result.
type Verb struct {
	MinRole Role
	Handle  Handler
	Stream  StreamHandler
}

// Server serves the verb list on a Unix listener.
type Server struct {
	Verifier Verifier
	Verbs    map[string]Verb
	// Build is reported by hello.
	Build string
	// Logf logs connection-level events (never args or results).
	Logf func(format string, args ...any)
}

// Serve accepts until ctx is done or the listener fails.
func (s *Server) Serve(ctx context.Context, ln *net.UnixListener) error {
	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		conn, err := ln.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return err
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.serveConn(ctx, conn)
		}()
	}
}

func (s *Server) logf(format string, args ...any) {
	if s.Logf != nil {
		s.Logf(format, args...)
	}
}

func (s *Server) serveConn(ctx context.Context, conn *net.UnixConn) {
	defer conn.Close()
	peer, err := s.Verifier.Verify(conn)
	if err != nil || peer.Role == RoleNone {
		s.logf("hostipc: refused a caller: %v", err)
		w := &frameWriter{conn: conn}
		w.write(response{OK: false, Error: &Error{Code: CodeForbidden, Message: "This program isn't allowed to talk to the Azaris daemon."}})
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		<-ctx.Done()
		_ = conn.Close()
	}()

	w := &frameWriter{conn: conn}
	sem := make(chan struct{}, MaxInflight)
	var wg sync.WaitGroup
	defer wg.Wait()

	sc := bufio.NewScanner(conn)
	sc.Buffer(make([]byte, 0, 64<<10), MaxFrame)
	for sc.Scan() {
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 {
			continue
		}
		var req request
		if err := strictUnmarshal(line, &req); err != nil || req.ID == "" || len(req.ID) > 64 || req.Verb == "" {
			// Without a usable id the client can't match an answer; drop it.
			w.write(response{ID: req.ID, Error: Errorf(CodeInvalid, "Malformed request.")})
			if req.ID == "" {
				return
			}
			continue
		}
		select {
		case sem <- struct{}{}:
		default:
			w.write(response{ID: req.ID, Error: Errorf(CodeBusy, "Too many requests at once.")})
			continue
		}
		wg.Add(1)
		go func(req request) {
			defer wg.Done()
			defer func() { <-sem }()
			w.write(s.dispatch(ctx, peer, req, w))
		}(req)
	}
	if err := sc.Err(); err != nil && ctx.Err() == nil {
		s.logf("hostipc: connection from pid %d closed: %v", peer.PID, err)
	}
}

func (s *Server) dispatch(ctx context.Context, peer Peer, req request, w *frameWriter) (resp response) {
	resp.ID = req.ID
	defer func() {
		if r := recover(); r != nil {
			s.logf("hostipc: verb %q panicked: %v", req.Verb, r)
			resp = response{ID: req.ID, Error: AsError(nil)}
		}
	}()
	if req.Verb == "hello" {
		return response{ID: req.ID, OK: true, Result: HelloResult{Protocol: ProtocolVersion, Build: s.Build, Role: peer.Role.String()}}
	}
	v, ok := s.Verbs[req.Verb]
	if !ok {
		return response{ID: req.ID, Error: Errorf(CodeUnknownVerb, "This version of the Azaris daemon doesn't know %q.", req.Verb)}
	}
	if peer.Role < v.MinRole {
		return response{ID: req.ID, Error: Errorf(CodeForbidden, "Only an administrator of this Mac can do that.")}
	}
	var result any
	var err error
	if v.Stream != nil {
		result, err = v.Stream(ctx, peer, req.Args, func(event any) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return w.writeEvent(eventFrame{ID: req.ID, Event: event})
		})
	} else {
		result, err = v.Handle(ctx, peer, req.Args)
	}
	if err != nil {
		return response{ID: req.ID, Error: AsError(err)}
	}
	return response{ID: req.ID, OK: true, Result: result}
}

// strictUnmarshal rejects unknown fields and trailing data.
func strictUnmarshal(b []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	if dec.More() {
		return errors.New("trailing data")
	}
	return nil
}

type frameWriter struct {
	mu   sync.Mutex
	conn net.Conn
}

func (w *frameWriter) writeEvent(e eventFrame) error {
	b, err := json.Marshal(e)
	if err != nil {
		return err
	}
	if len(b)+1 > MaxFrame {
		return Errorf(CodeInternal, "An event was too large to send.")
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	_, err = w.conn.Write(append(b, '\n'))
	return err
}

func (w *frameWriter) write(r response) {
	b, err := json.Marshal(r)
	if err != nil || len(b)+1 > MaxFrame {
		b, _ = json.Marshal(response{ID: r.ID, Error: Errorf(CodeInternal, "The answer was too large to send.")})
	}
	b = append(b, '\n')
	w.mu.Lock()
	defer w.mu.Unlock()
	_, _ = w.conn.Write(b)
}
