package main

// What runs inside the agents' computer: `azaris computer` starts it,
// `azaris computer-serve` keeps the SSH server running, and the main server
// uses `azaris computer-ctl` to stop or empty one agent and to reach its
// files. The firewall comes first: without it nothing else starts.

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	computerUserBase = 20000 // a01-a999, matches Dockerfile.live
	rlimitNproc      = 6     // RLIMIT_NPROC, missing from syscall
	computerRunDir   = "/run/azaris-computer"
	agentProcesses   = 700 // a browser with many tabs takes half; ten busy agents stay under compose's pids_limit
)

// Everything out is refused except public addresses. In: only SSH, and only
// from the other container on the private network. Docker's own rules in the
// same namespace answer DNS, so this adds a table and never clears any.
// Root's DNS packets are Docker's: the name server works on this
// container's behalf and may ask a resolver on the owner's network.
const computerFirewall = `table inet azaris
delete table inet azaris
table inet azaris {
  set private4 { type ipv4_addr; flags interval; elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.88.99.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3 } }
  set private6 { type ipv6_addr; flags interval; elements = { 2001::/23, 2001:db8::/32, 2002::/16, 3fff::/20 } }
  chain output { type filter hook output priority 0; policy drop;
    ct state established,related accept
    oifname "lo" tcp dport 2222 reject
    oifname "lo" accept
    meta skuid 0 meta l4proto { tcp, udp } th dport 53 accept
{allow}
    ip daddr @private4 reject with icmp type admin-prohibited
    ip6 daddr @private6 reject
    meta nfproto ipv4 accept
    ip6 daddr 2000::/3 accept
    reject
  }
  chain input { type filter hook input priority 0; policy drop;
    ct state established,related accept
    iifname "lo" accept
    tcp dport 2222 accept
  }
  chain forward { type filter hook forward priority 0; policy drop; }
}
`

const computerSSHD = `Port 2222
HostKey ` + computerRunDir + `/host
PidFile none
AuthorizedKeysFile ` + linkDir + `/%u.pub
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
PermitRootLogin forced-commands-only
AllowTcpForwarding no
AllowStreamLocalForwarding no
AllowAgentForwarding no
X11Forwarding no
PermitTunnel no
GatewayPorts no
PermitUserEnvironment no
PermitUserRC no
PrintMotd no
MaxSessions 64
MaxStartups 100:30:200
StrictModes yes
Subsystem sftp internal-sftp
LogLevel ERROR
`

func init() {
	subcommands["computer"] = func([]string) error { return startComputer() }
	subcommands["computer-serve"] = func([]string) error { return serveComputer() }
	subcommands["computer-ctl"] = func([]string) error {
		order := os.Getenv("SSH_ORIGINAL_COMMAND")
		if name, ok := strings.CutPrefix(order, "fs "); ok {
			return serveAgentFiles(name)
		}
		if name, ok := strings.CutPrefix(order, "browser "); ok {
			return runAgentBrowser(name)
		}
		return controlComputer(order, os.Stdout)
	}
}

