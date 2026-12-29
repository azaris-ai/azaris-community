package main

// The agent's own safety check, asked about text the owner is about to put in
// its files. A flagged line stops it from reading some of them, so the page
// says so first. It is advice: a check that can't run finds nothing.

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"
)

type scanFinding struct {
	ID      string `json:"id"`
	Excerpt string `json:"excerpt"`
}

const scanProgram = `import json, sys
sys.path.insert(0, '/opt/hermes')
from approval import threat_patterns as checks
text = sys.stdin.read()
found = []
for name in checks.scan_for_threats(text, 'context'):
    line = ''
    if name.startswith('invisible_unicode_'):
        line = 'An invisible character (' + name[18:] + ')'
    for pattern, other in checks._COMPILED['context']:
        hit = pattern.search(text) if other == name else None
        if hit:
            start = text.rfind('\n', 0, hit.start()) + 1
            end = text.find('\n', hit.end())
            line = ' '.join(text[start:end if end >= 0 else len(text)].split())
            if len(line) > 160:
                line = ' '.join(hit.group().split())[:160]
            break
    found.append({'id': name, 'excerpt': line or name.replace('_', ' ')})
print(json.dumps(found))
`

func init() {
	handle("/api/files/scan", route{serve: func(s *server, w http.ResponseWriter, r *http.Request) { s.workspace.files.serveScan(w, r) }})
}

func (m *managedRuntime) scanText(text string) (found []scanFinding) {
	if _, err := os.Stat(hermesPython); err != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(m.ctx, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, hermesPython, "-I", "-c", scanProgram)
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=/nonexistent", "LANG=C.UTF-8", "PYTHONDONTWRITEBYTECODE=1"}
	cmd.Stdin = strings.NewReader(text)
	setProcessGroup(cmd)
	runAs(m.user, cmd)
	if out, err := cmd.Output(); err != nil || json.Unmarshal(out, &found) != nil {
		return nil
	}
	return found
}

func (p *profileStore) serveScan(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodPost) {
		return
	}
	var req struct {
		Text string `json:"text"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, profileLimit*6+1024)).Decode(&req) != nil || len(req.Text) > profileLimit {
		writeError(w, 400, "Send the text to check, up to 64 KB.")
		return
	}
	found := []scanFinding{}
	if p.scan != nil && strings.TrimSpace(req.Text) != "" {
		found = append(found, p.scan(req.Text)...)
	}
	writeJSON(w, 200, map[string]any{"findings": found})
}
