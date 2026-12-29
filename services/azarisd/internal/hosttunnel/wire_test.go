package hosttunnel

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

// The other end of the tunnel is Azaris Cloud, which talks to every version of
// this daemon still in use. Add fields with omitempty. Never rename one.
func TestTunnelFormatIsUnchanged(t *testing.T) {
	health := HostHealth{MacDiskFree: 1, MacDiskTotal: 2, DataFree: 3, DataTotal: 4, RootFree: 5, RootTotal: 6, MemAvailable: 7, MemTotal: 8, GuestError: "e"}
	for want, v := range map[string]any{
		`{"agent_id":"a1","target":"port","port":8642}`: Header{AgentID: "a1", Target: TargetPort, Port: 8642},
		`{"agent_id":"a1","target":"control"}`:          Header{AgentID: "a1", Target: TargetControl},
		`{"agent_id":"a1","target":"exec"}`:             Header{AgentID: "a1", Target: TargetExec},
		`{"agent_id":"a1","target":"browser-view"}`:     Header{AgentID: "a1", Target: TargetBrowserView},
		`{"agent_id":"a1","target":"mac-shell"}`:        Header{AgentID: "a1", Target: TargetMacShell},
		`{"ok":true}`:                                   Reply{OK: true},
		`{"ok":false,"error":"no"}`:                     Reply{Error: "no"},
		`{"op":"state"}`:                                ControlRequest{Op: "state"},
		`{"op":"stage","bundle":{"x":1}}`:               ControlRequest{Op: "stage", Bundle: json.RawMessage(`{"x":1}`)},
		`{"op":"remove","erase":true}`:                  ControlRequest{Op: "remove", Erase: true},
		`{"op":"import","url":"u","sha256":"s"}`:        ControlRequest{Op: "import", URL: "u", SHA256: "s"},
		`{"ok":true,"state":"started","rev":"r"}`:       ControlResponse{OK: true, State: "started", Rev: "r"},
		`{"command":["sh"],"timeout":5}`:                ExecRequest{Command: []string{"sh"}, Timeout: 5},
		`{"exit_code":1,"stdout":"o","stderr":"e"}`:     ExecResponse{ExitCode: 1, StdOut: "o", StdErr: "e"},
		`{"ok":true,"health":{"mac_disk_free":1,"mac_disk_total":2,"data_free":3,"data_total":4,"root_free":5,"root_total":6,"mem_available":7,"mem_total":8,"guest_error":"e"}}`: ControlResponse{OK: true, Health: &health},
	} {
		if got, _ := json.Marshal(v); string(got) != want {
			t.Errorf("got  %s\nwant %s", got, want)
		}
	}
	if got := string(HandshakeMessage("h", "1", "n")); got != "azaris-host-v1\nh\n1\nn" {
		t.Errorf("handshake %q", got)
	}
	if got := fmt.Sprintln(CDPPort, BrowserViewPort, MacShellPort, MacHostAddr, MuxPort, FirstProfilePort, MaxProfilePorts); got != "39222 39223 39224 192.168.5.2 8641 8643 64\n" {
		t.Errorf("ports %s", got)
	}
	if got := MuxRequest(8643) + MuxOK + " " + MacShellKeyHeader + " " + BrowserViewKeyHeader; got != "AZARIS-PORT 8643\nOK X-Azaris-Mac-Shell-Key X-Azaris-Live-View-Key" {
		t.Errorf("mux and keys %q", got)
	}
	// Cloud matches this text to tell "not here" from "not answering".
	if ErrAgentNotHere.Error() != "that agent isn't on this Mac" {
		t.Errorf("refusal %q", ErrAgentNotHere)
	}
	if c := Config(); c.KeepAliveInterval != 20*time.Second || c.ConnectionWriteTimeout != 30*time.Second || c.StreamOpenTimeout != 30*time.Second || c.MaxStreamWindowSize != 1<<20 || !c.EnableKeepAlive {
		t.Errorf("yamux config %+v", c)
	}
}