func startComputer() error {
	syscall.Umask(0o077)
	if os.Geteuid() != 0 {
		return errors.New("the agents' computer has to start as root")
	}
	rules, err := computerRules(os.Getenv("AZARIS_COMPUTER_ALLOW"), forbiddenPeers())
	if err != nil {
		log.Print(err) // the exceptions are wrong; the rules without them are fine
		rules, _ = computerRules("", nil)
	}
	nft := exec.Command("nft", "-f", "-")
	nft.Stdin = strings.NewReader(rules)
	if out, err := nft.CombinedOutput(); err != nil {
		log.Printf("the firewall didn't start, so commands stay off: %s", limitText(strings.TrimSpace(string(out)), 300))
		return refuseLogins()
	}
	for slot := 1; slot <= agentUsers; slot++ {
		id := computerUserBase + slot
		home := (&agentUser{slot}).home()
		if err := os.Mkdir(home, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		if info, err := os.Lstat(home); err != nil || !info.IsDir() {
			return errors.New("an agent's folder is not a folder")
		}
		if err := os.Lchown(home, id, id); err != nil {
			return err
		}
	}
	if err := os.Chmod("/data", 0o711); err != nil {
		return err
	}
	if err := os.MkdirAll(computerRunDir, 0o755); err != nil {
		return err
	}
	for _, d := range []string{computerRunDir, "/run/sshd"} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return err
		}
		if err := os.Chmod(d, 0o755); err != nil {
			return err
		}
	}
	for _, l := range []struct {
		what int
		max  uint64
	}{{rlimitNproc, agentProcesses}, {syscall.RLIMIT_NOFILE, 4096}, {syscall.RLIMIT_CORE, 0}} {
		if err := syscall.Setrlimit(l.what, &syscall.Rlimit{Cur: l.max, Max: l.max}); err != nil {
			return fmt.Errorf("limits: %w", err)
		}
	}
	// From here on nothing can change the firewall or a file's owner.
	setpriv, err := exec.LookPath("setpriv")
	if err != nil {
		return err
	}
	return syscall.Exec(setpriv, []string{"setpriv", "--bounding-set=-net_admin,-chown,-setpcap", "--inh-caps=-all", "--no-new-privs", "/usr/local/bin/azaris", "computer-serve"}, os.Environ())
}

// refuseLogins tells the main server why nothing works, instead of leaving it
// with a container that keeps restarting.
func refuseLogins() error {
	l, err := net.Listen("tcp", ":"+computerPort)
	if err != nil {
		return err
	}
	for {
		conn, err := l.Accept()
		if err != nil {
			return err
		}
		io.WriteString(conn, noFirewall+"\n")
		conn.Close()
	}
}

// serveComputer runs the SSH server, and starts it again when the main
// server publishes another host key (its data volume was replaced) or another
// time zone. Commands that are running go on.
func serveComputer() error {
	syscall.Umask(0o077)
	config := filepath.Join(computerRunDir, "sshd_config")
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	var key []byte
	for {
		for {
			if _, err := os.Stat(filepath.Join(linkDir, "ready")); err == nil {
				if key, err = os.ReadFile(filepath.Join(linkDir, "host")); err == nil {
					break
				}
			}
			select {
			case <-stop:
				return nil
			case <-time.After(500 * time.Millisecond):
			}
		}
		host := filepath.Join(computerRunDir, "host")
		os.Remove(host)
		if err := os.WriteFile(host, key, 0o600); err != nil {
			return err
		}
		zone := computerZone()
		if err := os.WriteFile(config, []byte(computerSSHD+zone), 0o600); err != nil {
			return err
		}
		sshd := exec.Command("/usr/sbin/sshd", "-D", "-e", "-f", config)
		sshd.Stderr = os.Stderr
		sshd.Env = []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C.UTF-8"}
		if err := sshd.Start(); err != nil {
			return err
		}
		done := make(chan error, 1)
		go func() { done <- sshd.Wait() }()
		changed := time.NewTicker(3 * time.Second)
		for running := true; running; {
			select {
			case <-stop:
				_ = sshd.Process.Signal(syscall.SIGTERM)
				<-done
				return nil
			case <-done:
				time.Sleep(time.Second)
				running = false
			case <-changed.C:
				if now, err := os.ReadFile(filepath.Join(linkDir, "host")); (err == nil && !bytes.Equal(now, key)) || computerZone() != zone {
					_ = sshd.Process.Signal(syscall.SIGTERM)
					<-done
					running = false
				}
			}
		}
		changed.Stop()
	}
}

// computerZone is the line that sets the owner's time zone for every command,
// or nothing.
func computerZone() string {
	raw, _ := os.ReadFile(filepath.Join(linkDir, "zone"))
	return zoneSetting(string(raw))
}

