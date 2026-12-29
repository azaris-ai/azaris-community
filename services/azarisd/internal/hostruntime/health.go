package hostruntime

import (
	"bufio"
	"context"
	"strconv"
	"strings"
	"syscall"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hosttunnel"
)

// healthScript reads the VM's disks and memory. Not as root: df and
// /proc/meminfo need nothing more, and a VM whose root disk fails reads
// (EIO) fails this too, which is the point.
const healthScript = "df -Pk / " + GuestRoot + "/ && echo --- && grep -E '^(MemTotal|MemAvailable):' /proc/meminfo"

// Health reads the Mac's disk under dir (the VM's home: its disks grow into
// that volume) and, when the VM answers, the VM's disks and memory.
func (l Lima) Health(ctx context.Context, dir string) hosttunnel.HostHealth {
	var h hosttunnel.HostHealth
	h.MacDiskFree, h.MacDiskTotal = MacDisk(dir)
	out, err := l.run(ctx, nil, "shell", "--workdir=/", l.Instance, "/bin/sh", "-c", healthScript)
	if err != nil {
		h.GuestError = err.Error()
		return h
	}
	parseGuestHealth(string(out), &h)
	return h
}

// MacDisk is the free (to an unprivileged user) and total bytes of the
// volume holding path; zeros when it can't be read.
func MacDisk(path string) (free, total uint64) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, 0
	}
	bs := uint64(st.Bsize)
	return uint64(st.Bavail) * bs, uint64(st.Blocks) * bs
}

// parseGuestHealth fills h from healthScript's output: df -Pk's rows for /
// and the data disk (in that order), then MemTotal/MemAvailable in kB.
func parseGuestHealth(out string, h *hosttunnel.HostHealth) {
	sc := bufio.NewScanner(strings.NewReader(out))
	row := 0
	mem := false
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		switch {
		case line == "---":
			mem = true
		case mem:
			f := strings.Fields(line)
			if len(f) < 2 {
				continue
			}
			kb, err := strconv.ParseUint(f[1], 10, 64)
			if err != nil {
				continue
			}
			switch f[0] {
			case "MemTotal:":
				h.MemTotal = kb << 10
			case "MemAvailable:":
				h.MemAvailable = kb << 10
			}
		default:
			// Filesystem 1024-blocks Used Available Capacity Mounted-on
			f := strings.Fields(line)
			if len(f) < 6 || f[0] == "Filesystem" {
				continue
			}
			total, err1 := strconv.ParseUint(f[1], 10, 64)
			avail, err2 := strconv.ParseUint(f[3], 10, 64)
			if err1 != nil || err2 != nil {
				continue
			}
			switch row {
			case 0:
				h.RootTotal, h.RootFree = total<<10, avail<<10
			case 1:
				h.DataTotal, h.DataFree = total<<10, avail<<10
			}
			row++
		}
	}
}
