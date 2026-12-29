package hostipc

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"testing"
	"time"
)

// The installed app and the daemon update at different times, so the frames
// between them can't change.
func TestIPCFormatIsUnchanged(t *testing.T) {
	path := serve(t, fakeVerifier{peer: Peer{Role: RoleConsole}}, map[string]Verb{
		"echo": {MinRole: RoleStatus, Handle: func(_ context.Context, _ Peer, args json.RawMessage) (any, error) { return args, nil }},
		"fail": {MinRole: RoleStatus, Handle: func(context.Context, Peer, json.RawMessage) (any, error) { return nil, Errorf(CodeInvalid, "Bad.") }},
		"tail": {MinRole: RoleStatus, Stream: func(_ context.Context, _ Peer, _ json.RawMessage, emit func(any) error) (any, error) {
			return map[string]bool{"done": true}, emit(map[string]int{"n": 1})
		}},
	})
	conn, err := net.Dial("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	br := bufio.NewReader(conn)
	for _, c := range []struct {
		send string
		want []string
	}{
		{`{"id":"1","verb":"hello"}`, []string{`{"id":"1","ok":true,"result":{"protocol":1,"build":"test-build","role":"console"}}`}},
		{`{"id":"2","verb":"echo","args":{"a":1}}`, []string{`{"id":"2","ok":true,"result":{"a":1}}`}},
		{`{"id":"3","verb":"fail"}`, []string{`{"id":"3","ok":false,"error":{"code":"invalid","message":"Bad."}}`}},
		{`{"id":"4","verb":"tail"}`, []string{`{"id":"4","event":{"n":1}}`, `{"id":"4","ok":true,"result":{"done":true}}`}},
	} {
		if _, err := conn.Write([]byte(c.send + "\n")); err != nil {
			t.Fatal(err)
		}
		for _, want := range c.want {
			if got, err := br.ReadString('\n'); err != nil || got != want+"\n" {
				t.Errorf("%s answered %q %v\nwant %s", c.send, got, err, want)
			}
		}
	}
	if SocketPath != "/Library/Application Support/Azaris Host/run/azarisd.sock" || MaxFrame != 8<<20 || MaxInflight != 16 {
		t.Errorf("socket %s, frame %d, inflight %d", SocketPath, MaxFrame, MaxInflight)
	}
	if got := fmt.Sprint(CodeForbidden, " ", CodeUnknownVerb, " ", CodeInvalid, " ", CodeBusy, " ", CodeUnavailable, " ", CodeInternal, " ", RoleNone, RoleStatus, RoleConsole); got != "forbidden unknown_verb invalid busy unavailable internal none status console" {
		t.Errorf("codes and roles: %s", got)
	}
}

// The fuses an installed daemon insists on. It checks the updated app before
// it is replaced itself, so the app must keep satisfying the old list.
func TestRequiredFusesAreUnchanged(t *testing.T) {
	if want := map[int]byte{0: '0', 2: '0', 3: '0', 4: '1', 5: '1', 7: '0'}; !maps.Equal(RequiredFuses, want) {
		t.Errorf("fuses %v, want %v", RequiredFuses, want)
	}
}
