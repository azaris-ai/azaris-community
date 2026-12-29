package hostipc

import (
	"crypto/sha256"
	"fmt"
	"testing"
)

// Any change here locks the installed app out of the daemon, or lets another
// program in.
func TestReleaseRequirementIsUnchanged(t *testing.T) {
	if got, want := fmt.Sprintf("%x", sha256.Sum256([]byte(ReleaseRequirement))), "4709e1aa3190ff11263132dc4fd0eda9cbb041a055ffe15b08896c2fa80f823f"; got != want {
		t.Errorf("requirement's SHA-256 is %s, want %s", got, want)
	}
}
