package hosttunnel

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"time"

	"github.com/hashicorp/yamux"
)

// Azaris Cloud's side of the tunnel, for these tests: open a stream, name what
// it is for, read the Mac's answer.

func open(ctx context.Context, session *yamux.Session, hdr Header) (net.Conn, error) {
	stream, err := session.OpenStream()
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(headerTimeout)
	if dl, ok := ctx.Deadline(); ok && dl.Before(deadline) {
		deadline = dl
	}
	_ = stream.SetDeadline(deadline)
	line, _ := json.Marshal(hdr)
	if _, err := stream.Write(append(line, '\n')); err != nil {
		stream.Close()
		return nil, err
	}
	br := bufio.NewReaderSize(stream, maxLine)
	answer, err := readLine(br)
	if err != nil {
		stream.Close()
		return nil, err
	}
	var r Reply
	if err := json.Unmarshal(answer, &r); err != nil {
		stream.Close()
		return nil, err
	}
	if !r.OK {
		stream.Close()
		if strings.Contains(r.Error, ErrAgentNotHere.Error()) {
			return nil, ErrAgentNotHere
		}
		return nil, fmt.Errorf("mac refused the stream: %s", r.Error)
	}
	_ = stream.SetDeadline(time.Time{})
	return &bufferedConn{Conn: stream, r: br}, nil
}

// call sends one control or exec request and decodes the answer into resp.
func call(conn net.Conn, req, resp any) error {
	defer conn.Close()
	return errors.Join(json.NewEncoder(conn).Encode(req), json.NewDecoder(conn).Decode(resp))
}

// bufferedConn is a conn whose first bytes were read into r.
type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) { return c.r.Read(p) }

// join copies between two connections until either closes.
func join(a, b net.Conn) {
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(a, b); done <- struct{}{} }()
	go func() { _, _ = io.Copy(b, a); done <- struct{}{} }()
	<-done
}
