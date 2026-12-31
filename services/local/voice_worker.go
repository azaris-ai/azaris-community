package main

// The process a speech model runs in. It is started when it is first needed,
// kept while somebody talks, and ended after a while of silence, because a
// loaded model takes about as much memory as two agents.

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"time"
)

//go:embed voice_worker.py
var voiceProgram string

const (
	voiceUser    = agentUserBase - 2 // nobody else's
	voiceIdle    = 10 * time.Minute
	voiceJobTime = 90 * time.Second // with loading the model
	voiceAnswer  = 32 << 20
)

const (
	errVoiceMemory = plainError("Docker doesn't have enough free memory for voice. Give Docker more memory in its settings, or stop something else, then try again.")
	errVoiceBroken = plainError("Voice stopped working. Try again. If it happens again, Docker may need more memory.")
)

type voiceWorker struct {
	kind    string
	memory  int // MB it takes to load
	command func() *exec.Cmd
	turn    chan struct{} // one job at a time; the rest is for who has it
	cmd     *exec.Cmd
	in      io.WriteCloser
	out     *bufio.Reader
	idle    *time.Timer
}

func newVoiceWorker(kind string, memory int) *voiceWorker {
	return &voiceWorker{kind: kind, memory: memory, turn: make(chan struct{}, 1)}
}

// voiceCommand runs the worker with no keys and as nobody's user.
func voiceCommand(ctx context.Context, kind, folder string) *exec.Cmd {
	threads := strconv.Itoa(max(1, min(4, runtime.NumCPU())))
	cmd := exec.CommandContext(ctx, hermesPython, "-I", "-c", voiceProgram, kind, folder, threads)
	cmd.Env = []string{"PATH=/usr/local/bin:/usr/bin:/bin", "LANG=C.UTF-8", "HOME=/nonexistent", "PYTHONDONTWRITEBYTECODE=1"}
	if os.Geteuid() == 0 {
		setUser(cmd, voiceUser)
	}
	return cmd
}

type voiceReply struct {
	Bytes  int    `json:"bytes"`
	Ready  bool   `json:"ready"`
	Failed bool   `json:"failed"`
	Text   string `json:"text"`
	Rate   int    `json:"rate"`
	Cut    bool   `json:"cut"` // a recording went on for longer than was asked for
}

// do gives the worker one job. When nobody waits for the answer any more, the
// job still ends by itself: starting the model again would take longer.
func (w *voiceWorker) do(ctx context.Context, ask map[string]any, body []byte) (voiceReply, []byte, error) {
	select {
	case w.turn <- struct{}{}:
	case <-ctx.Done():
		return voiceReply{}, nil, ctx.Err()
	}
	type result struct {
		reply voiceReply
		sound []byte
		err   error
	}
	done := make(chan result, 1)
	go func() {
		defer func() { <-w.turn }()
		var r result
		r.reply, r.sound, r.err = w.work(ask, body)
		done <- r
	}()
	select {
	case r := <-done:
		return r.reply, r.sound, r.err
	case <-ctx.Done():
		return voiceReply{}, nil, ctx.Err()
	}
}

func (w *voiceWorker) work(ask map[string]any, body []byte) (voiceReply, []byte, error) {
	if w.idle != nil {
		w.idle.Stop()
	}
	for fresh := w.cmd == nil; ; fresh = true {
		if w.cmd == nil {
			if lessMemory("/proc/meminfo", w.memory) {
				return voiceReply{}, nil, errVoiceMemory
			}
			if err := w.start(); err != nil {
				log.Printf("voice: %s did not start: %v", w.kind, err)
				return voiceReply{}, nil, errVoiceBroken
			}
		}
		reply, sound, err := w.exchange(ask, body)
		if err == nil {
			w.idle = time.AfterFunc(voiceIdle, w.rest)
			if reply.Failed {
				return reply, nil, errVoiceBroken
			}
			return reply, sound, nil
		}
		log.Printf("voice: %s ended: %v", w.kind, err)
		w.end()
		if fresh { // one that had been idle may have ended long ago
			return voiceReply{}, nil, errVoiceBroken
		}
	}
}

func (w *voiceWorker) start() error {
	cmd := w.command()
	cmd.Dir, cmd.Stderr, cmd.WaitDelay = "/", io.Discard, 5*time.Second
	setProcessGroup(cmd)
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	w.cmd, w.in, w.out = cmd, in, bufio.NewReaderSize(out, 64<<10)
	reply, _, err := w.read()
	if err == nil && !reply.Ready {
		err = errors.New("unexpected answer")
	}
	if err != nil {
		w.end()
	}
	return err
}

func (w *voiceWorker) exchange(ask map[string]any, body []byte) (voiceReply, []byte, error) {
	ask["bytes"] = len(body)
	head, err := json.Marshal(ask)
	if err != nil {
		return voiceReply{}, nil, err
	}
	if _, err := w.in.Write(append(head, '\n')); err != nil {
		return voiceReply{}, nil, err
	}
	if len(body) > 0 {
		if _, err := w.in.Write(body); err != nil {
			return voiceReply{}, nil, err
		}
	}
	return w.read()
}

func (w *voiceWorker) read() (reply voiceReply, body []byte, err error) {
	cmd := w.cmd
	late := time.AfterFunc(voiceJobTime, func() { signalGroup(cmd, true) })
	defer late.Stop()
	line, err := w.out.ReadBytes('\n')
	if err != nil {
		return reply, nil, err
	}
	if json.Unmarshal(line, &reply) != nil || reply.Bytes < 0 || reply.Bytes > voiceAnswer {
		return reply, nil, errors.New("unexpected answer")
	}
	body = make([]byte, reply.Bytes)
	_, err = io.ReadFull(w.out, body)
	return reply, body, err
}

// end stops the process. The caller has the turn.
func (w *voiceWorker) end() {
	if w.cmd == nil {
		return
	}
	w.in.Close()
	signalGroup(w.cmd, true)
	_ = w.cmd.Wait()
	w.cmd, w.in, w.out = nil, nil, nil
}

// rest gives the memory back, unless somebody just asked for something.
func (w *voiceWorker) rest() {
	select {
	case w.turn <- struct{}{}:
		w.end()
		<-w.turn
	default:
	}
}

// stop ends the worker once its job is done.
func (w *voiceWorker) stop() {
	w.turn <- struct{}{}
	w.end()
	<-w.turn
}
