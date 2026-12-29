package hostipc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"strconv"
	"sync"
)

// Client is a hostipc caller for tests. The app has its own TypeScript client
// with the same wire format.
type Client struct {
	conn net.Conn

	mu      sync.Mutex
	seq     int
	pending map[string]chan frame
	closed  *Error
	gone    chan struct{} // closed when the connection is
}

// frame is an event (Event set) or the final response for one call.
type frame struct {
	Event json.RawMessage
	Resp  *response
}

// Dial connects to the daemon socket.
func Dial(ctx context.Context, path string) (*Client, error) {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "unix", path)
	if err != nil {
		return nil, err
	}
	c := &Client{conn: conn, pending: map[string]chan frame{}, gone: make(chan struct{})}
	go c.readLoop()
	return c, nil
}

// Close closes the connection; in-flight and later calls fail with
// CodeUnavailable.
func (c *Client) Close() error { return c.conn.Close() }

// Call sends one request and decodes the result into out (if non-nil).
// A daemon-side failure comes back as *Error.
func (c *Client) Call(ctx context.Context, verb string, args any, out any) error {
	return c.CallStream(ctx, verb, args, nil, out)
}

// CallStream is Call for a streaming verb: onEvent gets each event, in order,
// before the result is decoded into out. An onEvent error abandons the call.
func (c *Client) CallStream(ctx context.Context, verb string, args any, onEvent func(json.RawMessage) error, out any) error {
	var raw json.RawMessage
	if args != nil {
		b, err := json.Marshal(args)
		if err != nil {
			return err
		}
		raw = b
	}
	ch := make(chan frame, 64)
	c.mu.Lock()
	if c.closed != nil {
		err := c.closed
		c.mu.Unlock()
		return err
	}
	c.seq++
	id := strconv.Itoa(c.seq)
	c.pending[id] = ch
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
	}()

	b, err := json.Marshal(request{ID: id, Verb: verb, Args: raw})
	if err != nil {
		return err
	}
	// A failed write (the daemon refused us and hung up first) isn't the
	// answer: the read loop delivers the real reason to this pending call.
	_, _ = c.conn.Write(append(b, '\n'))
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-c.gone:
			// Drain what arrived before the close, then report it.
			select {
			case f := <-ch:
				if f.Resp != nil && !f.Resp.OK && f.Resp.Error != nil {
					return f.Resp.Error
				}
			default:
			}
			c.mu.Lock()
			err := c.closed
			c.mu.Unlock()
			return err
		case f := <-ch:
			if f.Resp == nil {
				if onEvent != nil {
					if err := onEvent(f.Event); err != nil {
						return err
					}
				}
				continue
			}
			r := *f.Resp
			if !r.OK {
				if r.Error == nil {
					return Errorf(CodeInternal, "The daemon answered without a result.")
				}
				return r.Error
			}
			if out == nil {
				return nil
			}
			b, err := json.Marshal(r.Result)
			if err != nil {
				return err
			}
			return json.Unmarshal(b, out)
		}
	}
}

func (c *Client) readLoop() {
	sc := bufio.NewScanner(c.conn)
	sc.Buffer(make([]byte, 0, 64<<10), MaxFrame)
	var fail *Error
	for sc.Scan() {
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 {
			continue
		}
		var raw struct {
			ID     string          `json:"id"`
			OK     bool            `json:"ok"`
			Result json.RawMessage `json:"result"`
			Error  *Error          `json:"error"`
			Event  json.RawMessage `json:"event"`
		}
		if err := json.Unmarshal(line, &raw); err != nil {
			continue
		}
		if raw.ID == "" {
			// Connection-level refusal (verification failed): fail everything.
			fail = raw.Error
			break
		}
		f := frame{Event: raw.Event}
		if raw.Event == nil {
			f.Resp = &response{ID: raw.ID, OK: raw.OK, Result: raw.Result, Error: raw.Error}
		}
		c.mu.Lock()
		ch := c.pending[raw.ID]
		c.mu.Unlock()
		if ch != nil {
			ch <- f
		}
	}
	if fail == nil {
		fail = &Error{Code: CodeUnavailable, Message: "The connection to the Azaris daemon closed."}
	}
	c.mu.Lock()
	c.closed = fail
	for id, ch := range c.pending {
		select {
		case ch <- frame{Resp: &response{ID: id, Error: fail}}:
		default:
			// The caller's buffer is full of events it hasn't read; it will
			// see the closed client on its next call.
		}
		delete(c.pending, id)
	}
	c.mu.Unlock()
	close(c.gone)
	_ = c.conn.Close()
}
