package hostipc

import (
	"os"
	"regexp"
	"testing"
)

// The app is built with the fuses this daemon asks for, by name in
// packaging.cjs and by index here.
func TestAppPackagingLocksTheRequiredFuses(t *testing.T) {
	src, err := os.ReadFile("../../../../apps/desktop/packaging.cjs")
	if err != nil {
		t.Fatal(err)
	}
	for name, idx := range map[string]int{
		"runAsNode": FuseRunAsNode, "enableNodeOptionsEnvironmentVariable": FuseEnableNodeOptionsEnvironmentVariable,
		"enableNodeCliInspectArguments":         FuseEnableNodeCliInspectArguments,
		"enableEmbeddedAsarIntegrityValidation": FuseEnableEmbeddedAsarIntegrityValidation,
		"onlyLoadAppFromAsar":                   FuseOnlyLoadAppFromAsar,
		"grantFileProtocolExtraPrivileges":      FuseGrantFileProtocolExtraPrivileges,
	} {
		want := map[byte]string{'0': "false", '1': "true"}[RequiredFuses[idx]]
		m := regexp.MustCompile(`\b`+name+`: (true|false)`).FindAllSubmatch(src, -1)
		if len(m) != 1 || string(m[0][1]) != want {
			t.Errorf("%s: packaging.cjs says %q, the daemon wants %s", name, m, want)
		}
	}
}
