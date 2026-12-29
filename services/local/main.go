// Command local serves the Azaris Community web app and its small API on
// 127.0.0.1. With no HERMES_BASE_URL it runs in replay mode (synthetic,
// deterministic replies); with one it relays chat to a Hermes API server.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

// Each Docker image sets one flag at link time. Compose publishes the app
// on host loopback while port forwarding uses a non-loopback peer.
var containerReplay, containerManaged, desktopReplay string

func main() {
	if len(os.Args) > 1 {
		runCommand(os.Args[1], os.Args[2:])
		return
	}
	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	var b backend = replayBackend{delay: 35 * time.Millisecond}
	if cfg.HermesBase != nil {
		b = newHermesBackend(cfg)
	}

	signals, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	bind := "127.0.0.1"
	if desktopReplay == "yes" && (cfg.HermesBase != nil || os.Getenv("AZARIS_MANAGED_DIR") != "" || cfg.DevOrigin != "") {
		log.Fatal("desktop demo only accepts Replay")
	}
	if containerReplay == "yes" {
		if cfg.HermesBase != nil {
			log.Fatal("the Docker demo is replay only")
		}
		bind = "0.0.0.0"
	}
	handler := newServer(cfg, b)
	ctx := handler.agents.lifetime(signals)
	dir := os.Getenv("AZARIS_MANAGED_DIR")
	if containerManaged == "yes" {
		if dir == "" {
			log.Fatal("managed container needs a persistent directory")
		}
		bind = "0.0.0.0"
	}
	if dir != "" {
		if cfg.HermesBase != nil || containerReplay == "yes" {
			log.Fatal("managed, external and replay configurations cannot be combined")
		}
		if err := openSecrets(os.Getenv("AZARIS_KEY_DIR"), dir); err != nil {
			log.Fatalf("saved keys: %v", err)
		}
		if err := handler.agents.openPlaces(ctx, dir); err != nil {
			log.Fatalf("managed folders: %v", err)
		}
		if err := handler.agents.learned.open(os.Getenv("AZARIS_MEMORY"), filepath.Join(dir, managedStateDir), "/run/memory"); err != nil {
			log.Printf("learned: off, because its files could not be opened: %v", err) // the rest works without
		}
		if err := handler.configureManaged(ctx, dir, managedGatewayPort); err != nil {
			log.Fatalf("managed gateway setup: %v", err)
		}
		if err := handler.agents.restore(ctx, dir); err != nil {
			handler.agents.shutdown()
			log.Fatalf("load agents: %v", err)
		}
		if err := handler.sessions.open(filepath.Join(dir, managedStateDir)); err != nil {
			handler.agents.shutdown()
			log.Fatalf("load sign-ins: %v", err)
		}
	}
	if cfg.HermesBase != nil {
		handler.keepExternalChats()
	}
	if b.Mode() != "replay" || dir != "" {
		if link, err := handler.sessions.link(firstLinkLife); err == nil {
			log.Printf("Open Azaris with this link. It works once: %s", link)
		}
	}
	defer handler.agents.shutdown()
	addr := net.JoinHostPort(bind, strconv.Itoa(cfg.Port))
	srv := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		// No WriteTimeout: chat replies are long-lived SSE streams (capped per turn instead).
		BaseContext: func(net.Listener) context.Context { return ctx }, // shutdown ends open streams
	}
	if handler.workspace.managed {
		log.Printf("Azaris local workspace on http://127.0.0.1:%d (managed Hermes)", cfg.Port)
	} else {
		logStartup(cfg, net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.Port)))
	}

	errc := make(chan error, 3)
	if handler.workspace.managed && handler.workspace.channels.dir != "" && os.Getenv("AZARIS_CHANNEL_HOOKS") == "1" {
		hooks := &http.Server{Addr: net.JoinHostPort(bind, "3213"), Handler: http.HandlerFunc(handler.agents.receiveWhatsApp), ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 15 * time.Second, MaxHeaderBytes: 16 << 10}
		defer hooks.Close()
		go func() { errc <- hooks.ListenAndServe() }()
	}
	if learned := handler.agents.learned; learned.url != "" {
		learned.start(ctx)
		bridge := &http.Server{Addr: net.JoinHostPort(bind, "3214"), Handler: http.HandlerFunc(learned.serveBridge), ReadTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10,
			BaseContext: func(net.Listener) context.Context { return ctx }}
		defer bridge.Close()
		go func() { errc <- bridge.ListenAndServe() }()
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatalf("listen: %v", err)
	}
	if desktopReplay == "yes" {
		// Tell the desktop parent only after we own the port. EOF also covers a parent crash.
		fmt.Println("replay-ready")
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			stop()
		}()
	}
	go func() { errc <- srv.Serve(listener) }()
	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server: %v", err)
		}
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}
}

// keepExternalChats saves the chats of an agent this app does not run, in
// AZARIS_DATA_DIR or this user's settings folder.
func (s *server) keepExternalChats() {
	dir := os.Getenv("AZARIS_DATA_DIR")
	if dir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			log.Print("Chats are kept until this app stops: no settings folder for this user. Set AZARIS_DATA_DIR to keep them.")
			return
		}
		dir = filepath.Join(base, "azaris-community")
	}
	if err := s.sessions.open(dir); err != nil {
		log.Printf("You will need a new sign-in link after each restart: %v", err)
	}
	saved, err := openChats(s, filepath.Join(dir, "chats"))
	if err != nil {
		log.Printf("Chats are kept until this app stops: %v. Set AZARIS_DATA_DIR to keep them.", err)
		return
	}
	s.agents.preferences.open(filepath.Join(dir, preferencesFile))
	s.chats = saved
	s.chats.recover()
}
