package main

// A password or a key from the owner, through a card only they see. The
// value goes straight to a private file on the agent's computer. It is never
// part of the chat, a log or what the model is sent.

import (
	"context"
	"path"
	"regexp"
	"strings"
	"time"
)

var secretName = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)

// secretVault is where answers go.
type secretVault interface {
	// ready says why a secret can't be kept right now, or nil.
	ready() error
	// keep saves a value and says how the agent uses it.
	keep(ctx context.Context, name, value string) (use string, err error)
}

func (s *server) secretVault() secretVault {
	if s.vault != nil {
		return s.vault
	}
	m, _ := s.backend.(*managedRuntime)
	return computerVault{m}
}

type computerVault struct{ m *managedRuntime }

func (v computerVault) ready() error {
	if v.m == nil || v.m.computer == nil {
		return plainError("You have no computer to keep it on, so don't ask for it.")
	}
	if problem := v.m.computer.problem(); problem != "" {
		return plainError(problem)
	}
	return nil
}

func (v computerVault) keep(ctx context.Context, name, value string) (string, error) {
	file := path.Join(v.m.home(), ".secrets", name)
	if err := v.m.disk().write(ctx, file, strings.NewReader(value), int64(len(value))); err != nil {
		return "", err
	}
	return "Your owner entered it, and it is saved in " + file + `. Read it from there inside a command or a script, like "$(cat ` + file + `)". Never print it, repeat it or copy it into another file.`, nil
}

func init() {
	addTool("request_secret", "Ask your owner for a password or an API key through a private card. You never see the value: it is saved to a file your scripts can read. For a service listed under Integrations, point them there instead.", requestSecret)
}

func requestSecret(ctx context.Context, s *server, a struct {
	Name   string `json:"name" doc:"What to call it, like STRIPE_API_KEY."`
	Reason string `json:"reason" doc:"One sentence for your owner: what it is, what you need it for, and where to find it."`
	inChat
}) (any, error) {
	name := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(a.Name), "-", "_"))
	reason := strings.TrimSpace(a.Reason)
	if !secretName.MatchString(name) || reason == "" {
		return nil, plainError("Use a name like STRIPE_API_KEY, and say what it is for.")
	}
	t, err := s.chats.turnFor(a.ChatID)
	if err != nil {
		return nil, err
	}
	if t.saved.Background {
		return nil, plainError("Your owner isn't in this conversation, so they can't answer a card. Ask them for it the next time you talk.")
	}
	vault := s.secretVault()
	if err := vault.ready(); err != nil {
		return nil, err
	}
	answers := make(chan string, 1)
	key := "secret:" + newUUID()
	t.request(prompt{key: key, secret: true, label: name, detail: limitText(reason, 1000), respond: func(ctx context.Context, value string) bool {
		use := "Your owner chose not to share it. Don't ask again unless they bring it up."
		if value != "" {
			kept, err := vault.keep(ctx, name, value)
			if err != nil {
				return false
			}
			use = kept
		}
		answers <- use
		return true
	}})
	timeout := time.NewTimer(promptTimeout * time.Second)
	defer timeout.Stop()
	select {
	case use := <-answers:
		return use, nil
	case <-timeout.C:
		err = plainError("Your owner hasn't answered. Finish what you can without it.")
	case <-ctx.Done():
		err = ctx.Err()
	case <-t.ctx.Done():
		err = t.ctx.Err()
	}
	t.withdraw(key)
	return nil, err
}
