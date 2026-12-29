package hostruntime

import (
	"testing"

	"github.com/azaris-ai/azaris-community/services/azarisd/internal/hosttunnel"
)

func TestGuestHealthReadsTheVMsDisksAndMemory(t *testing.T) {
	out := `Filesystem     1024-blocks     Used Available Capacity Mounted on
/dev/vda1         61865056 20000000  41865056      33% /
/dev/vdb         102687672 90000000   7458352      93% /mnt/lima-azaris-data
---
MemTotal:       12245432 kB
MemAvailable:     150528 kB
`
	var h hosttunnel.HostHealth
	parseGuestHealth(out, &h)
	want := hosttunnel.HostHealth{
		RootTotal: 61865056 << 10, RootFree: 41865056 << 10,
		DataTotal: 102687672 << 10, DataFree: 7458352 << 10,
		MemTotal: 12245432 << 10, MemAvailable: 150528 << 10,
	}
	if h != want {
		t.Fatalf("got %+v\nwant %+v", h, want)
	}
}

func TestMacDiskReadsTheVolume(t *testing.T) {
	free, total := MacDisk(t.TempDir())
	if total == 0 || free > total {
		t.Fatalf("MacDisk = %d free of %d", free, total)
	}
	if f, tot := MacDisk("/no/such/dir"); f != 0 || tot != 0 {
		t.Fatalf("a missing dir read %d/%d", f, tot)
	}
}

func TestANewDataDiskFitsTheMacsDisk(t *testing.T) {
	for _, c := range []struct {
		gb   uint64
		want int
	}{{0, 100}, {245, 61}, {128, 40}, {500, 100}, {2000, 100}} {
		if got := DataDiskGiBFor(c.gb << 30); got != c.want {
			t.Errorf("a %d GiB Mac: %d GiB data disk, want %d", c.gb, got, c.want)
		}
	}
}
