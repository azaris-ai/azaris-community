package hostruntime

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Lima drives one Lima instance through limactl.
type Lima struct {
	Limactl  string // path to limactl
	Home     string // LIMA_HOME
	Instance string // instance name
	DataDisk string // Lima disk name holding /mnt/azaris
}

// VMStatus is limactl's view of the instance.
type VMStatus string

const (
	VMMissing VMStatus = "missing"
	VMRunning VMStatus = "Running"
	VMStopped VMStatus = "Stopped"
)

var revRe = regexp.MustCompile(`^[0-9a-f]{16,64}$`)

func (l Lima) command(ctx context.Context, stdin io.Reader, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, l.Limactl, args...)
	cmd.Env = append(os.Environ(), "LIMA_HOME="+l.Home)
	cmd.Stdin = stdin
	return cmd
}

func (l Lima) run(ctx context.Context, stdin io.Reader, args ...string) ([]byte, error) {
	var stdout, stderr bytes.Buffer
	cmd := l.command(ctx, stdin, args...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if i := strings.LastIndex(msg, "\n"); i >= 0 {
			msg = msg[i+1:]
		}
		return stdout.Bytes(), fmt.Errorf("limactl %s: %w: %s", args[0], err, msg)
	}
	return stdout.Bytes(), nil
}

// statusFormat is the one line per instance Status reads. Not --json: that
// pipes each instance's JSON, whole config included, through a
// bufio.Scanner capped at 64 KiB, and the 64-slot port forwards put it at
// ~90 KiB, so `limactl list --json` dies with "bufio.Scanner: token too long"
// and a running VM reads as unknown.
const statusFormat = "{{.Name}} {{.Status}}"

// Status reports the instance's state.
func (l Lima) Status(ctx context.Context) (VMStatus, error) {
	out, err := l.run(ctx, nil, "list", "--format", statusFormat)
	if err != nil {
		return "", err
	}
	// One "<name> <status>" per line.
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		name, status, _ := strings.Cut(strings.TrimSpace(line), " ")
		if name == l.Instance {
			return VMStatus(strings.TrimSpace(status)), nil
		}
	}
	return VMMissing, nil
}

// Start creates the instance from template if it doesn't exist, then starts
// it. Idempotent.
func (l Lima) Start(ctx context.Context, template string) error {
	st, err := l.Status(ctx)
	if err != nil {
		return err
	}
	switch st {
	case VMRunning:
		return nil
	case VMMissing:
		if template == "" {
			return errors.New("no VM and no template to create it from")
		}
		if _, err := l.run(ctx, nil, "create", "--name="+l.Instance, "--tty=false", template); err != nil {
			return err
		}
	}
	_, err = l.run(ctx, nil, "start", "--tty=false", l.Instance)
	return err
}

// GuestReady reports whether the guest can run agents: it answers a shell
// (Lima reads "Running" as soon as its host agent is up, a minute before a
// first boot, cloud-init then SSH, lets anything run inside) and its
// containerd answers (a first boot installs and starts containerd after SSH
// is up, so asking earlier fails in `ctr images ls`).
func (l Lima) GuestReady(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	_, err := l.Root(ctx, nil, "ctr -n default version >/dev/null")
	return err
}

// Stop stops the instance (agents stop with it).
func (l Lima) Stop(ctx context.Context) error {
	_, err := l.run(ctx, nil, "stop", l.Instance)
	return err
}

// Root runs script as root in the guest, with stdin.
func (l Lima) Root(ctx context.Context, stdin io.Reader, script string) ([]byte, error) {
	return l.run(ctx, stdin, "shell", "--workdir=/", l.Instance, "sudo", "/bin/sh", "-c", script)
}

// MaxDiskName is the longest Lima disk name whose filesystem label survives:
// Lima labels the disk "lima-<name>" and reformats it at every boot when
// /dev/disk/by-label/lima-<name> is missing, but ext4 truncates labels to 16
// bytes. A longer name (such as "azaris-dev-data") is wiped on every VM start,
// agent homes included.
const MaxDiskName = 16 - len("lima-")

var diskNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)

