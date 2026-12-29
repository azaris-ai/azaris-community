package main

import "context"

// event is how a turn ended.
type event struct {
	Type    string // done | error | interrupted
	Message string
	Err     *chatError // what the chat shows; nil uses Message
}

var (
	evDone        = event{Type: "done"}
	evInterrupted = event{Type: "interrupted"}
)

func evError(msg string) event { return appError("failed", msg) }

// backend produces an agent reply. Reply calls emit for each text delta and
// returns the terminal event (done, error or interrupted). If emit returns an
// error the browser is gone: stop and return. Messages in error events must be
// safe to show a user: no upstream bodies, URLs or credentials.
type backend interface {
	Mode() string
	Connected(ctx context.Context) bool
	Reply(ctx context.Context, sessionID, message string, emit func(string) error) event
}

// A backend that names its conversations. sent is the exact text of the
// first message, so a name that only repeats it is not taken for a title.
type titler interface {
	Title(ctx context.Context, sessionID, sent string) string
}

// A backend that can forget a deleted chat.
type forgetter interface {
	Forget(ctx context.Context, sessionID string)
}
