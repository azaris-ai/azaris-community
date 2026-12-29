//go:build !azarisd_dev

package main

import (
	"context"
	"flag"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hostipc"
)

// Release builds accept only the Developer ID signed Azaris app with locked
// fuses, and never start the VM themselves (its LaunchDaemon does). There is
// no flag to change either.
type devOptions struct{}

func addDevFlags(*flag.FlagSet) devOptions { return devOptions{} }

func (devOptions) verifier() hostipc.Verifier {
	return hostipc.CodeVerifier{Requirement: hostipc.ReleaseRequirement}
}

func (devOptions) startsVM() bool { return false }

func (devOptions) anyTunnel() bool { return false }

func devStartVM(*hostRuntime) func(context.Context) error { return nil }