// CheckDiskName refuses a data-disk name Lima would reformat on every boot.
func CheckDiskName(name string) error {
	if !diskNameRe.MatchString(name) || len(name) > MaxDiskName {
		return fmt.Errorf("data disk name %q: want 1-%d of [a-z0-9-] (Lima reformats a disk whose ext4 label was truncated)", name, MaxDiskName)
	}
	return nil
}

// InstallGuest lays down the start and fence scripts and the agent unit
// template, and fences the containers already running.
func (l Lima) InstallGuest(ctx context.Context) error {
	if err := CheckDiskName(l.DataDisk); err != nil {
		return err
	}
	_, err := l.Root(ctx, nil, installGuestScript(l.DataDisk))
	return err
}

// Activate copies agent id's bundle root/<rev> into the VM, records its
// slot, points its current at rev and (re)starts its container.
func (l Lima) Activate(ctx context.Context, root, id, rev string, slot int) error {
	if err := CheckAgentID(id); err != nil {
		return err
	}
	if !revRe.MatchString(rev) {
		return fmt.Errorf("bad bundle rev %q", rev)
	}
	if slot < 1 || slot > MaxSlots {
		return fmt.Errorf("bad slot %d", slot)
	}
	archive, err := tarDir(root, rev)
	if err != nil {
		return err
	}
	_, err = l.Root(ctx, bytes.NewReader(archive), activateScript(id, rev, slot))
	return err
}

// Stage copies agent id's bundle root/<rev> into the VM and points its
// current at rev, leaving its container running: its next start, whoever
// starts it, boots rev.
func (l Lima) Stage(ctx context.Context, root, id, rev string) error {
	if err := CheckAgentID(id); err != nil {
		return err
	}
	if !revRe.MatchString(rev) {
		return fmt.Errorf("bad bundle rev %q", rev)
	}
	archive, err := tarDir(root, rev)
	if err != nil {
		return err
	}
	_, err = l.Root(ctx, bytes.NewReader(archive), stageScript(id, rev))
	return err
}

// Remove stops agent id and drops its unit and bundles; erase also moves its
// home to the VM's trash.
func (l Lima) Remove(ctx context.Context, id string, erase bool) error {
	if err := CheckAgentID(id); err != nil {
		return err
	}
	_, err := l.Root(ctx, nil, removeScript(id, erase))
	return err
}

// HasImage reports whether image (repo@sha256:…) is already in the VM's
// containerd, so an offline Mac never needs a registry to restart an agent.
func (l Lima) HasImage(ctx context.Context, image string) (bool, error) {
	want := NormalizeImage(image)
	out, err := l.Root(ctx, nil, "ctr -n default images ls -q")
	if err != nil {
		return false, err
	}
	for _, ref := range strings.Fields(string(out)) {
		if ref == want {
			return true, nil
		}
	}
	return false, nil
}

// Pull fetches image (pinned by digest) into the VM's containerd.
func (l Lima) Pull(ctx context.Context, image string) error {
	if !imageRe.MatchString(image) {
		return fmt.Errorf("image %q is not pinned by digest", image)
	}
	// sync: a pull that sits in the guest's page cache is lost to a power
	// cut or a killed VM, leaving an image whose files read back empty.
	_, err := l.Root(ctx, nil, "/usr/local/bin/nerdctl pull --quiet '"+image+"' >/dev/null && sync")
	return err
}

var imageRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._/:-]*@sha256:[0-9a-f]{64}$`)

// NormalizeImage is image as containerd names it: Docker Hub refs get their
// registry (and library/ for official images) spelled out.
func NormalizeImage(image string) string {
	name, digest, ok := strings.Cut(image, "@")
	if !ok {
		return image
	}
	first, _, hasSlash := strings.Cut(name, "/")
	if !hasSlash {
		name = "docker.io/library/" + name
	} else if !strings.ContainsAny(first, ".:") && first != "localhost" {
		name = "docker.io/" + name
	}
	return name + "@" + digest
}

// Logs is the tail of agent id's unit journal (start script and container
// output), for an install that didn't come up healthy.
func (l Lima) Logs(ctx context.Context, id string, lines int) (string, error) {
	if err := CheckAgentID(id); err != nil {
		return "", err
	}
	out, err := l.Root(ctx, nil, "journalctl -u "+unitFor(id)+" -n "+strconv.Itoa(max(1, min(lines, 500)))+" --no-pager -o cat")
	return string(out), err
}

// ImportHome unpacks the gzip tar at url (checked against sha256) as agent
// id's home, before it starts here. A home already there goes to the trash.
func (l Lima) ImportHome(ctx context.Context, id, url, sha256 string) error {
	if err := CheckAgentID(id); err != nil {
		return err
	}
	if !strings.HasPrefix(url, "https://") || strings.ContainsAny(url, "\n\r") {
		return fmt.Errorf("import URL must be https")
	}
	if len(sha256) != 64 {
		return fmt.Errorf("bad sha256")
	}
	_, err := l.Root(ctx, strings.NewReader(url+"\n"+sha256+"\n"), importScript(id))
	return err
}

// SetRunning starts (and enables, so it comes back after a VM reboot) or
// stops (and disables) agent id's unit. A start lays the guest scripts down
// first, so the agent runs today's start script and fence even on a VM an
// older daemon prepared.
func (l Lima) SetRunning(ctx context.Context, id string, running bool) error {
	if err := CheckAgentID(id); err != nil {
		return err
	}
	if !running {
		_, err := l.Root(ctx, nil, "systemctl disable --now "+unitFor(id))
		return err
	}
	if err := CheckDiskName(l.DataDisk); err != nil {
		return err
	}
	_, err := l.Root(ctx, nil, installGuestScript(l.DataDisk)+"systemctl enable --now "+unitFor(id)+"\n")
	return err
}

// UnitState is agent id's unit as systemd sees it: "active", "inactive",
// "failed", "activating"…
func (l Lima) UnitState(ctx context.Context, id string) (string, error) {
	if err := CheckAgentID(id); err != nil {
		return "", err
	}
	out, err := l.Root(ctx, nil, "systemctl is-active "+unitFor(id)+" || true")
	return strings.TrimSpace(string(out)), err
}

// ExecResult is one command's outcome in an agent's container.
type ExecResult struct {
	ExitCode       int
	Stdout, Stderr string
}

// Exec runs command in agent id's container as root, killed after timeout. A
// non-zero exit is a result, not an error.
func (l Lima) Exec(ctx context.Context, id string, command []string, timeout time.Duration) (ExecResult, error) {
	if err := CheckAgentID(id); err != nil {
		return ExecResult{}, err
	}
	if len(command) == 0 {
		return ExecResult{}, fmt.Errorf("empty command")
	}
	secs := max(1, int(timeout.Seconds()))
	args := append([]string{"shell", "--workdir=/", l.Instance, "sudo", "timeout", "-s", "KILL", strconv.Itoa(secs),
		"/usr/local/bin/nerdctl", "exec", "-i", "-u", "0", ContainerName(id)}, command...)
	var stdout, stderr bytes.Buffer
	cctx, cancel := context.WithTimeout(ctx, timeout+30*time.Second)
	defer cancel()
	cmd := l.command(cctx, nil, args...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	var exit *exec.ExitError
	switch {
	case err == nil:
		return ExecResult{Stdout: stdout.String(), Stderr: stderr.String()}, nil
	case errors.As(err, &exit):
		return ExecResult{ExitCode: exit.ExitCode(), Stdout: stdout.String(), Stderr: stderr.String()}, nil
	default:
		return ExecResult{}, err
	}
}

// AgentSocket is the Mac-side Unix socket Lima forwards slot's container
// port to (RenderTemplate's portForwards); the API's is AgentSocket(slot, APIPort).
func (l Lima) AgentSocket(slot, port int) string {
	return filepath.Join(l.Home, l.Instance, "sock", "agent-"+strconv.Itoa(slot)+"-"+strconv.Itoa(port)+".sock")
}

// tarDir archives root/rev (paths relative to root) with modes kept.
func tarDir(root, rev string) ([]byte, error) {
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	base := filepath.Join(root, rev)
	err := filepath.WalkDir(base, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if info.Mode()&fs.ModeSymlink != 0 {
			return fmt.Errorf("bundle contains a symlink: %s", rel)
		}
		hdr, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return err
		}
		hdr.Name = filepath.ToSlash(rel)
		hdr.Uid, hdr.Gid, hdr.Uname, hdr.Gname = 0, 0, "", ""
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = io.Copy(tw, f)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