// computerRules adds the owner's exceptions: addresses on their own network
// an agent may reach, such as "192.168.1.20:5432". Never this app.
func computerRules(allow string, forbidden []netip.Prefix) (string, error) {
	var lines []string
	for part := range strings.SplitSeq(allow, ",") {
		if part = strings.TrimSpace(part); part == "" {
			continue
		}
		at, err := netip.ParseAddrPort(part)
		if err != nil || at.Port() == 0 || at.Addr().Zone() != "" {
			return "", fmt.Errorf("AZARIS_COMPUTER_ALLOW: %q is not an address and port", part)
		}
		addr := at.Addr().Unmap()
		if addr.IsLoopback() || addr.IsUnspecified() || addr.IsMulticast() || addr.IsLinkLocalUnicast() ||
			slices.ContainsFunc(forbidden, func(p netip.Prefix) bool { return p.Contains(addr) }) {
			return "", fmt.Errorf("AZARIS_COMPUTER_ALLOW: %q is this computer or this app", part)
		}
		family := "ip"
		if addr.Is6() {
			family = "ip6"
		}
		lines = append(lines, fmt.Sprintf("    %s daddr %s tcp dport %d accept", family, addr, at.Port()))
	}
	return strings.Replace(computerFirewall, "{allow}", strings.Join(lines, "\n"), 1), nil
}

// forbiddenPeers are the machine this runs on, and the private networks this
// app's containers share: every address there is this app's or Docker's.
func forbiddenPeers() (out []netip.Prefix) {
	for _, name := range []string{"host.docker.internal", "gateway.docker.internal"} {
		ips, _ := net.LookupIP(name)
		for _, ip := range ips {
			if a, ok := netip.AddrFromSlice(ip); ok {
				a = a.Unmap()
				out = append(out, netip.PrefixFrom(a, a.BitLen()))
			}
		}
	}
	own, _ := net.InterfaceAddrs()
	for _, a := range own {
		if p, err := netip.ParsePrefix(a.String()); err == nil {
			out = append(out, p.Masked())
		}
	}
	return out
}

// slotNamed is the number of a user like "a01", or 0.
func slotNamed(name string) int {
	for i := 1; i <= agentUsers; i++ {
		if (&agentUser{i}).name() == name {
			return i
		}
	}
	return 0
}

// serveAgentFiles is serveFS with an agent's rights. The whole process becomes
// the agent and starts nothing, so none of the agent's own files run. The
// agent's other processes can end this one, but not change what it says.
func serveAgentFiles(name string) error {
	if err := becomeAgent(name); err != nil {
		return err
	}
	return serveFS(os.Stdin, os.Stdout)
}

// runAgentBrowser is the agent's browser (browser.go), for as long as the main
// server holds the line.
func runAgentBrowser(name string) error {
	if err := becomeAgent(name); err != nil {
		return err
	}
	home := os.Getenv("HOME")
	if err := os.Chdir(home); err != nil {
		return err
	}
	env := []string{"HOME=" + home, "USER=" + name, "PATH=/usr/local/bin:/usr/bin:/bin", "LANG=C.UTF-8"}
	if zone := os.Getenv("TZ"); zone != "" {
		env = append(env, "TZ="+zone)
	}
	return syscall.Exec("/usr/local/bin/node", []string{"node", "--max-old-space-size=256", "/opt/azaris/browser.cjs"}, env)
}

func becomeAgent(name string) error {
	slot := slotNamed(name)
	if slot == 0 {
		return errors.New("unknown order")
	}
	id := computerUserBase + slot
	if err := errors.Join(syscall.Setgroups([]int{}), syscall.Setresgid(id, id, id), syscall.Setresuid(id, id, id)); err != nil {
		return err
	}
	// Only now: a deleted agent's key goes first and its processes after, so
	// nothing can write to a folder that is being emptied.
	if _, err := os.Stat(filepath.Join(linkDir, name+".pub")); err != nil {
		return errors.New("this agent is gone")
	}
	return os.Setenv("HOME", (&agentUser{slot}).home())
}

