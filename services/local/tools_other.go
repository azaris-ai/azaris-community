//go:build !linux

package main

import "net"

// Agents have users of their own only on Linux, so there is no socket here.
func peerUser(*net.UnixConn) int { return -1 }
