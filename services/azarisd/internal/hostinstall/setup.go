package hostinstall

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostruntime"
)

// Options configure Setup.
type Options struct {
	Layout Layout
	// LimaSrc is the Lima that ships inside the app
	// (Contents/Resources/host/lima): bin/limactl signed with the
	// virtualization entitlement, share/lima, a VERSION file and the
	// MANIFEST of all of them.
	LimaSrc string
	// LimaSum is the MANIFEST's SHA-256, built into this binary: the app's
	// folder belongs to the user who installed it, so what root copies from
	// it is checked first.
	LimaSum string
	Run     Runner
	// MemBytes and CPUs are the Mac's, for sizing the VM.
	MemBytes uint64
	CPUs     int
	// DiskTotal is the size of the Mac's disk, for sizing a new data disk
	// (0 = read it from the volume holding Layout.Root).
	DiskTotal uint64

	ops fileOps // zero value = real filesystem
}

// Result is what the supervisor needs to start the unprivileged daemon.
type Result struct {
	UID, GID int
	Limactl  string
}

// Status is setup.json: the last setup attempt, readable by the app even
// when the unprivileged daemon isn't up (setup failed).
type Status struct {
	Step  string    `json:"step"` // user | folders | runtime | vm_job | done
	Error string    `json:"error,omitempty"`
	At    time.Time `json:"at,omitzero"`
}

