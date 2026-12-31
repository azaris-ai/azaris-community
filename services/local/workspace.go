package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"sync"
)

type workspace struct {
	// One configuration change at a time. Replies do not hold this: a change
	// that restarts the agent waits for them in managedRuntime.Apply.
	edits       sync.RWMutex
	routineInit sync.Once
	routines    *scheduler
	routineErr  error
	telegram    *telegramBot
	channels    *channelManager
	documents   *documentStore
	skills      http.Handler
	setup       http.Handler
	files       *profileStore
	managed     bool
	configured  func() bool
	onComputer  func(ctx context.Context, command string) (string, error) // as the agent; nil without a computer
}

func randomID() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func newUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b[:])
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

func defaultWorkspace(mode string) *workspace {
	replay := mode == "replay"
	if !replay {
		mode = "external"
	}
	files := newProfileStore("", mode, nil)
	return &workspace{
		channels:  newChannelManager(context.Background(), "", nil),
		documents: newDocumentStore(""), telegram: newTelegram(context.Background(), "", nil),
		configured: func() bool { return !replay },
		skills:     newSkillStore(files),
		files:      files,
		setup: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet {
				writeError(w, 405, "Start managed mode to configure a model.")
				return
			}
			writeJSON(w, 200, map[string]any{"managed": false, "configured": !replay})
		}),
	}
}

func (s *server) configureManaged(ctx context.Context, dir string, port int) error {
	if err := prepareAgent(dir, s.user); err != nil {
		return err
	}
	s.newPath = filepath.Join(dir, managedStateDir, newAgentFile)
	if s.id == defaultAgent && firstRun(dir) {
		s.markNew()
	}
	var runtime *managedRuntime
	restart := func() error { return runtime.Apply() }
	_, offline := os.LookupEnv("AZARIS_LOCAL_HONCHO_SECRET") // Local mode has no internet access
	channelDir := dir
	if offline {
		channelDir = ""
	}
	if err := s.openApps(ctx, dir, offline); err != nil {
		return err
	}
	if err := s.openToolStores(filepath.Join(dir, managedStateDir)); err != nil {
		return err
	}
	if s.id == defaultAgent && !offline {
		if err := s.agents.mac.open(filepath.Join(dir, managedStateDir)); err != nil {
			return err
		}
		s.agents.count.open(ctx, filepath.Join(dir, managedStateDir))
		s.agents.account.open(filepath.Join(dir, managedStateDir))
	}
	entries, ownSocket := map[string]any{}, ""
	if !offline {
		for _, set := range []toolSet{azarisTools{s, agentTools}, appTools{s: s}, macTools{s}, browserTools{s}} {
			socket, err := s.serveTools(ctx, set)
			if err != nil {
				return err
			}
			if socket != "" {
				entries[set.name()] = toolEntry(socket)
			}
			switch {
			case set.name() == toolServer:
				ownSocket = socket
			case set.name() == appsServer && socket != "":
				entries[guestServer] = toolEntry(socket, "guests")
			}
		}
	}
	config := func() (map[string]any, error) {
		entries := maps.Clone(entries)
		if ownSocket != "" && answersCustomers(channelDir) {
			entries[customerServer] = toolEntry(ownSocket, "customers")
		}
		return entries, nil
	}
	files := newProfileStore(filepath.Join(dir, managedHermesDir), "managed", restart)
	files.user = s.user
	err := newSkillStore(files).seed()
	if err != nil {
		return err
	}
	runtime, err = startManaged(ctx, dir, port, config, func(m *managedRuntime) {
		m.user, m.timeZone = s.user, s.agents.owner.zone
		m.beforeRun = func() { s.identify(m, files) }
		if s.agents.learned.url != "" {
			m.recallFrom = ownSocket
		}
		if s.agents.places != nil && !offline {
			m.computer = s.agents.places.computer
		}
		if main, ok := s.agents.slots[0].server.backend.(*managedRuntime); ok && s.id != defaultAgent {
			m.plans = main.plans // nil in Local mode, as for the main agent
		}
	})
	if err != nil {
		return err
	}
	s.backend = runtime
	files.saved, files.scan, files.live = runtime.filesChanged, runtime.scanText, runtime.computer != nil
	if s.id == defaultAgent {
		if err := s.agents.skills.open(runtime.stateDir); err != nil {
			runtime.Shutdown()
			return err
		}
		s.agents.voice.open(ctx, dir, offline)
	}
	s.workspace = &workspace{
		documents: newDocumentStore(dir), managed: true, setup: runtime,
		skills:     s.serveSkills(files, runtime),
		files:      files,
		configured: runtime.configured,
	}
	if runtime.computer != nil {
		s.workspace.onComputer = runtime.onComputer
	}
	runtime.onChange(func() { s.publish(map[string]any{"type": "agent"}) })
	s.workspace.documents.serveAgent(runtime, func() { s.publish(map[string]any{"type": "document"}) })
	s.writeIdentity()
	// Chats come before anything that can start one.
	if s.chats, err = openChats(s, filepath.Join(runtime.stateDir, "chats")); err != nil {
		runtime.Shutdown()
		return err
	}
	s.sendApproved()
	desk := newChannelDesk(s)
	s.workspace.channels = openChannels(ctx, channelDir, s.user, desk, nil)
	s.workspace.channels.notify = s.someoneWrote
	s.workspace.channels.customers = func() {
		go func() {
			if err := restart(); err != nil {
				log.Printf("channels: could not apply the customer setting (%T)", err)
			}
		}()
	}
	if offline {
		s.workspace.telegram = newTelegram(ctx, "", nil)
	} else {
		s.workspace.telegram = newTelegram(ctx, dir, desk)
	}
	if err := s.startRoutines(ctx, dir, "managed"); err != nil {
		s.workspace.channels.Close()
		s.workspace.telegram.Close()
		s.chats.close()
		runtime.Shutdown()
		return err
	}
	s.chats.recover()
	go s.followProfile(ctx)
	return nil
}
