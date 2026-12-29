package main

import (
	"log"
	"os"
	"strings"
)

// runCommand is the binary's other uses: `azaris <name>`. With no name it is
// the server.
func runCommand(name string, args []string) {
	log.SetFlags(0)
	log.SetPrefix("azaris: ")
	run, ok := subcommands[name]
	if !ok {
		log.Fatalf("unknown command %q", strings.Map(func(r rune) rune {
			if r < 0x20 || r > 0x7e {
				return -1
			}
			return r
		}, name))
	}
	if err := run(args); err != nil {
		log.Fatal(err)
	}
}

var subcommands = map[string]func(args []string) error{
	"unseal":    func([]string) error { return unsealAll(os.Getenv) },
	"open-link": func([]string) error { return openLink(os.Getenv, os.Stdout) },
}