var versionRe = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.+_-]{0,40}$`)

// Setup makes this Mac ready to host: the service account, the folders, a
// root-owned Lima, the VM template and the VM's LaunchDaemon, loaded. It
// never touches a running VM's disks, and repeating it changes nothing that
// is already right. It must run as root.
func Setup(ctx context.Context, o Options) (res Result, err error) {
	ops := o.ops
	if ops.chown == nil {
		ops = realOps
	}
	l := o.Layout
	step := "user"
	defer func() {
		st := Status{Step: step, At: time.Now().UTC()}
		if err != nil {
			st.Error = err.Error()
		} else {
			st.Step = "done"
		}
		writeStatus(l, st)
	}()

	uid, gid, err := EnsureUser(ctx, o.Run, l.VMHome())
	if err != nil {
		return res, err
	}
	res.UID, res.GID = uid, gid

	step = "folders"
	for _, d := range []struct {
		path     string
		uid, gid int
		mode     os.FileMode
	}{
		{l.Root, 0, 0, 0o755},
		{filepath.Join(l.Root, "lima"), 0, 0, 0o755},
		// The socket's directory: the daemon (as _azarishost) creates the
		// socket; any local user may connect, the peer check decides.
		{l.RunDir(), uid, 0, 0o755},
		// _azarishost's home: LIMA_HOME, bundles (agents' keys), state.
		{l.VMHome(), uid, gid, 0o700},
		{l.Logs, 0, 80, 0o755}, // anyone may read the logs; root alone adds files
	} {
		if err := ops.ensureDir(d.path, d.uid, d.gid, d.mode); err != nil {
			return res, err
		}
	}
	if err := ensureLog(l.VMLog()); err != nil {
		return res, err
	}
	if err := ops.chown(l.VMLog(), uid, 80); err != nil {
		return res, err
	}

	step = "runtime"
	lima, err := readManifest(o.LimaSrc, o.LimaSum)
	if err != nil {
		return res, err
	}
	version := lima.version
	dst := l.LimaDir(version)
	if _, err := os.Stat(filepath.Join(dst, ".complete")); err != nil {
		// Root's alone until every file has checked out.
		partial := dst + ".partial"
		_ = os.RemoveAll(partial)
		if err := os.Mkdir(partial, 0o700); err != nil {
			return res, err
		}
		tmp := filepath.Join(partial, "lima")
		if err := ops.copyLima(o.LimaSrc, tmp, lima); err != nil {
			_ = os.RemoveAll(partial)
			return res, fmt.Errorf("copy Lima: %w", err)
		}
		if err := os.WriteFile(filepath.Join(tmp, ".complete"), []byte(version+"\n"), 0o644); err != nil {
			return res, err
		}
		_ = os.RemoveAll(dst)
		if err := os.Rename(tmp, dst); err != nil {
			return res, err
		}
		_ = os.RemoveAll(partial)
	}
	res.Limactl = filepath.Join(dst, "bin", "limactl")

	step = "vm_job"
	size := hostruntime.SizeVM(o.MemBytes, o.CPUs, DataDisk)
	tmpl, err := hostruntime.RenderTemplate(size)
	if err != nil {
		return res, err
	}
	// The template only matters when the VM is first created; rewriting it
	// on a later start never resizes an existing VM. Its port forwards and
	// memory reach an existing VM through the VM script, whose change reloads
	// the job.
	if _, err := ops.writeFile(l.Template(), []byte(tmpl), 0, 0, 0o644); err != nil {
		return res, err
	}
	// The data disk's size is in the script, and a changed script restarts
	// the VM: a Mac that has its disk keeps the size it was made with.
	dataGiB := hostruntime.DataDiskGiB
	if _, err := os.Stat(filepath.Join(l.LimaHome(), "_disks", DataDisk)); errors.Is(err, os.ErrNotExist) {
		total := o.DiskTotal
		if total == 0 {
			_, total = hostruntime.MacDisk(l.Root)
		}
		dataGiB = hostruntime.DataDiskGiBFor(total)
	}
	oldScript, _ := os.ReadFile(l.VMScript())
	script := []byte(vmScript(l, res.Limactl, l.Template(), dataGiB, size.MemoryGiB))
	if _, err := ops.writeFile(l.VMScript(), script, 0, 0, 0o755); err != nil {
		return res, err
	}
	// Reworded comments are no reason to restart every agent on the Mac.
	scriptChanged := !bytes.Equal(shellCommands(oldScript), shellCommands(script))
	plistChanged, err := ops.writeFile(l.Plist, []byte(vmPlist(l)), 0, 0, 0o644)
	if err != nil {
		return res, err
	}
	if err := ensureLoaded(ctx, o.Run, l.Plist, plistChanged || scriptChanged); err != nil {
		return res, err
	}
	ensureAutoRestart(ctx, o.Run)
	return res, nil
}

// ensureAutoRestart has the Mac start up by itself after a power cut
// (pmset autorestart), so one left running agents comes back without a
// visit (FileVault still asks for a password at startup first). Best
// effort: a Mac without the setting (a laptop) refuses it.
func ensureAutoRestart(ctx context.Context, run Runner) {
	if out, err := run(ctx, "/usr/bin/pmset", "-g"); err == nil && autoRestartOn(out) {
		return
	}
	if _, err := run(ctx, "/usr/bin/pmset", "-a", "autorestart", "1"); err != nil {
		log.Printf("hostinstall: start after a power cut: %v", err)
	}
}

func autoRestartOn(pmset []byte) bool {
	for _, line := range strings.Split(string(pmset), "\n") {
		if f := strings.Fields(line); len(f) >= 2 && f[0] == "autorestart" {
			return f[1] == "1"
		}
	}
	return false
}

// ensureLoaded loads the VM job. When its plist or program changed (a Lima
// update), a loaded job is reloaded, which restarts the VM: a planned update
// is the only time the supervisor does that.
func ensureLoaded(ctx context.Context, run Runner, plist string, changed bool) error {
	_, err := run(ctx, "/bin/launchctl", "print", "system/"+VMLabel)
	loaded := err == nil
	if loaded && !changed {
		return nil
	}
	if loaded {
		_, _ = run(ctx, "/bin/launchctl", "bootout", "system/"+VMLabel)
		// bootout returns while the VM is still powering off (up to its
		// ExitTimeOut); a bootstrap before it's gone fails with exit 5 and
		// leaves the agents down a minute longer.
		deadline := time.Now().Add(vmGoneWait)
		for time.Now().Before(deadline) && ctx.Err() == nil {
			if _, err := run(ctx, "/bin/launchctl", "print", "system/"+VMLabel); err != nil {
				break
			}
			sleepFor(ctx, loadPoll)
		}
	}
	var err2 error
	for try := 0; try < 5 && ctx.Err() == nil; try++ {
		if _, err2 = run(ctx, "/bin/launchctl", "bootstrap", "system", plist); err2 == nil {
			return nil
		}
		sleepFor(ctx, 2*loadPoll)
	}
	return fmt.Errorf("load %s: %w", VMLabel, err2)
}

// vmGoneWait outlasts the VM job's ExitTimeOut; loadPoll paces the waits
// (tests shorten it).
var (
	vmGoneWait = 150 * time.Second
	loadPoll   = time.Second
)

func sleepFor(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

func writeStatus(l Layout, st Status) {
	b, _ := json.Marshal(st)
	_ = replaceFile(l.SetupStatus(), append(b, '\n'), 0o644)
}

// ReadStatus reads setup.json (zero Status if there is none).
func ReadStatus(l Layout) Status {
	var st Status
	b, err := os.ReadFile(l.SetupStatus())
	if err == nil {
		_ = json.Unmarshal(b, &st)
	}
	return st
}
