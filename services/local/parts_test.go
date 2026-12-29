package main

import (
	"context"
	"io"
	"time"
)

// The parts of the server, started on their own.

const grokAPIPath = "/api/subscriptions/supergrok"

func newManaged(ctx context.Context, dir string, mcpConfig func() (map[string]any, error)) (*managedRuntime, error) {
	return startManaged(ctx, dir, managedGatewayPort, mcpConfig)
}

func (c *grokLogin) start() (int, string) { return c.startIn(false) }

func (s *server) speakMCP(ctx context.Context, in io.Reader, out io.Writer) {
	speakMCP(ctx, azarisTools{s, agentTools}, in, out)
}

func newScheduler(ctx context.Context, dir, mode string, run func(context.Context, string) (string, error)) (*scheduler, error) {
	return newSchedulerClock(ctx, dir, mode, run, time.Now)
}

func newSchedulerClock(ctx context.Context, dir, mode string, run func(context.Context, string) (string, error), now func() time.Time) (*scheduler, error) {
	return startScheduler(ctx, dir, mode, run, now, nil, nil, nil)
}

func (s *scheduler) setDelivery(fn func(context.Context, string, string) error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deliver = fn
}