// controlComputer stops or empties one agent. The order is matched whole,
// never split into arguments for a shell.
func controlComputer(command string, out io.Writer) error {
	verb, name, _ := strings.Cut(command, " ")
	slot := slotNamed(name)
	if slot == 0 || (verb != "stop" && verb != "wipe") {
		return errors.New("unknown order")
	}
	if err := endProcesses(computerUserBase + slot); err != nil {
		return err
	}
	if verb == "wipe" {
		if err := emptyFolders(slot); err != nil {
			return err
		}
		// Something it started just before the last look could have written more.
		if err := endProcesses(computerUserBase + slot); err != nil {
			return err
		}
		if err := emptyFolders(slot); err != nil {
			return err
		}
	}
	_, err := fmt.Fprintln(out, "ok")
	return err
}

// asComputerUser runs fn on a thread that has become the agent for good. It
// needs no new process, which an agent at its process limit could prevent.
func asComputerUser(id int, fn func() error) error {
	done := make(chan error, 1)
	go func() {
		runtime.LockOSThread() // never unlocked: the thread ends here
		for _, call := range [][4]uintptr{
			{syscall.SYS_SETGROUPS, 0, 0, 0},
			{syscall.SYS_SETRESGID, uintptr(id), uintptr(id), uintptr(id)},
			{syscall.SYS_SETRESUID, uintptr(id), uintptr(id), uintptr(id)},
		} {
			if _, _, errno := syscall.RawSyscall(call[0], call[1], call[2], call[3]); errno != 0 {
				done <- errno
				return
			}
		}
		done <- fn()
	}()
	return <-done
}

// endProcesses kills everything a user runs. One kill(-1) as that user is a
// single step for the kernel, so a process that keeps forking can't outrun
// it; the loop is for what is still on its way out.
func endProcesses(id int) error {
	for range 100 {
		err := asComputerUser(id, func() error { return syscall.Kill(-1, syscall.SIGKILL) })
		if err != nil && !errors.Is(err, syscall.ESRCH) {
			return err
		}
		left, err := processesOf(id)
		if err != nil {
			return err
		}
		if left == 0 {
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return errors.New("the agent's programs would not stop")
}

func processesOf(id int) (int, error) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return 0, err
	}
	count := 0
	for _, e := range entries {
		// This process can look like the agent's: a thread of it was.
		if pid, err := strconv.Atoi(e.Name()); err != nil || pid == os.Getpid() {
			continue
		}
		f, err := os.Open(filepath.Join("/proc", e.Name(), "status"))
		if err != nil {
			continue
		}
		mine, gone := false, false
		for scan := bufio.NewScanner(f); scan.Scan(); {
			line := scan.Text()
			if strings.HasPrefix(line, "State:") && (strings.Contains(line, "Z (") || strings.Contains(line, "X (")) {
				gone = true
			}
			if rest, ok := strings.CutPrefix(line, "Uid:"); ok {
				for _, v := range strings.Fields(rest) {
					mine = mine || v == strconv.Itoa(id)
				}
			}
		}
		f.Close()
		if mine && !gone {
			count++
		}
	}
	return count, nil
}

// emptyFolders deletes everything of the agent's, as the agent.
func emptyFolders(slot int) error {
	id, home := computerUserBase+slot, (&agentUser{slot}).home()
	err := asComputerUser(id, func() error {
		for _, dir := range []string{home, "/tmp", "/dev/shm"} {
			entries, err := os.ReadDir(dir)
			if err != nil {
				return err
			}
			for _, e := range entries {
				path := filepath.Join(dir, e.Name())
				info, err := os.Lstat(path)
				if err != nil || fileOwner(info) != id {
					continue
				}
				// A folder without write permission can't be emptied until it has it.
				_ = filepath.WalkDir(path, func(p string, d os.DirEntry, err error) error {
					if d != nil && d.IsDir() {
						_ = os.Chmod(p, 0o700)
					}
					return nil
				})
				if err := os.RemoveAll(path); err != nil {
					return err
				}
			}
		}
		left, err := os.ReadDir(home)
		if err == nil && len(left) > 0 {
			err = errors.New("the agent's folder is not empty")
		}
		return err
	})
	return err
}
