//go:build azarisd_dev

package main

import (
	"context"
	"flag"
	"log"
	"os"
	"strings"
	"sync"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostinstall"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostipc"
	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostruntime"
)

// Dev builds only (`go build -tags azarisd_dev`): run against an unsigned or
// ad-hoc signed app, and (with -dev-start-vm) as yourself with no
// LaunchDaemons, the daemon creating and starting the VM itself. Never
// shipped: build-host.mjs compiles azarisd without the tag.
type devOptions struct {
	requirement *string
	skipFuses   *bool
	startVM     *bool
	anyTun      *bool
}

func addDevFlags(fs *flag.FlagSet) devOptions {
	return devOptions{
		requirement: fs.String("dev-requirement", hostipc.ReleaseRequirement, "csreq the caller must satisfy (dev builds only)"),
		skipFuses:   fs.Bool("dev-skip-fuses", false, "don't check the caller's Electron fuses (dev builds only)"),
		startVM:     fs.Bool("dev-start-vm", false, "create and start the VM from this process, as the current user (dev builds only)"),
		anyTun:      fs.Bool("dev-any-tunnel", false, "accept any ws(s) tunnel URL in host.pair, e.g. a local gateway (dev builds only)"),
	}
}

func (d devOptions) verifier() hostipc.Verifier {
	log.Printf("azarisd: DEV BUILD — caller requirement %q, fuse check %v", *d.requirement, !*d.skipFuses)
	return hostipc.CodeVerifier{Requirement: *d.requirement, SkipFuseCheck: *d.skipFuses}
}

func (d devOptions) startsVM() bool { return *d.startVM }

func (d devOptions) anyTunnel() bool { return *d.anyTun }

// devStartVM is the VM job's work (hostinstall vmScript) done in-process:
// render the template, create the data disk and the VM if missing, start it.
func devStartVM(rt *hostRuntime) func(context.Context) error {
	var mu sync.Mutex
	return func(ctx context.Context) error {
		mu.Lock()
		defer mu.Unlock()
		mem, cpus := hostSize(ctx)
		tmpl, err := hostruntime.RenderTemplate(hostruntime.SizeVM(mem, cpus, hostinstall.DataDisk))
		if err != nil {
			return err
		}
		if err := os.MkdirAll(rt.layout.LimaHome(), 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(rt.layout.Template(), []byte(tmpl), 0o644); err != nil {
			return err
		}
		out, err := execRunner(ctx, rt.lima.Limactl, "disk", "list", "-q")
		if err != nil {
			return err
		}
		if !strings.Contains("\n"+string(out), "\n"+hostinstall.DataDisk+"\n") {
			if _, err := execRunner(ctx, rt.lima.Limactl, "disk", "create", hostinstall.DataDisk, "--size", "100GiB", "--format", "raw"); err != nil {
				return err
			}
		}
		return rt.lima.Start(ctx, rt.layout.Template())
	}
}
