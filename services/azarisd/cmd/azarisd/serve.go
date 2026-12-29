package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostinstall"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostipc"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostruntime"
)

// serveMain is the daemon proper, unprivileged.
func serveMain(args []string) {
	fs := flag.NewFlagSet("azarisd serve", flag.ExitOnError)
	root := fs.String("root", hostinstall.DefaultRoot, "Azaris Host folder")
	logs := fs.String("logs", hostinstall.LogDir, "log folder (the VM job's log is read from here)")
	limactl := fs.String("limactl", "", "limactl to drive (the supervisor passes its root-owned copy)")
	socket := fs.String("socket", "", "Unix socket to serve (default <root>/run/azarisd.sock)")
	dev := addDevFlags(fs)
	_ = fs.Parse(args)
	if os.Geteuid() == 0 {
		log.Fatal("azarisd serve: refusing to run as root (Lima won't, and nothing that reads bundles should); the supervisor starts it as _azarishost")
	}
	if *limactl == "" {
		log.Fatal("azarisd serve: -limactl is required")
	}
	layout := hostinstall.Layout{Root: *root, Logs: *logs}
	if *socket == "" {
		*socket = layout.Socket()
	}
	rt := &hostRuntime{
		lima:       hostruntime.Lima{Limactl: *limactl, Home: layout.LimaHome(), Instance: hostinstall.Instance, DataDisk: hostinstall.DataDisk},
		layout:     layout,
		tunnelKick: make(chan struct{}, 1),
		anyTunnel:  dev.anyTunnel(),
	}
	if dev.startsVM() {
		rt.startVM = devStartVM(rt)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	rt.restart = stop

	go rt.runTunnel(ctx)
	go rt.fenceOnStart(ctx)

	ln, err := listen(*socket)
	if err != nil {
		log.Fatalf("azarisd: %v", err)
	}
	log.Printf("azarisd %s: serving %s (uid %d)", build, *socket, os.Getuid())
	srv := &hostipc.Server{Verifier: dev.verifier(), Verbs: verbs(rt), Build: build, Logf: log.Printf}
	if err := srv.Serve(ctx, ln); err != nil {
		log.Fatalf("azarisd: %v", err)
	}
	_ = os.Remove(*socket)
	log.Printf("azarisd: stopped")
}

// listen replaces a stale socket and opens it to every local user: who may
// do what is decided per connection by the verifier, not by file mode.
func listen(path string) (*net.UnixListener, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	if fi, err := os.Lstat(path); err == nil {
		if fi.Mode()&os.ModeSocket == 0 {
			return nil, &os.PathError{Op: "listen", Path: path, Err: syscall.EEXIST}
		}
		_ = os.Remove(path)
	}
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o666); err != nil {
		ln.Close()
		return nil, err
	}
	return ln, nil
}

func verbs(rt *hostRuntime) map[string]hostipc.Verb {
	v := map[string]hostipc.Verb{
		"status": {MinRole: hostipc.RoleStatus, Handle: func(ctx context.Context, _ hostipc.Peer, _ json.RawMessage) (any, error) {
			return rt.status(ctx), nil
		}},
	}
	for name, verb := range consoleVerbs(rt) {
		v[name] = verb
	}
	return v
}
