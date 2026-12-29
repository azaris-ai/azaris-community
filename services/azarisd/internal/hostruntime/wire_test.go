package hostruntime

import (
	"crypto/sha256"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// What a VM that is already running agents was set up with: the scripts and
// units in it, its port forwards and its template. The hashes leave out comment
// lines, except the template's.
func TestGuestSetupIsUnchanged(t *testing.T) {
	const rev = "1be88ec6c16af394170077f4dc5080e3"
	template, err := RenderTemplate(SizeVM(16<<30, 8, "azaris-data"))
	if err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct{ text, want string }{
		"install":      {withoutComments(installGuestScript("azaris-data")), "8ffc0cd196eb05048402655b0ad307c0bd27cb15bbf70a260459a06382de0e21"},
		"activate":     {withoutComments(activateScript(testAgent, rev, 3)), "e87d2233df90f39e7900461f3813106cc2033d9d1a85d5d370284d093ebc44d6"},
		"stage":        {withoutComments(stageScript(testAgent, rev)), "dbfbddc81fdde3530a929f3e3d112c98cb9d883f8876b4b29eb050c23bf1d7da"},
		"import":       {withoutComments(importScript(testAgent)), "04c6190f63919cc31916bcf9d46b4b941e4b5ffa3d177338ce2f4c2186ab8e92"},
		"remove":       {withoutComments(removeScript(testAgent, false)), "df3506106aee1c33bdac4dabb5960162eae41e78ade27568c36084ded673731a"},
		"remove-erase": {withoutComments(removeScript(testAgent, true)), "f04a2180ff8bd65c629b8bfbd2aa4423b4397a58b5c3ae11a3bed3a573e67a76"},
		"health":       {healthScript, "9316c7a46229ce782e5f60cd00979d9b1dbbc7bf6116f83af12fcedc9f667e13"},
		"settings":     {VMSettingsExpr(12), "e555f26e1f78e9ebdb928a996674a0bfe9385ae19bb617a077cb04abd5727f8d"},
		"template":     {template, "f3240dab08722e48d8eede05e78abb95b119fb5972cac8aaae042a0214238d9b"},
	} {
		if got := fmt.Sprintf("%x", sha256.Sum256([]byte(c.text))); got != c.want {
			t.Errorf("%s: SHA-256 is %s, want %s:\n%s", name, got, c.want, c.text)
		}
	}
	if want := []int{8642, 9379, 9378, 8765, 3978, 8090, 8641}; !slices.Equal(AgentPorts, want) || MaxSlots != 64 || SlotBase != 10000 {
		t.Errorf("ports %v, %d slots from %d", AgentPorts, MaxSlots, SlotBase)
	}
	l := Lima{Home: "/h", Instance: "azaris-vm"}
	if got := l.AgentSocket(3, APIPort); got != "/h/azaris-vm/sock/agent-3-8642.sock" {
		t.Errorf("socket %s", got)
	}
	if ContainerName("x") != "azaris-x" || unitFor("x") != "azaris-agent@x.service" {
		t.Errorf("container %s, unit %s", ContainerName("x"), unitFor("x"))
	}
}

func withoutComments(s string) string {
	var out strings.Builder
	for line := range strings.Lines(s) {
		if c := strings.TrimSpace(line); !strings.HasPrefix(c, "#") || strings.HasPrefix(c, "#!") {
			out.WriteString(line)
		}
	}
	return out.String()
}
