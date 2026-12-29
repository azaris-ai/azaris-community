// Package hosttunnel is the Mac's side of the tunnel between Azaris Cloud and
// the agents that run on a hosting Mac. It carries byte streams, not calls, so
// whatever Cloud speaks to an agent (HTTP, SSE, websockets) works unchanged
// against one that runs here.
//
//	Azaris Cloud
//	     │ one yamux stream per request, opened by Cloud
//	     ▼
//	azarisd (wss /v1/host-tunnel, yamux over the websocket)
//	     │ unix socket
//	     ▼
//	the agent's slot socket → its container's API
//
// Each stream starts with one JSON line from Cloud naming the agent and what
// it wants, and one JSON line back from the Mac (ok, or why not). Then:
//
//	target "port"     the agent container's TCP port (its API, file server,
//	                  terminal, speech worker…) as a raw byte stream
//	target "control"  one ControlRequest → one ControlResponse (install a
//	                  bundle, start, stop, remove, state)
//	target "exec"     one ExecRequest → one ExecResponse, run in the agent's
//	                  container
//	target "browser-view"
//	                  the owner's live view of Agent Chrome, served by the app
//	                  on the Mac's loopback (BrowserViewPort), as a raw byte
//	                  stream; no agent (one Agent Chrome per Mac). The request
//	                  head gets the app's key (BrowserViewKeyHeader)
//	target "mac-shell"
//	                  the web Terminal tab's shell, served by the app on the
//	                  Mac's loopback (MacShellPort): the platform's HTTP
//	                  request head gets the app's key (MacShellKeyHeader),
//	                  then a raw byte stream
//
// The Mac only ever serves agents it runs, the ports it publishes, and its
// one live view.
package hosttunnel

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/hashicorp/yamux"
)

// HandshakePrefix starts the message a Mac's daemon signs to open its
// tunnel; distinct from the app's own ("azaris-device-v1") so one
// signature can never be replayed as the other.
const HandshakePrefix = "azaris-host-v1\n"

// HandshakeMessage is what the daemon signs: host id, timestamp, nonce.
func HandshakeMessage(hostID, ts, nonce string) []byte {
	return []byte(HandshakePrefix + hostID + "\n" + ts + "\n" + nonce)
}

// Targets a stream can open.
const (
	TargetPort        = "port"
	TargetControl     = "control"
	TargetExec        = "exec"
	TargetBrowserView = "browser-view"
	// TargetMacShell is the web Terminal tab's shell on the Mac itself
	// (served by the app, MacShellPort), for an agent that runs there.
	TargetMacShell = "mac-shell"
)

// Agent Chrome on a hosting Mac: the app serves both on the Mac's
// loopback. Agents in the VM reach CDPPort through Lima's host address
// (MacHostAddr) and drive Chrome over CDP; the owner's live view (frames
// out, clicks and keys in) is BrowserViewPort, reached only through the
// tunnel's browser-view target.
const (
	CDPPort         = 39222
	BrowserViewPort = 39223
	// MacShellPort is the app's shell for the web Terminal tab, on
	// the Mac's loopback, reached only through the mac-shell target.
	MacShellPort = 39224
	// MacHostAddr is the Mac's loopback as the VM (and its containers) see
	// it: Lima's user-mode network gateway.
	MacHostAddr = "192.168.5.2"
)

// MuxPort is the port mux in a Mac agent's container: one published port
// that reaches the container's other ports. A main agent's hosted profiles answer
// on their own ports in its container there, as they do in the cloud. The
// Mac opens a stream to the mux with one line naming the port (MuxRequest);
// the mux answers MuxOK once it's connected to it, or closes.
const MuxPort = 8641

// The ports a mux reaches: the hosted profiles' API ports, from
// FirstProfilePort (the same as in the cloud) up.
const (
	FirstProfilePort = 8643
	MaxProfilePorts  = 64
)

// ProfilePort reports whether port is a hosted profile's API port.
func ProfilePort(port int) bool {
	return port >= FirstProfilePort && port < FirstProfilePort+MaxProfilePorts
}

// MuxRequest is the line that asks a mux for port.
func MuxRequest(port int) string { return "AZARIS-PORT " + strconv.Itoa(port) + "\n" }

// MuxOK is the mux's answer once it's connected.
const MuxOK = "OK"

// BrowserViewer is a Handler that also serves the live view: the address
// to dial for it on the Mac, and the key the app requires on every request
// ("" for an app that hasn't registered one: a version from before view.key,
// which asks for none).
type BrowserViewer interface {
	BrowserView() (network, addr, key string)
}

