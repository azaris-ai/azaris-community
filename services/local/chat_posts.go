package main

// Which of the agent's messages in a group hold nobody else's words. The owner
// can reply to one long after its chat ended, and the reply brings its text
// along. One that isn't listed here may repeat what a guest wrote.

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
)

const postsKept = 2000 // for each channel

func (s *chatStore) postsPath() string { return filepath.Join(s.dir, "own-posts.json") }

// loadPosts reads the list. Without it a reply to an old message only gets
// fewer tools, so trouble here never keeps the chats from opening.
func (s *chatStore) loadPosts() {
	raw, err := os.ReadFile(s.postsPath())
	if err == nil {
		err = json.Unmarshal(raw, &s.posts)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("chats: could not read which messages are the agent's own (%T)", err)
	}
	if s.posts == nil {
		s.posts = map[string][]string{}
	}
}

func (c *chats) keepPosts(source string, ids ...string) {
	if len(ids) == 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	list := append(c.store.posts[source], ids...)
	c.store.posts[source] = slices.Clone(list[max(len(list)-postsKept, 0):])
	if c.store.dir == "" {
		return
	}
	raw, err := json.Marshal(c.store.posts)
	if err == nil {
		err = writePrivateFile(c.store.postsPath(), raw)
	}
	if err != nil {
		log.Printf("chats: could not save which messages are the agent's own (%T)", err)
	}
}

func (c *chats) ownPost(source, id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Contains(c.store.posts[source], id)
}

// onlyOwner reports whether nobody but the owner has written in a shared chat.
func (c *chats) onlyOwner(chat string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	rec := c.store.chats[chat]
	return rec != nil && rec.OwnWords
}
