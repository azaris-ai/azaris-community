package hostinstall

import (
	"bytes"
	"errors"
	"fmt"
	"html"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostruntime"
)

// vmScript is the VM job's program, run by launchd as _azarishost. It
// creates the VM (and its data disk) on first run, sets its port forwards to
// this build's agent slots, then keeps Lima's host agent in the foreground:
// launchd restarts it if it dies, and stopping the job stops the VM. A
// system-domain job with UserName boots a vz VM with nobody logged in to the
// GUI, and a killed host agent comes back with the data disk intact.
//
// A Mac that already hosts reloads the VM, and so stops its agents for a
// while, when anything but a comment changes here. TestVMScriptIsUnchanged
// pins it.
func vmScript(l Layout, limactl, template string, dataDiskGiB, memoryGiB int) string {
	q := shellQuote
	return `#!/bin/sh
# ` + VMLabel + `: written by azarisd, run by launchd as ` + ServiceUser + `.
set -eu
export HOME=` + q(l.VMHome()) + ` LIMA_HOME=` + q(l.LimaHome()) + `
export PATH=` + q(filepath.Dir(limactl)+":/usr/bin:/bin:/usr/sbin:/sbin") + `
L=` + q(limactl) + `
echo "$(date -u +%FT%TZ) vm-run: starting as $(id -un)"
mkdir -p "$LIMA_HOME"
# A Mac that goes down hard leaves Lima's PID files behind. After the
# restart those PIDs can belong to other processes; Lima takes them for a
# live host agent, calls the VM Broken ("failed to get Info from ha.sock")
# and refuses every start until root deletes the files. Only this job runs
# the host agent, in the foreground, so as it starts a PID file that doesn't
# name a live limactl is stale.
I="$LIMA_HOME/` + Instance + `"
for f in ha.pid vz.pid; do
  [ -f "$I/$f" ] || continue
  p=$(cat "$I/$f" 2>/dev/null || true)
  case "$(ps -o comm= -p "$p" 2>/dev/null || true)" in
    *limactl) ;;
    *)
      echo "$(date -u +%FT%TZ) vm-run: removing stale $f (pid $p)"
      rm -f "$I/$f"
      if [ "$f" = ha.pid ]; then rm -f "$I/ha.sock"; fi
      ;;
  esac
done
if ! "$L" list -q 2>/dev/null | grep -qx ` + Instance + `; then
  # A VM rebuilt from its template keeps the data disk (agent homes): test
  # its directory, not "limactl disk list -q", which Lima 2.2 refuses
  # (unknown flag): the check would miss the disk and "disk create" would
  # fail "already exists" at every start.
  [ -d "$LIMA_HOME/_disks/` + DataDisk + `" ] || "$L" disk create ` + DataDisk + ` --size ` + strconv.Itoa(dataDiskGiB) + `GiB --format raw
  "$L" create --name ` + Instance + ` --tty=false ` + q(template) + `
fi
# A VM keeps the port forwards and memory it was created with: give one made
# with fewer agent slots, or a smaller share of the Mac, this build's.
# limactl refuses a running VM and changes nothing when they already match;
# the VM starts on the settings it has either way.
"$L" edit --tty=false --set ` + q(hostruntime.VMSettingsExpr(memoryGiB)) + ` ` + Instance + ` || echo "$(date -u +%FT%TZ) vm-run: VM settings not updated; starting with the VM's own"
# Always on: while the VM runs, the Mac doesn't sleep on AC power (exec
# keeps this PID, so the assertion lasts exactly as long as the VM does).
/usr/bin/caffeinate -s -w $$ &
exec "$L" start --foreground --tty=false ` + Instance + `
`
}

// shellCommands is script without its comment lines (the #! line stays).
func shellCommands(script []byte) []byte {
	var out []byte
	for line := range bytes.Lines(script) {
		if s := bytes.TrimSpace(line); bytes.HasPrefix(s, []byte("#")) && !bytes.HasPrefix(s, []byte("#!")) {
			continue
		}
		out = append(out, line...)
	}
	return out
}

// vmPlist is the VM job. AssociatedBundleIdentifiers names the app in System
// Settings → Login Items, where the owner can see and switch it off.
func vmPlist(l Layout) string {
	x := html.EscapeString
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>` + VMLabel + `</string>
	<key>UserName</key><string>` + ServiceUser + `</string>
	<key>GroupName</key><string>` + ServiceUser + `</string>
	<key>ProgramArguments</key><array><string>/bin/sh</string><string>` + x(l.VMScript()) + `</string></array>
	<key>AssociatedBundleIdentifiers</key><array><string>ai.azaris.desktop</string></array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><true/>
	<key>ThrottleInterval</key><integer>30</integer>
	<key>ExitTimeOut</key><integer>120</integer>
	<key>ProcessType</key><string>Standard</string>
	<key>StandardOutPath</key><string>` + x(l.VMLog()) + `</string>
	<key>StandardErrorPath</key><string>` + x(l.VMLog()) + `</string>
</dict>
</plist>
`
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// fileOps is the filesystem as the installer touches it; tests swap in a
// recorder for chown, which needs root.
type fileOps struct {
	chown func(path string, uid, gid int) error
}

var realOps = fileOps{chown: os.Lchown}

// ensureDir creates path (and parents) and sets its owner and mode.
func (o fileOps) ensureDir(path string, uid, gid int, mode fs.FileMode) error {
	if err := os.MkdirAll(path, mode); err != nil {
		return err
	}
	if fi, err := os.Lstat(path); err != nil {
		return err
	} else if !fi.IsDir() {
		return fmt.Errorf("%s is a link, not a folder", path)
	}
	if err := o.chown(path, uid, gid); err != nil {
		return err
	}
	return os.Chmod(path, mode)
}

// replaceFile puts content at path atomically, through a new file of its own
// (never one, or a link, that was already there).
func replaceFile(path string, content []byte, mode fs.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	_, err = f.Write(content)
	if merr := f.Chmod(mode); err == nil {
		err = merr
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		os.Remove(f.Name())
	}
	return err
}

// ensureLog makes sure path is a regular file of its own, for launchd to
// append to. The folder used to be writable by admins: a link left there,
// symbolic or hard (Setup changes the file's owner), is replaced, not used.
func ensureLog(path string) error {
	fi, err := os.Lstat(path)
	if err == nil && fi.Mode().IsRegular() {
		if st, ok := fi.Sys().(*syscall.Stat_t); ok && st.Nlink == 1 {
			return nil
		}
	}
	if err == nil {
		if err := os.Remove(path); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return err
	}
	return f.Close()
}

// writeFile replaces path with content atomically when it differs, and
// reports whether it changed. Owner and mode are set either way.
func (o fileOps) writeFile(path string, content []byte, uid, gid int, mode fs.FileMode) (bool, error) {
	old, err := os.ReadFile(path)
	changed := err != nil || !bytes.Equal(old, content)
	if changed {
		if err := replaceFile(path, content, mode); err != nil {
			return false, err
		}
	}
	if err := o.chown(path, uid, gid); err != nil {
		return changed, err
	}
	return changed, os.Chmod(path, mode)
}
