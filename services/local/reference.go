package main

import "context"

type attachmentKey struct{}

// Augment only the model request. Honcho should learn from the original user
// message, never from a document or its extracted text.
type referenceBackend struct {
	backend
	docs  *documentStore
	ids   []string
	query string
	// questionLast suits small local models. A hosted model names the chat
	// from the start of its input, so there the owner's words come first.
	questionLast bool
}

func (b referenceBackend) Reply(ctx context.Context, session, prompt string, emit func(string) error) event {
	refs, err := b.docs.references(b.query, b.ids)
	if err != nil {
		return evError("Could not read the reference files. Check Documents before trying again.")
	}
	switch {
	case refs == "":
	case b.questionLast:
		prompt = refs + "\n\nOwner's message:\n" + prompt
	default:
		prompt += "\n\n" + refs
	}
	return b.backend.Reply(ctx, session, prompt, emit)
}
