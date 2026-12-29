package main

import (
	"regexp"
	"time"
)

var zonePattern = regexp.MustCompile(`^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+){0,2}$`)

// zoneSetting is the SSH server's line for a time zone. A name that isn't one
// gives nothing, so it can never add a setting of its own.
func zoneSetting(name string) string {
	if !zonePattern.MatchString(name) {
		return ""
	}
	if _, err := time.LoadLocation(name); err != nil || name == "Local" {
		return ""
	}
	return "SetEnv TZ=" + name + "\n"
}
