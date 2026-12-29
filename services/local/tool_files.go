package main

import "context"

func init() {
	addTool("send_file", "Give your owner a file from your home folder. It appears in the chat you are answering in, and under Documents. In a reply you can use a MEDIA line instead.", sendFile)
}

func sendFile(ctx context.Context, s *server, a struct {
	Path string `json:"path" doc:"The file's full path."`
	inChat
}) (any, error) {
	t, err := s.chats.turnFor(a.ChatID)
	if err != nil {
		return nil, err
	}
	if !agentPath(a.Path) {
		return nil, plainError("Give the file's full path.")
	}
	file, err := s.deliver(ctx, t.chat, a.Path)
	if err != nil {
		return nil, err
	}
	t.addFile(file)
	return file.Name + " is in the chat now.", nil
}

func (t *turn) addFile(file chatFile) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.reply.Files = append(t.reply.Files, file)
	t.touch()
}
