package main

import (
	"os"
	"strings"
	"testing"
)

// The go line picks Go's compatibility defaults (GODEBUG). An older one turns
// off TLS key exchanges and URL checks that installed daemons already have.
func TestGoLineKeepsTheRuntimeDefaults(t *testing.T) {
	b, err := os.ReadFile("../../go.mod")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), "\ngo 1.26.0\n") {
		t.Errorf("go.mod no longer says go 1.26.0:\n%s", b)
	}
}
