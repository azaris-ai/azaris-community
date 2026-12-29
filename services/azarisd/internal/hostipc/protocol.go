// Package hostipc is the local IPC between the Azaris app and azarisd, the
// hosting daemon on the same Mac. It is the only way into the daemon from the
// Mac: a Unix socket whose callers are identified by the kernel (audit token,
// uid) and by their code signature, never by PID, path or file permissions,
// and which accepts only a fixed list of typed verbs.
//
// Wire format (protocol 1): newline-delimited JSON frames, each at most
// MaxFrame bytes.
//
//	request:  {"id":"1","verb":"status","args":{...}}
//	event:    {"id":"1","event":{...}}          zero or more, streaming verbs only
//	response: {"id":"1","ok":true,"result":{...}}
//	          {"id":"1","ok":false,"error":{"code":"forbidden","message":"…"}}
//
// A caller that fails verification gets one error frame with an empty id and
// the connection is closed before any request is read.
package hostipc

import (
	"encoding/json"
	"errors"
	"fmt"
)

// ProtocolVersion is sent in the hello result. Bump only with a compatible
// fallback: a Mac that stopped updating keeps the daemon it has.
const ProtocolVersion = 1

// MaxFrame bounds one JSON frame in either direction. A boot bundle (an
// agent's staged files, base64) is the largest: ~0.7 MB for a plain agent,
// over 1 MB for one with many integrations.
const MaxFrame = 8 << 20

// MaxInflight bounds concurrent requests on one connection.
const MaxInflight = 16

// SocketPath is where azarisd listens. The directory is
// root-owned (created by the one admin-approved install step); the socket is
// connectable by any local user, because authorization is the peer check.
const SocketPath = "/Library/Application Support/Azaris Host/run/azarisd.sock"

// Role is what a verified caller may do.
type Role int

const (
	// RoleNone: never handed to a verb; verification failed.
	RoleNone Role = iota
	// RoleStatus: our signed app, run by a standard (non-admin) user.
	// Read-only device status.
	RoleStatus
	// RoleConsole: our signed app, run by an admin of this Mac (who could
	// become root on it anyway). Console verbs: chat, history, approvals.
	RoleConsole
)

func (r Role) String() string {
	switch r {
	case RoleStatus:
		return "status"
	case RoleConsole:
		return "console"
	default:
		return "none"
	}
}

// Peer is a verified caller, fixed at connect time.
type Peer struct {
	PID  int
	UID  uint32
	Role Role
	// Identifier is the caller's code-signing identifier.
	Identifier string
}

// Error codes. Clients switch on these; messages are for people.
const (
	CodeForbidden   = "forbidden"    // peer failed verification, or role too low for the verb
	CodeUnknownVerb = "unknown_verb" // not in this daemon's verb list (older daemon)
	CodeInvalid     = "invalid"      // malformed frame or args
	CodeBusy        = "busy"         // too many requests in flight on this connection
	CodeUnavailable = "unavailable"  // the thing the verb needs isn't running (VM, agent)
	CodeInternal    = "internal"
)

// Error is a typed failure a verb returns; anything else becomes CodeInternal.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return fmt.Sprintf("%s: %s", e.Code, e.Message) }

// Errorf builds an *Error.
func Errorf(code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...)}
}

// AsError returns err as an *Error, wrapping anything untyped as internal.
func AsError(err error) *Error {
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return &Error{Code: CodeInternal, Message: "The Azaris daemon hit an internal error."}
}

type request struct {
	ID   string          `json:"id"`
	Verb string          `json:"verb"`
	Args json.RawMessage `json:"args,omitempty"`
}

type response struct {
	ID     string `json:"id"`
	OK     bool   `json:"ok"`
	Result any    `json:"result,omitempty"`
	Error  *Error `json:"error,omitempty"`
}

// eventFrame is one streamed event for request ID, sent before its response.
type eventFrame struct {
	ID    string `json:"id"`
	Event any    `json:"event"`
}

// HelloResult answers the hello verb, which every role may call.
type HelloResult struct {
	Protocol int    `json:"protocol"`
	Build    string `json:"build"`
	Role     string `json:"role"`
}
