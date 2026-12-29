package hostipc

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// Electron fuses: a signed Electron app with RunAsNode (or NODE_OPTIONS, or
// --inspect) on would lend its signature to any local process, so the daemon
// refuses an app whose fuses aren't locked, even if its signature is ours (an
// old or a dev build).

// fuseSentinel precedes the fuse wire in the Electron Framework binary
// (@electron/fuses constants.SENTINEL).
var fuseSentinel = []byte("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX")

// Fuse indexes in the V1 wire (@electron/fuses FuseV1Options).
const (
	FuseRunAsNode                             = 0
	FuseEnableCookieEncryption                = 1
	FuseEnableNodeOptionsEnvironmentVariable  = 2
	FuseEnableNodeCliInspectArguments         = 3
	FuseEnableEmbeddedAsarIntegrityValidation = 4
	FuseOnlyLoadAppFromAsar                   = 5
	FuseLoadBrowserProcessSpecificV8Snapshot  = 6
	FuseGrantFileProtocolExtraPrivileges      = 7
)

// RequiredFuses is the state every peer app must have ('1' on, '0' off).
// It matches fuses in apps/desktop/packaging.cjs for every fuse that matters to
// the daemon's trust in the app. TestAppPackagingLocksTheRequiredFuses checks.
var RequiredFuses = map[int]byte{
	FuseRunAsNode:                             '0',
	FuseEnableNodeOptionsEnvironmentVariable:  '0',
	FuseEnableNodeCliInspectArguments:         '0',
	FuseEnableEmbeddedAsarIntegrityValidation: '1',
	FuseOnlyLoadAppFromAsar:                   '1',
	FuseGrantFileProtocolExtraPrivileges:      '0',
}

// ParseFuseWires finds every V1 fuse wire in an Electron Framework binary (a
// universal binary has one per architecture) and returns their fuse bytes
// ('0', '1', or 'r' for removed).
func ParseFuseWires(bin []byte) ([][]byte, error) {
	var wires [][]byte
	for off := 0; ; {
		i := bytes.Index(bin[off:], fuseSentinel)
		if i < 0 {
			break
		}
		p := off + i + len(fuseSentinel)
		if p+2 > len(bin) {
			return nil, errors.New("truncated Electron fuse wire")
		}
		version, n := bin[p], int(bin[p+1])
		if version != 1 {
			return nil, fmt.Errorf("unknown Electron fuse wire version %d", version)
		}
		if p+2+n > len(bin) {
			return nil, errors.New("truncated Electron fuse wire")
		}
		wires = append(wires, bin[p+2:p+2+n])
		off = p + 2 + n
	}
	if len(wires) == 0 {
		return nil, errors.New("no Electron fuse wire found")
	}
	return wires, nil
}

// CheckFuses reports the first required fuse that isn't in its required state.
func CheckFuses(wire []byte) error {
	for idx, want := range RequiredFuses {
		if idx >= len(wire) {
			return fmt.Errorf("fuse %d missing from the wire", idx)
		}
		if wire[idx] != want {
			return fmt.Errorf("fuse %d is %q, want %q", idx, wire[idx], want)
		}
	}
	return nil
}

// CheckAppFuses checks the fuses of the Electron app whose main executable is
// exe (…/X.app/Contents/MacOS/X). The wire lives in the Electron Framework.
func CheckAppFuses(exe string) error {
	contents := filepath.Dir(filepath.Dir(exe))
	if filepath.Base(contents) != "Contents" {
		return fmt.Errorf("%s is not inside an app bundle", exe)
	}
	bin, err := os.ReadFile(filepath.Join(contents, "Frameworks", "Electron Framework.framework", "Electron Framework"))
	if err != nil {
		return fmt.Errorf("reading the Electron Framework: %w", err)
	}
	wires, err := ParseFuseWires(bin)
	if err != nil {
		return err
	}
	for _, w := range wires {
		if err := CheckFuses(w); err != nil {
			return err
		}
	}
	return nil
}
