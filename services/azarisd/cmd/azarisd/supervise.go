package main

import (
	"bytes"
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostinstall"
)

// superviseMain is the root supervisor: set the Mac up, then keep
// `azarisd serve` running as _azarishost. Setup runs again before every
// (re)start of the daemon, which is how a damaged install repairs itself.
func superviseMain(args []string) {
	fs := flag.NewFlagSet("azarisd", flag.ExitOnError)
	_ = fs.Parse(args)
	if os.Geteuid() != 0 {
		log.Fatal("azarisd: the supervisor runs as root from launchd (ai.azaris.host.daemon); to run the daemon yourself use `azarisd serve`")
	}
	self, err := os.Executable()
	if err != nil {
		log.Fatalf("azarisd: %v", err)
	}
	self, _ = filepath.EvalSymlinks(self)
	born, _ := os.Stat(self)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	layout := hostinstall.DefaultLayout()
	mem, cpus := hostSize(ctx)
	opts := hostinstall.Options{
		Layout:   layout,
		LimaSrc:  filepath.Join(filepath.Dir(self), "lima"),
		LimaSum:  limaSum,
		Run:      execRunner,
		MemBytes: mem,
		CPUs:     cpus,
	}
	log.Printf("azarisd %s: supervisor starting (%d GiB, %d cores)", build, mem>>30, cpus)

	backoff := time.Second
	for ctx.Err() == nil {
		// An app update replaced this binary (the app then restarts the
		// daemon): exit so launchd starts the new supervisor, whose Setup
		// is the new one. Otherwise the old code would keep setting up.
		if replaced(self, born) {
			log.Printf("azarisd %s: a new build replaced the supervisor; exiting for launchd to start it", build)
			return
		}
		res, err := hostinstall.Setup(ctx, opts)
		if err != nil {
			log.Printf("azarisd: setup: %v", err)
			sleepCtx(ctx, time.Minute)
			continue
		}
		started := time.Now()
		err = runDaemon(ctx, self, layout, res)
		if ctx.Err() != nil {
			break
		}
		if time.Since(started) > time.Minute {
			backoff = time.Second
		}
		log.Printf("azarisd: daemon exited (%v); restarting in %s", err, backoff)
		sleepCtx(ctx, backoff)
		backoff = min(backoff*2, 30*time.Second)
	}
	log.Printf("azarisd: supervisor stopped")
}

// replaced reports whether path is no longer the file the supervisor
// started from. A missing file reads as not replaced: exiting then would
// only have launchd fail to start anything.
func replaced(path string, born os.FileInfo) bool {
	now, err := os.Stat(path)
	if err != nil || born == nil {
		return false
	}
	return !os.SameFile(born, now) || !now.ModTime().Equal(born.ModTime())
}

// daemonCommand is `azarisd serve` as _azarishost: its own uid, gid and
// supplementary groups (root's are dropped), a minimal environment and its
// home as the working directory.
func daemonCommand(self string, l hostinstall.Layout, res hostinstall.Result) *exec.Cmd {
	cmd := exec.Command(self, "serve", "-root", l.Root, "-logs", l.Logs, "-limactl", res.Limactl, "-socket", l.Socket())
	cmd.Dir = l.VMHome()
	cmd.Env = []string{
		"HOME=" + l.VMHome(),
		"USER=" + hostinstall.ServiceUser,
		"LOGNAME=" + hostinstall.ServiceUser,
		"LIMA_HOME=" + l.LimaHome(),
		"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{
		Uid: uint32(res.UID), Gid: uint32(res.GID), Groups: []uint32{uint32(res.GID)},
	}}
	cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
	return cmd
}

// runDaemon runs the daemon until it exits or ctx ends (then SIGTERM, and
// SIGKILL after 15 s).
func runDaemon(ctx context.Context, self string, l hostinstall.Layout, res hostinstall.Result) error {
	cmd := daemonCommand(self, l, res)
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		_ = cmd.Process.Signal(syscall.SIGTERM)
		select {
		case err := <-done:
			return err
		case <-time.After(15 * time.Second):
			_ = cmd.Process.Kill()
			return <-done
		}
	}
}

func execRunner(ctx context.Context, name string, args ...string) ([]byte, error) {
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return stdout.Bytes(), fmt.Errorf("%s %s: %w: %s", filepath.Base(name), strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return stdout.Bytes(), nil
}

// hostSize is the Mac's memory and core count (sysctl), for sizing the VM.
func hostSize(ctx context.Context) (uint64, int) {
	out, err := execRunner(ctx, "/usr/sbin/sysctl", "-n", "hw.memsize", "hw.ncpu")
	if err != nil {
		return 16 << 30, 8
	}
	f := strings.Fields(string(out))
	if len(f) != 2 {
		return 16 << 30, 8
	}
	mem, err1 := strconv.ParseUint(f[0], 10, 64)
	cpus, err2 := strconv.Atoi(f[1])
	if err1 != nil || err2 != nil {
		return 16 << 30, 8
	}
	return mem, cpus
}

func sleepCtx(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}
