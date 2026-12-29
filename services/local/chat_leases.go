package main

import (
	"context"
	"log"
	"path/filepath"
	"time"
)

// dropLeases frees the chats that a gateway held when it was killed. It holds
// each for five minutes, and Hermes lets go earlier only when it can see that
// the holder is gone, which it can't from another container. Everything that
// ran in this one's last life ended with it.
func (m *managedRuntime) dropLeases() {
	if containerManaged != "yes" || m.leasesDropped {
		return
	}
	m.leasesDropped = true
	ctx, cancel := context.WithTimeout(m.ctx, 15*time.Second)
	defer cancel()
	if out, err := m.python(ctx, dropLeasesScript, filepath.Join(m.hermesHome, "state.db")).CombinedOutput(); err != nil {
		log.Printf("managed: a chat cut off by the restart may take five minutes to go on: %s", limitText(string(out), 200))
	}
}

const dropLeasesScript = `
import os, sqlite3, sys
if os.path.exists(sys.argv[1]):
    db = sqlite3.connect(sys.argv[1], timeout=5)
    for table in ("session_turn_leases", "compression_locks"):
        if db.execute("SELECT 1 FROM sqlite_master WHERE name = ?", (table,)).fetchone():
            db.execute("DELETE FROM " + table)
    db.commit()
`