// MacSheller is a Handler that also serves the Terminal tab's shell on the
// Mac: the address to dial for it, and the key the app requires on every
// request ("" while the app hasn't registered one). Agents in the VM
// can reach that address too (MacHostAddr); the key is what they don't have.
type MacSheller interface {
	MacShell() (network, addr, key string)
}

// MacShellKeyHeader carries the app's key on the platform's shell requests.
// The Mac adds it; the platform never sends one.
const MacShellKeyHeader = "X-Azaris-Mac-Shell-Key"

// BrowserViewKeyHeader does the same on its live-view requests.
const BrowserViewKeyHeader = "X-Azaris-Live-View-Key"

// ValidMacShellKey is the shape of the app's key (32 random bytes,
// base64url): nothing that could break out of a header line.
func ValidMacShellKey(key string) bool {
	if len(key) < 32 || len(key) > 128 {
		return false
	}
	for _, c := range []byte(key) {
		if !('a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

// Header is the first line on every stream, Cloud → Mac.
type Header struct {
	AgentID string `json:"agent_id"`
	Target  string `json:"target"`
	// Port is the container port for TargetPort.
	Port int `json:"port,omitempty"`
}

// ControlRequest is one lifecycle operation on an agent.
type ControlRequest struct {
	Op string `json:"op"` // import | install | stage | start | stop | remove | state | health
	// Bundle is a hostbundle.Bundle as JSON, for install and for stage (kept
	// as the bundle the agent boots from next, with no restart; an azarisd
	// from before app version 0.2.19 refuses stage as an unknown op).
	Bundle json.RawMessage `json:"bundle,omitempty"`
	// Erase, for remove: move the agent's home to the VM's trash.
	Erase bool `json:"erase,omitempty"`
	// URL and SHA256, for import: a gzip tar of the agent's home (moving it
	// from the cloud) to unpack before its first start here.
	URL    string `json:"url,omitempty"`
	SHA256 string `json:"sha256,omitempty"`
}

// ControlResponse answers a ControlRequest.
type ControlResponse struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	// State, for state: started | stopped | missing.
	State string `json:"state,omitempty"`
	// Rev, for install: the bundle revision now running; for stage, the one
	// the agent boots from next.
	Rev string `json:"rev,omitempty"`
	// Health, for health (asked with no agent: the nil uuid): the Mac's disk
	// and the VM's. An azarisd from before app version 0.2.32 refuses health
	// as an unknown op.
	Health *HostHealth `json:"health,omitempty"`
}

// HostHealth is what fills up or runs out on a Mac that runs agents. Sizes
// are bytes; a zero total means not read.
type HostHealth struct {
	// MacDiskFree/Total: the Mac's volume the VM's disks live on (they are
	// sparse, so they grow into it). When it is full, the VM's disks fail
	// writes and every agent stops.
	MacDiskFree  uint64 `json:"mac_disk_free"`
	MacDiskTotal uint64 `json:"mac_disk_total"`
	// DataFree/Total: the VM's data disk (agent homes, bundles).
	DataFree  uint64 `json:"data_free"`
	DataTotal uint64 `json:"data_total"`
	// RootFree/Total: the VM's root disk (images).
	RootFree  uint64 `json:"root_free"`
	RootTotal uint64 `json:"root_total"`
	// MemAvailable/Total: the VM's memory.
	MemAvailable uint64 `json:"mem_available"`
	MemTotal     uint64 `json:"mem_total"`
	// GuestError: the VM couldn't be read ("Input/output error" = its disk
	// is failing writes; "" = read fine).
	GuestError string `json:"guest_error,omitempty"`
}

// ExecRequest is a command to run in the agent's container.
type ExecRequest struct {
	Command []string `json:"command"`
	Timeout int      `json:"timeout,omitempty"`
}

// ExecResponse is its outcome.
type ExecResponse struct {
	ExitCode int    `json:"exit_code"`
	StdOut   string `json:"stdout"`
	StdErr   string `json:"stderr"`
}

// Reply is the Mac's answer line.
type Reply struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// maxLine bounds a header or reply line.
const maxLine = 4096

// maxHead bounds the HTTP request head on a mac-shell stream.
const maxHead = 16 << 10

// headerTimeout bounds the header exchange; the stream itself has no deadline
// (an SSE run stream can last many minutes).
const headerTimeout = 15 * time.Second

// Config is yamux tuned for one long-lived tunnel per Mac over a home
// uplink: keepalives every 20 s (Cloud also pings the websocket), a write
// timeout so a dead uplink fails streams instead of hanging them, and a
// 1 MiB window so a file download doesn't crawl.
func Config() *yamux.Config {
	c := yamux.DefaultConfig()
	c.KeepAliveInterval = 20 * time.Second
	c.ConnectionWriteTimeout = 30 * time.Second
	c.StreamOpenTimeout = 30 * time.Second
	c.MaxStreamWindowSize = 1 << 20
	c.LogOutput = io.Discard
	return c
}

// ErrAgentNotHere is the Mac refusing a stream for an agent it doesn't run.
var ErrAgentNotHere = errors.New("that agent isn't on this Mac")

// Handler is the Mac's side of each target.
type Handler interface {
	// Socket is the Unix socket of agentID's container port on this Mac
	// (ErrAgentNotHere for an agent it doesn't run or a port it doesn't
	// publish). via is the port to ask for through the port mux that
	// socket reaches (MuxPort), 0 when the socket is the port itself.
	Socket(agentID string, port int) (sock string, via int, err error)
	Control(ctx context.Context, agentID string, req ControlRequest) ControlResponse
	Exec(ctx context.Context, agentID string, req ExecRequest) (ExecResponse, error)
}

// maxBody bounds a control request (a bundle, ~1 MB) or an exec response
// (a file read back, a state-db query).
const maxBody = 32 << 20

// Serve accepts streams on session until it closes and hands each to h.
// It runs on the Mac.
func Serve(ctx context.Context, session *yamux.Session, h Handler) error {
	for {
		stream, err := session.AcceptStreamWithContext(ctx)
		if err != nil {
			return err
		}
		go serveStream(ctx, stream, h)
	}
}

func serveStream(ctx context.Context, stream *yamux.Stream, h Handler) {
	defer stream.Close()
	_ = stream.SetDeadline(time.Now().Add(headerTimeout))
	br := bufio.NewReaderSize(stream, maxLine)
	var hdr Header
	line, err := readLine(br)
	if err == nil {
		err = json.Unmarshal(line, &hdr)
	}
	if err != nil {
		writeReply(stream, Reply{Error: "bad stream header"})
		return
	}
	network, addr, key, refused := "", "", "", "the agent isn't answering (it may still be starting)"
	via := 0
	switch hdr.Target {
	case TargetControl, TargetExec:
		serveCall(ctx, stream, br, hdr, h)
		return
	case TargetPort:
		sock, muxed, err := h.Socket(hdr.AgentID, hdr.Port)
		if err != nil {
			writeReply(stream, Reply{Error: err.Error()})
			return
		}
		network, addr, via = "unix", sock, muxed
	case TargetBrowserView:
		bv, ok := h.(BrowserViewer)
		if !ok {
			writeReply(stream, Reply{Error: "unknown target"})
			return
		}
		network, addr, key = bv.BrowserView()
		refused = "Agent Chrome isn't available: Azaris isn't running on this Mac"
	case TargetMacShell:
		ms, ok := h.(MacSheller)
		if !ok {
			writeReply(stream, Reply{Error: "unknown target"})
			return
		}
		network, addr, key = ms.MacShell()
		refused = "the Mac's terminal isn't available: Azaris isn't running on this Mac"
		if !ValidMacShellKey(key) {
			writeReply(stream, Reply{Error: refused})
			return
		}
	default:
		writeReply(stream, Reply{Error: "unknown target"})
		return
	}
	var d net.Dialer
	dctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	agent, err := d.DialContext(dctx, network, addr)
	cancel()
	if err != nil {
		writeReply(stream, Reply{Error: refused})
		return
	}
	defer agent.Close()
	if via != 0 && !askMux(agent, via) {
		writeReply(stream, Reply{Error: refused})
		return
	}
	if err := writeReply(stream, Reply{OK: true}); err != nil {
		return
	}
	if hdr.Target == TargetMacShell || (hdr.Target == TargetBrowserView && key != "") {
		header := MacShellKeyHeader
		if hdr.Target == TargetBrowserView {
			header = BrowserViewKeyHeader
		}
		_ = stream.SetDeadline(time.Now().Add(headerTimeout))
		head, err := keyedHead(br, header, key)
		if err != nil {
			_, _ = io.WriteString(stream, "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
			return
		}
		if _, err := agent.Write(head); err != nil {
			return
		}
	}
	_ = stream.SetDeadline(time.Time{})
	// Bytes Cloud sent right after the header (the HTTP request) may already
	// sit in br's buffer.
	pipe(agent, stream, br)
}

// askMux asks the port mux on conn for port and reports whether it got
// there. The answer is read a byte at a time, so nothing the port sends
// after it is taken from the stream.
func askMux(conn net.Conn, port int) bool {
	_ = conn.SetDeadline(time.Now().Add(headerTimeout))
	defer conn.SetDeadline(time.Time{})
	if _, err := io.WriteString(conn, MuxRequest(port)); err != nil {
		return false
	}
	var line []byte
	b := make([]byte, 1)
	for len(line) < 16 {
		if _, err := conn.Read(b); err != nil {
			return false
		}
		if b[0] == '\n' {
			return string(line) == MuxOK
		}
		line = append(line, b[0])
	}
	return false
}

var (
	errHeadTooLarge = errors.New("request head too large")
	errBadHead      = errors.New("malformed request head")
)

// keyedHead reads the HTTP/1.1 request head the platform sent on a stream
// to the app and returns it with key as its one header of that name: any
// that came with it is dropped, so a forged key never reaches the app. It
// refuses a head over maxHead or one that isn't plain CRLF-delimited HTTP.
// Only a stream's first request gets the key; the platform sends one each.
func keyedHead(r *bufio.Reader, header, key string) ([]byte, error) {
	if !ValidMacShellKey(key) {
		return nil, errors.New("no key from the app")
	}
	var out bytes.Buffer
	n := 0
	for first := true; ; first = false {
		line, err := headLine(r, maxHead-n)
		if err != nil {
			return nil, err
		}
		n += len(line) + 2
		switch {
		case first:
			method, rest, _ := strings.Cut(string(line), " ")
			target, proto, _ := strings.Cut(rest, " ")
			if !isToken(method) || target == "" || strings.ContainsAny(target, " \t") || proto != "HTTP/1.1" {
				return nil, errBadHead
			}
		case len(line) == 0:
			out.WriteString(header + ": " + key + "\r\n\r\n")
			return out.Bytes(), nil
		default:
			// A name with spaces or a folded line (leading space) isn't a token.
			name, _, ok := strings.Cut(string(line), ":")
			if !ok || !isToken(name) {
				return nil, errBadHead
			}
			if strings.EqualFold(name, header) {
				continue
			}
		}
		out.Write(line)
		out.WriteString("\r\n")
	}
}

// headLine reads one CRLF-terminated line of at most max bytes (CRLF
// included) and returns it without the CRLF.
func headLine(r *bufio.Reader, max int) ([]byte, error) {
	var line []byte
	for {
		frag, err := r.ReadSlice('\n')
		if len(line)+len(frag) > max {
			return nil, errHeadTooLarge
		}
		line = append(line, frag...)
		if err == bufio.ErrBufferFull {
			continue
		}
		if err != nil {
			return nil, err
		}
		break
	}
	text, ok := bytes.CutSuffix(line, []byte("\r\n"))
	if !ok || bytes.ContainsAny(text, "\r\x00") {
		return nil, errBadHead
	}
	return text, nil
}

// isToken reports whether s is an HTTP token (RFC 9110 §5.6.2).
func isToken(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range []byte(s) {
		if !('a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9' || strings.IndexByte("!#$%&'*+-.^_`|~", c) >= 0) {
			return false
		}
	}
	return true
}

// serveCall answers one control or exec request. The Mac's answer to the
// header comes first (ok), then the request is read and the response
// written as JSON; a failure after the header is the response's error.
func serveCall(ctx context.Context, stream *yamux.Stream, br *bufio.Reader, hdr Header, h Handler) {
	if err := writeReply(stream, Reply{OK: true}); err != nil {
		return
	}
	// The request itself (a bundle) may take a while to arrive; the work
	// (an image pull) longer. Neither is bounded by the header deadline.
	_ = stream.SetDeadline(time.Time{})
	dec := json.NewDecoder(io.LimitReader(br, maxBody))
	enc := json.NewEncoder(stream)
	switch hdr.Target {
	case TargetControl:
		var req ControlRequest
		if err := dec.Decode(&req); err != nil {
			_ = enc.Encode(ControlResponse{Error: "bad control request"})
			return
		}
		_ = enc.Encode(h.Control(ctx, hdr.AgentID, req))
	case TargetExec:
		var req ExecRequest
		if err := dec.Decode(&req); err != nil || len(req.Command) == 0 {
			_ = enc.Encode(ExecResponse{ExitCode: 126, StdErr: "bad exec request"})
			return
		}
		res, err := h.Exec(ctx, hdr.AgentID, req)
		if err != nil {
			res = ExecResponse{ExitCode: 125, StdErr: err.Error()}
		}
		_ = enc.Encode(res)
	}
}

// pipe copies a↔b until either side is done; pending is what was already
// read from b.
func pipe(a net.Conn, b net.Conn, pending io.Reader) {
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(a, pending)
		if cw, ok := a.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		}
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(b, a)
		done <- struct{}{}
	}()
	<-done
}

func readLine(br *bufio.Reader) ([]byte, error) {
	line, isPrefix, err := br.ReadLine()
	if err != nil {
		return nil, err
	}
	if isPrefix {
		return nil, errors.New("line too long")
	}
	return line, nil
}

func writeReply(w io.Writer, r Reply) error {
	b, _ := json.Marshal(r)
	_, err := w.Write(append(b, '\n'))
	return err
}
