package main

import (
	"context"
	"strings"
)

func init() {
	addTool("set_persona", "Save how you come across: your tone, what to call your owner, the role you play. It replaces the whole persona, so send all of it.", func(_ context.Context, s *server, a struct {
		Persona string `json:"persona" doc:"In your own words, like \"You speak formally and call her Coach.\" Empty goes back to none."`
	}) (any, error) {
		return "Saved. New conversations start with it.", s.setPersona(a.Persona)
	})
}

// setPersona replaces what is below the managed part of SOUL.md. The text it
// replaces stays in the file's history.
func (s *server) setPersona(text string) error {
	files := s.workspace.files
	text = strings.TrimSpace(text)
	if len(text) > 8000 {
		return plainError("Keep the persona under 8,000 characters.")
	}
	if strings.Contains(text, soulStartPrefix) || strings.Contains(text, soulEnd) {
		return plainError("Send only the persona, without the identity block.")
	}
	files.mu.Lock()
	defer files.mu.Unlock()
	files.observe("SOUL.md")
	doc, err := files.load("SOUL.md")
	if err != nil {
		return err
	}
	if doc.Content = text; text != "" {
		doc.Content += "\n"
	}
	if err := files.save(doc); err != nil {
		return err
	}
	s.publish(map[string]any{"type": "memory"})
	defer files.see(doc.File)
	return files.record(doc.File, doc.Content, "agent")
}
