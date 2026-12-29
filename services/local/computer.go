package main

// The agents' computer: a second container where every command, script and
// file of an agent lives. It holds no keys, can't reach this server or the
// owner's network, and gives each agent its own Unix user. Hermes logs in to
// it with its own SSH backend; this file makes the keys both sides need and
// lets the server reach an agent's files, always with that agent's rights.
// See docs/hermes.md and SECURITY.md.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	computerPort = "2222"
	linkDir      = "/run/link" // a small volume both containers mount; read-only over there
	keyFile      = "computer"  // in the agent's ~/.ssh: only that agent logs in with it
	noFirewall   = "azaris-computer: no-firewall"
)

const (
	computerOffMessage      = "Your agent's computer isn't running, so commands and files are off. To set it up, quit Azaris and open it again. If you run Azaris from its source, run make live."
	computerFirewallMessage = "Your agent's computer can't protect your network on this Docker, so commands and files are off. See docs/hermes.md."
)

var (
	errComputerOff  = errors.New(computerOffMessage)
	hostNamePattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}$`)
)

type agentComputer struct {
	host string // the container's name on the private network
	keys string // root-only: the host key and the server's own key
	mu   sync.Mutex
	// The last look at the computer. It is looked at again after a few seconds.
	checked time.Time
	trouble string
}

// openComputer makes the keys once and publishes the public ones, and the
// computer's own host key, on every start.
func openComputer(ctx context.Context, state, address string) (*agentComputer, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil || port != computerPort || !hostNamePattern.MatchString(host) {
		return nil, errors.New("AZARIS_COMPUTER must be a name and port 2222")
	}
	c := &agentComputer{host: host, keys: filepath.Join(state, "computer")}
	if err := ownFolder(c.keys, 0, 0o700); err != nil {
		return nil, err
	}
	if err := ownFolder(agentRunDir, 0, 0o711); err != nil {
		return nil, err
	}
	if err := ownFolder(filepath.Join(agentRunDir, "ssh"), 0, 0o700); err != nil {
		return nil, err
	}
	for _, name := range []string{"host", "server"} {
		if err := makeKey(ctx, filepath.Join(c.keys, name)); err != nil {
			return nil, err
		}
	}
	hostPub, err := publicKey(filepath.Join(c.keys, "host"))
	if err != nil {
		return nil, err
	}
	if err := publish(agentRunDir, "known_hosts", "["+c.host+"]:"+computerPort+" "+hostPub+"\n", 0o644); err != nil {
		return nil, err
	}
	serverPub, err := publicKey(filepath.Join(c.keys, "server"))
	if err != nil {
		return nil, err
	}
	private, err := os.ReadFile(filepath.Join(c.keys, "host"))
	if err != nil {
		return nil, err
	}
	for _, f := range []struct {
		name, text string
		mode       fs.FileMode
	}{
		{"host", string(private), 0o600},
		{"root.pub", `restrict,command="/usr/local/bin/azaris computer-ctl" ` + serverPub + "\n", 0o644},
		{"ready", "1\n", 0o644},
	} {
		if err := publish(linkDir, f.name, f.text, f.mode); err != nil {
			return nil, err
		}
	}
	return c, nil
}

// makeKey makes an SSH key pair at path unless there is one.
func makeKey(ctx context.Context, path string) error {
	if _, err := publicKey(path); err == nil {
		if _, err := os.Stat(path); err == nil {
			return nil
		}
	}
	os.Remove(path)
	os.Remove(path + ".pub")
	out, err := exec.CommandContext(ctx, "ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "azaris", "-f", path).CombinedOutput()
	if err != nil {
		return fmt.Errorf("make a key: %s", limitText(string(out), 200))
	}
	return nil
}

// publicKey is "ssh-ed25519 AAAA…", without the comment.
func publicKey(path string) (string, error) {
	raw, err := os.ReadFile(path + ".pub")
	if err != nil {
		return "", err
	}
	f := strings.Fields(string(raw))
	if len(f) < 2 || f[0] != "ssh-ed25519" {
		return "", errors.New("unexpected public key")
	}
	return f[0] + " " + f[1], nil
}

// publish replaces a file others read, in one step, if it changed.
func publish(dir, name, text string, mode fs.FileMode) error {
	if holds(filepath.Join(dir, name), []byte(text), mode) {
		return nil
	}
	tmp := filepath.Join(dir, "."+name+".new")
	os.Remove(tmp)
	if err := os.WriteFile(tmp, []byte(text), 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, mode); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, name))
}

// admit lets an agent log in as its own user. The server never does: a login
// runs the agent's startup files, which could answer in its place. The
// computer reads the key file at each login, so it needs no restart.
func (c *agentComputer) admit(ctx context.Context, u *agentUser, hermesHome string) error {
	key := filepath.Join(c.keys, u.name())
	if err := makeKey(ctx, key); err != nil {
		return err
	}
	private, err := os.ReadFile(key)
	if err != nil {
		return err
	}
	err = as(u, func() error {
		dir := filepath.Join(hermesHome, ".ssh")
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
		return writePrivateFile(filepath.Join(dir, keyFile), private)
	})
	if err != nil {
		return err
	}
	agentPub, err := publicKey(key)
	if err != nil {
		return err
	}
	return publish(linkDir, u.name()+".pub", agentPub+"\n", 0o644)
}

// expel ends every login of a deleted agent and empties its folder. Its key
// is gone first, so nothing can log in again meanwhile.
func (c *agentComputer) expel(ctx context.Context, u *agentUser) error {
	for _, path := range []string{filepath.Join(linkDir, u.name()+".pub"), filepath.Join(c.keys, u.name()), filepath.Join(c.keys, u.name()+".pub")} {
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return c.control(ctx, "wipe", u)
}

// stop ends everything the agent left running on its computer.
func (c *agentComputer) stop(ctx context.Context, u *agentUser) error {
	return c.control(ctx, "stop", u)
}

func (c *agentComputer) control(ctx context.Context, verb string, u *agentUser) error {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	out, err := c.ssh(ctx, verb+" "+u.name()).Output()
	if err != nil || strings.TrimSpace(string(out)) != "ok" {
		return errComputerOff
	}
	return nil
}

// ssh gives the computer one order, which controlComputer there carries out.
// The connection stays open for a few minutes, through a socket only root can
// use.
func (c *agentComputer) ssh(ctx context.Context, order string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "ssh", "-T",
		"-i", filepath.Join(c.keys, "server"), "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5",
		"-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "LogLevel=ERROR",
		"-o", "ControlMaster=auto", "-o", "ControlPersist=120", "-o", "ControlPath="+filepath.Join(agentRunDir, "ssh", "%r"),
		"-p", computerPort, "--", "root@"+c.host, order)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=/root", "LANG=C.UTF-8"}
	return cmd
}

// problem says why the computer can't be used, or "".
func (c *agentComputer) problem() string {
	if c == nil {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Since(c.checked) < 5*time.Second {
		return c.trouble
	}
	c.trouble = c.look()
	c.checked = time.Now()
	return c.trouble
}

func (c *agentComputer) look() string {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(c.host, computerPort), 2*time.Second)
	if err != nil {
		return computerOffMessage
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(2 * time.Second))
	line, err := bufio.NewReader(io.LimitReader(conn, 256)).ReadString('\n')
	switch {
	case strings.HasPrefix(line, "SSH-2.0-"):
		return ""
	case strings.HasPrefix(line, noFirewall):
		return computerFirewallMessage
	default:
		if err != nil {
			log.Printf("computer: no greeting (%T)", err)
		}
		return computerOffMessage
	}
}

// --- an agent's files ---

// disk is one agent's folder on its computer.
type disk struct {
	computer *agentComputer
	user     *agentUser
}

// call has the computer read or change files as the agent. The request goes in
// on stdin, so nothing a path contains reaches a shell.
func (d *disk) call(ctx context.Context, req fsRequest, body io.Reader) (*fsReply, io.ReadCloser, error) {
	raw, err := json.Marshal(req)
	if err != nil {
		return nil, nil, err
	}
	raw = append(raw, '\n')
	cmd := d.computer.ssh(ctx, "fs "+d.user.name())
	in := io.Reader(bytes.NewReader(raw))
	if body != nil {
		in = io.MultiReader(in, body)
	}
	cmd.Stdin = in
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, nil, errComputerOff
	}
	reader := bufio.NewReaderSize(out, 64<<10)
	line, err := readLine(reader, 8<<20)
	done := &fsStream{Reader: reader, cmd: cmd, out: out}
	var reply fsReply
	if err != nil || json.Unmarshal(line, &reply) != nil {
		done.Close()
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		return nil, nil, errComputerOff
	}
	if reply.Error != "" {
		done.Close()
		if reply.Missing {
			return nil, nil, errNoFile
		}
		return nil, nil, plainError(reply.Error)
	}
	return &reply, done, nil
}

type fsStream struct {
	io.Reader
	cmd *exec.Cmd
	out io.Closer
}

func (s *fsStream) Close() error {
	s.out.Close()
	if s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
	_ = s.cmd.Wait()
	return nil
}

func readLine(r *bufio.Reader, limit int) ([]byte, error) {
	var line []byte
	for {
		part, err := r.ReadSlice('\n')
		line = append(line, part...)
		if err == nil {
			return line, nil
		}
		if err != bufio.ErrBufferFull || len(line) > limit {
			return nil, errors.New("unexpected answer")
		}
	}
}

// read opens a file of the agent's. The caller closes it.
func (d *disk) read(ctx context.Context, path string) (fsEntry, io.ReadCloser, error) {
	reply, body, err := d.call(ctx, fsRequest{Op: "read", Path: path}, nil)
	if err != nil {
		return fsEntry{}, nil, err
	}
	if reply.Entry == nil {
		body.Close()
		return fsEntry{}, nil, errComputerOff
	}
	return *reply.Entry, struct {
		io.Reader
		io.Closer
	}{io.LimitReader(body, reply.Entry.Size), body}, nil
}

// write replaces a file, making its folders.
func (d *disk) write(ctx context.Context, path string, from io.Reader, size int64) error {
	_, body, err := d.call(ctx, fsRequest{Op: "write", Path: path, Size: size}, from)
	if err == nil {
		body.Close()
	}
	return err
}

func (d *disk) do(ctx context.Context, req fsRequest) (*fsReply, error) {
	reply, body, err := d.call(ctx, req, nil)
	if err != nil {
		return nil, err
	}
	body.Close()
	return reply, nil
}
