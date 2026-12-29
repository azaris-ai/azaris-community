package main

// The agent's own log for its owner: Hermes' log files and, when it never got
// that far, what it printed while starting. Keys and tokens are removed
// before anything leaves the server.

import (
	"bytes"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

const (
	logLines = 500
	logTail  = 512 << 10
)

var logFiles = map[string]string{"agent": "agent.log", "errors": "errors.log", "gateway": "gateway.log"}

func init() {
	handle("/api/logs", route{serve: (*server).handleLogs})
}

func (s *server) handleLogs(w http.ResponseWriter, r *http.Request) {
	if !allowMethods(w, r, http.MethodGet) {
		return
	}
	m, ok := s.backend.(*managedRuntime)
	if !ok {
		writeError(w, 403, "Logs need an agent that Azaris runs.")
		return
	}
	name := r.URL.Query().Get("file")
	if name == "" {
		name = "agent"
	}
	var raw []byte
	if name == "startup" {
		raw = m.output.bytes()
	} else {
		file, known := logFiles[name]
		if !known {
			writeError(w, 400, "Choose agent, errors, gateway or startup.")
			return
		}
		err := as(m.user, func() (err error) { raw, err = readTail(filepath.Join(m.hermesHome, "logs"), file); return err })
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			writeError(w, 500, "The log can't be read right now.")
			return
		}
	}
	lines := strings.Split(strings.TrimRight(string(bytes.ToValidUTF8(raw, []byte("?"))), "\n"), "\n")
	if len(lines) > logLines {
		lines = lines[len(lines)-logLines:]
	}
	writeJSON(w, 200, map[string]any{"file": name, "text": redact(strings.Join(lines, "\n"), m.secrets())})
}

func readTail(dir, name string) ([]byte, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, fs.ErrInvalid
	}
	if info.Size() > logTail {
		f.Seek(-logTail, io.SeekEnd)
	}
	raw, err := io.ReadAll(io.LimitReader(f, logTail))
	if i := bytes.IndexByte(raw, '\n'); info.Size() > logTail && i >= 0 {
		raw = raw[i+1:] // the first line was cut
	}
	return raw, err
}

// tailBuffer keeps the end of what a process printed.
type tailBuffer struct {
	mu sync.Mutex
	b  []byte
}

const outputTail = 64 << 10

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.b = append(t.b, p...)
	if len(t.b) > 2*outputTail {
		t.b = append([]byte(nil), t.b[len(t.b)-outputTail:]...)
	}
	return len(p), nil
}

func (t *tailBuffer) start() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.b = nil
}

func (t *tailBuffer) bytes() []byte {
	t.mu.Lock()
	defer t.mu.Unlock()
	return bytes.Clone(t.b)
}

// Shapes of secrets this app didn't store itself. Each keeps group 1.
var secretShapes = []*regexp.Regexp{
	regexp.MustCompile(`(?s)()-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\z)`),
	regexp.MustCompile(`()\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.?[A-Za-z0-9_-]*`),
	regexp.MustCompile(`()\b(?:sk|pk|rk|xai|xox[a-z]|xapp|gh[pousr]|github_pat|glpat|shpat|AIza|AKIA|ya29|npg|hf|ApiKey)[-_.]?[A-Za-z0-9][A-Za-z0-9_\-.]{12,}`),
	regexp.MustCompile(`(?i)(\b(?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{8,}`),
	regexp.MustCompile(`(?i)((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|authorization|cookie)["']?\s*[:=]\s*["']?)[^\s"',;&}]{4,}`),
	regexp.MustCompile(`(?i)([?&](?:key|token|code|state|sig|signature|access_token|api_key)=)[^&\s"']+`),
	regexp.MustCompile(`(://[^/\s:@]+:)[^/\s@]+(?:@)`),
}

const redacted = "[removed]"

// redact removes the secrets it is given and anything shaped like one.
func redact(text string, secrets []string) string {
	for _, s := range secrets {
		if len(s) >= 6 {
			text = strings.ReplaceAll(text, s, redacted)
		}
	}
	for i, shape := range secretShapes {
		with := "${1}" + redacted
		if i == len(secretShapes)-1 {
			with += "@"
		}
		text = shape.ReplaceAllString(text, with)
	}
	return text
}

// secrets are the keys this runtime knows.
func (m *managedRuntime) secrets() (out []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.settings != nil {
		out = append(out, m.settings.APIKey, m.settings.GatewayKey)
		for _, c := range m.settings.Connections {
			out = append(out, c.APIKey)
		}
	}
	return out
}
