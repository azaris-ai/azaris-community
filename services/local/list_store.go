package main

// A small list kept in one JSON file, newest first: what Updates and Review
// use until something better is plugged in behind their interfaces.

import (
	"encoding/json"
	"errors"
	"os"
	"slices"
	"sync"
)

type jsonList[T any] struct {
	mu    sync.Mutex
	path  string // "" keeps it in memory
	limit int
	items []T
}

func openList[T any](path string, limit int) (*jsonList[T], error) {
	l := &jsonList[T]{path: path, limit: limit}
	if path == "" {
		return l, nil
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return l, nil
	}
	if err == nil {
		err = json.Unmarshal(raw, &l.items)
	}
	return l, err
}

func (l *jsonList[T]) all() []T {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]T{}, l.items...)
}

// change saves what fn makes of the list. fn gets a copy; its error leaves
// everything as it was.
func (l *jsonList[T]) change(fn func([]T) ([]T, error)) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	next, err := fn(slices.Clone(l.items))
	if err != nil {
		return err
	}
	if len(next) > l.limit {
		next = next[:l.limit]
	}
	if l.path != "" {
		raw, err := json.Marshal(next)
		if err != nil {
			return err
		}
		if err := writePrivateFile(l.path, raw); err != nil {
			return err
		}
	}
	l.items = next
	return nil
}
