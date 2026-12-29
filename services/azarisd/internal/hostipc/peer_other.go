//go:build !darwin

package hostipc

import (
	"errors"
	"net"
)

// ReleaseRequirement: see peer_darwin.go. azarisd only runs on macOS.
const ReleaseRequirement = ""

// CodeVerifier refuses everyone off macOS (no audit tokens, no code signing).
type CodeVerifier struct {
	Requirement   string
	SkipFuseCheck bool
	IsAdmin       func(uid uint32) bool
}

// Verify implements Verifier.
func (CodeVerifier) Verify(*net.UnixConn) (Peer, error) {
	return Peer{}, errors.New("hostipc: caller verification needs macOS")
}
