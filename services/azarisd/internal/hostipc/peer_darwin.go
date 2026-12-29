//go:build darwin

package hostipc

/*
#cgo LDFLAGS: -framework Security -framework CoreFoundation -lbsm
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <bsm/libbsm.h>
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>

// The audit token of the process that connected (fixed at connect time).
static int azaris_peer_token(int fd, audit_token_t *tok) {
	socklen_t len = sizeof(*tok);
	return getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, tok, &len);
}

static pid_t azaris_token_pid(audit_token_t *tok) { return audit_token_to_pid(*tok); }
static uid_t azaris_token_euid(audit_token_t *tok) { return audit_token_to_euid(*tok); }

static char *azaris_cfstring(CFStringRef s) {
	if (s == NULL) return NULL;
	CFIndex n = CFStringGetMaximumSizeForEncoding(CFStringGetLength(s), kCFStringEncodingUTF8) + 1;
	char *buf = malloc(n);
	if (buf && !CFStringGetCString(s, buf, n, kCFStringEncodingUTF8)) { free(buf); return NULL; }
	return buf;
}

// Checks the running code behind the audit token against a requirement.
// On success fills *ident (code-signing identifier) and *path (main
// executable); the caller frees both. Returns an OSStatus.
static OSStatus azaris_check_peer(audit_token_t *tok, const char *req, char **ident, char **path) {
	*ident = NULL;
	*path = NULL;
	CFDataRef tokData = CFDataCreate(NULL, (const UInt8 *)tok, sizeof(*tok));
	const void *keys[] = { kSecGuestAttributeAudit };
	const void *vals[] = { tokData };
	CFDictionaryRef attrs = CFDictionaryCreate(NULL, keys, vals, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	CFRelease(tokData);
	SecCodeRef code = NULL;
	OSStatus st = SecCodeCopyGuestWithAttributes(NULL, attrs, kSecCSDefaultFlags, &code);
	CFRelease(attrs);
	if (st != errSecSuccess) return st;

	CFStringRef reqStr = CFStringCreateWithCString(NULL, req, kCFStringEncodingUTF8);
	SecRequirementRef requirement = NULL;
	st = SecRequirementCreateWithString(reqStr, kSecCSDefaultFlags, &requirement);
	CFRelease(reqStr);
	if (st != errSecSuccess) { CFRelease(code); return st; }

	// Dynamic validity: the running process still matches its signature, and
	// that signature satisfies the requirement.
	st = SecCodeCheckValidity(code, kSecCSDefaultFlags, requirement);
	CFRelease(requirement);
	if (st != errSecSuccess) { CFRelease(code); return st; }

	CFDictionaryRef info = NULL;
	if (SecCodeCopySigningInformation((SecStaticCodeRef)code, kSecCSSigningInformation, &info) == errSecSuccess && info) {
		*ident = azaris_cfstring(CFDictionaryGetValue(info, kSecCodeInfoIdentifier));
		CFURLRef url = CFDictionaryGetValue(info, kSecCodeInfoMainExecutable);
		if (url) {
			char buf[PATH_MAX];
			if (CFURLGetFileSystemRepresentation(url, true, (UInt8 *)buf, sizeof(buf))) *path = strdup(buf);
		}
		CFRelease(info);
	}
	CFRelease(code);
	return errSecSuccess;
}
*/
import "C"

import (
	"errors"
	"fmt"
	"net"
	"os/user"
	"slices"
	"strconv"
	"unsafe"
)

// ReleaseRequirement accepts only the official Azaris app, signed with our
// Developer ID (an Apple-issued Developer ID Application certificate). A build
// from source has another identifier and signature, so the daemon refuses it.
// The exact identifier matters: a team-only requirement would also accept the
// App Store app, which has the same team.
const ReleaseRequirement = `anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "66YCF4VZNS" and identifier "ai.azaris.desktop"`

// adminGID is macOS's "admin" group.
const adminGID = "80"

// CodeVerifier checks a caller's audit token against a code requirement.
type CodeVerifier struct {
	// Requirement is a csreq string (ReleaseRequirement in production).
	Requirement string
	// SkipFuseCheck is for test helpers that aren't Electron apps.
	SkipFuseCheck bool
	// IsAdmin reports whether uid may hold RoleConsole (default: root or a
	// member of the admin group).
	IsAdmin func(uid uint32) bool
}

// Verify implements Verifier.
func (v CodeVerifier) Verify(conn *net.UnixConn) (Peer, error) {
	raw, err := conn.SyscallConn()
	if err != nil {
		return Peer{}, err
	}
	var tok C.audit_token_t
	var gerr error
	if err := raw.Control(func(fd uintptr) {
		if rc, e := C.azaris_peer_token(C.int(fd), &tok); rc != 0 {
			gerr = fmt.Errorf("LOCAL_PEERTOKEN: %v", e)
		}
	}); err != nil {
		return Peer{}, err
	}
	if gerr != nil {
		return Peer{}, gerr
	}
	peer := Peer{PID: int(C.azaris_token_pid(&tok)), UID: uint32(C.azaris_token_euid(&tok))}

	creq := C.CString(v.Requirement)
	defer C.free(unsafe.Pointer(creq))
	var cident, cpath *C.char
	st := C.azaris_check_peer(&tok, creq, &cident, &cpath)
	if cident != nil {
		peer.Identifier = C.GoString(cident)
		C.free(unsafe.Pointer(cident))
	}
	var exe string
	if cpath != nil {
		exe = C.GoString(cpath)
		C.free(unsafe.Pointer(cpath))
	}
	if st != C.errSecSuccess {
		return Peer{}, fmt.Errorf("pid %d failed the code requirement (OSStatus %d)", peer.PID, int(st))
	}
	if !v.SkipFuseCheck {
		if exe == "" {
			return Peer{}, errors.New("couldn't locate the caller's executable")
		}
		if err := CheckAppFuses(exe); err != nil {
			return Peer{}, fmt.Errorf("pid %d (%s): Electron fuses not locked: %w", peer.PID, exe, err)
		}
	}
	isAdmin := v.IsAdmin
	if isAdmin == nil {
		isAdmin = defaultIsAdmin
	}
	peer.Role = RoleStatus
	if isAdmin(peer.UID) {
		peer.Role = RoleConsole
	}
	return peer, nil
}

func defaultIsAdmin(uid uint32) bool {
	if uid == 0 {
		return true
	}
	u, err := user.LookupId(strconv.FormatUint(uint64(uid), 10))
	if err != nil {
		return false
	}
	gids, err := u.GroupIds()
	if err != nil {
		return false
	}
	return slices.Contains(gids, adminGID)
}
