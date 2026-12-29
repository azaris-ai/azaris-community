package hostipc

import (
	"bytes"
	"os"
	"runtime"
	"strings"
	"testing"
)

func wire(fuses string) []byte {
	b := append([]byte("junk"), fuseSentinel...)
	b = append(b, 1, byte(len(fuses)))
	b = append(b, fuses...)
	return append(b, "tail"...)
}

const locked = "01001100" // RunAsNode off, cookies on, NODE_OPTIONS off, inspect off, asar integrity on, asar only on, v8 snapshot off, file:// privileges off

func TestParseAndCheckFuses(t *testing.T) {
	w, err := ParseFuseWires(wire(locked))
	if err != nil || len(w) != 1 || string(w[0]) != locked {
		t.Fatalf("parse: %q %v", w, err)
	}
	if err := CheckFuses(w[0]); err != nil {
		t.Fatalf("locked wire refused: %v", err)
	}
	for i, name := range map[int]string{0: "RunAsNode", 2: "NODE_OPTIONS", 3: "inspect", 7: "file privileges"} {
		bad := []byte(locked)
		bad[i] = '1'
		if CheckFuses(bad) == nil {
			t.Errorf("%s on was accepted", name)
		}
	}
	for _, i := range []int{4, 5} {
		bad := []byte(locked)
		bad[i] = 'r'
		if CheckFuses(bad) == nil {
			t.Errorf("fuse %d removed was accepted", i)
		}
	}
	if CheckFuses([]byte("010")) == nil {
		t.Error("short wire accepted")
	}
}

func TestParseFuseWiresEdgeCases(t *testing.T) {
	universal := append(wire(locked), wire(locked)...)
	if w, err := ParseFuseWires(universal); err != nil || len(w) != 2 {
		t.Fatalf("universal: %d wires, %v", len(w), err)
	}
	if _, err := ParseFuseWires([]byte("no wire here")); err == nil {
		t.Error("missing wire accepted")
	}
	v2 := bytes.Replace(wire(locked), append(append([]byte{}, fuseSentinel...), 1), append(append([]byte{}, fuseSentinel...), 2), 1)
	if _, err := ParseFuseWires(v2); err == nil || !strings.Contains(err.Error(), "version") {
		t.Errorf("v2 wire: %v", err)
	}
	trunc := append(append([]byte{}, fuseSentinel...), 1, 8, '0')
	if _, err := ParseFuseWires(trunc); err == nil {
		t.Error("truncated wire accepted")
	}
}

// Against real bundles, on a dev Mac only: AZARIS_TEST_ELECTRON names a stock
// Electron binary, which has RunAsNode on, and AZARIS_TEST_DESKTOP_APP a
// packaged official app's main executable, which must pass.
func TestCheckAppFusesOnRealBundles(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("macOS bundles")
	}
	stock, pkg := os.Getenv("AZARIS_TEST_ELECTRON"), os.Getenv("AZARIS_TEST_DESKTOP_APP")
	if stock == "" && pkg == "" {
		t.Skip("set AZARIS_TEST_ELECTRON and/or AZARIS_TEST_DESKTOP_APP")
	}
	if stock != "" {
		if err := CheckAppFuses(stock); err == nil {
			t.Error("stock Electron (RunAsNode on) passed the fuse check")
		}
	}
	if pkg != "" {
		if err := CheckAppFuses(pkg); err != nil {
			t.Errorf("packaged app refused: %v", err)
		}
	}
	if err := CheckAppFuses("/usr/bin/true"); err == nil {
		t.Error("a non-bundle executable passed")
	}
}
