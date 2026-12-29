package main

// Files on the owner's email. The mail script holds the mailbox's password and
// can't see the agent's computer, so this server carries the bytes between the
// two. It reads what is attached before the owner is asked: what they say yes
// to is what goes out.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
	"time"
)

const (
	mailFilesMax    = 25 << 20 // all of them together
	mailFilesMost   = 20
	mailScriptLimit = 48 << 20 // one saved file, as text
	mailSaveTool    = "email_save_attachment"
	mailFolder      = "from-email"
)

type mailFile struct {
	Name string `json:"name"`
	Data []byte `json:"data"`
}

// mailAttachments puts the files a call names by path in their place.
func (h *appsHub) mailAttachments(ctx context.Context, s *server, args map[string]any) error {
	given := args["attachments"]
	delete(args, "attachments")
	var paths []string
	switch given := given.(type) {
	case nil:
	case string:
		paths = append(paths, given)
	case []any:
		for _, one := range given {
			where, _ := one.(string)
			paths = append(paths, where)
		}
	default:
		return plainError("attachments is a list of paths on your computer.")
	}
	if len(paths) > mailFilesMost {
		return plainError(fmt.Sprintf("One email can carry up to %d files. Put them in a zip file.", mailFilesMost))
	}
	var files []mailFile
	left := int64(mailFilesMax)
	for _, where := range paths {
		if where = strings.TrimSpace(where); where == "" {
			return plainError("attachments is a list of paths on your computer.")
		}
		file, err := readMailFile(ctx, s, where, left)
		if err != nil {
			return err
		}
		left -= int64(len(file.Data))
		files = append(files, file)
	}
	if files != nil {
		args["attachments"] = files
	}
	return nil
}

func readMailFile(ctx context.Context, s *server, where string, left int64) (mailFile, error) {
	m, ok := s.backend.(*managedRuntime)
	if !ok {
		return mailFile{}, plainError(computerOffMessage)
	}
	if !agentPath(where) {
		where = path.Join(m.home(), where)
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	name, size, f, err := m.openAgentFile(ctx, where)
	switch {
	case errors.Is(err, errComputerOff):
		return mailFile{}, plainError(computerOffMessage)
	case err != nil:
		return mailFile{}, plainError("There is no file at " + oneLine(where, 300) + " on your computer that can be attached.")
	}
	defer f.Close()
	if size > left {
		return mailFile{}, plainError("The attachments are bigger than 25 MB together, more than an email can carry. Send a link instead, or fewer files.")
	}
	data, err := io.ReadAll(io.LimitReader(f, size+1))
	if err != nil || int64(len(data)) != size {
		return mailFile{}, plainError("The file at " + oneLine(where, 300) + " changed while it was read. Try again.")
	}
	return mailFile{fileName(name), data}, nil
}

// keepMailFile saves an attachment on the agent's computer.
func (h *appsHub) keepMailFile(ctx context.Context, s *server, file mailFile) (mcpResult, error) {
	m, ok := s.backend.(*managedRuntime)
	if !ok || m.disk() == nil {
		return mcpResult{}, plainError(computerOffMessage)
	}
	d := m.disk()
	to, release, err := s.agents.mac.land(ctx, d, s.id, path.Join(m.home(), mailFolder), macSafeName(file.Name))
	if err == nil {
		defer release()
		err = d.write(ctx, to, strings.NewReader(string(file.Data)), int64(len(file.Data)))
	}
	if err != nil {
		if errors.Is(err, errComputerOff) {
			err = plainError(computerOffMessage)
		}
		return mcpResult{}, err
	}
	return textResult("Saved on your computer: " + to + " (" + humanSize(int64(len(file.Data))) + ")."), nil
}
