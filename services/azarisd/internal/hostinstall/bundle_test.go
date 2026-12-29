package hostinstall

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// The jobs the app registers through SMAppService. macOS ties the owner's
// approval to them, so every value stays as installed. Comments may change.
func TestAppJobsAreUnchanged(t *testing.T) {
	const open = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>`
	for name, want := range map[string]string{
		DaemonLabel + ".plist": open + `<key>Label</key><string>ai.azaris.host.daemon</string>
<key>BundleProgram</key><string>Contents/Resources/host/azarisd</string>
<key>ProgramArguments</key><array><string>azarisd</string></array>
<key>AssociatedBundleIdentifiers</key><array><string>ai.azaris.desktop</string></array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>/Library/Logs/azarisd.log</string>
<key>StandardErrorPath</key><string>/Library/Logs/azarisd.log</string></dict></plist>`,
		"ai.azaris.desktop.agent.plist": open + `<key>Label</key><string>ai.azaris.desktop.agent</string>
<key>BundleProgram</key><string>Contents/MacOS/Azaris Desktop</string>
<key>AssociatedBundleIdentifiers</key><array><string>ai.azaris.desktop</string></array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>LimitLoadToSessionType</key><string>Aqua</string>
<key>ProcessType</key><string>Interactive</string>
<key>ThrottleInterval</key><integer>15</integer></dict></plist>`,
		"limactl.entitlements.plist": open + `<key>com.apple.security.virtualization</key><true/>
<key>com.apple.security.network.client</key><true/>
<key>com.apple.security.network.server</key><true/></dict></plist>`,
	} {
		raw, err := os.ReadFile("../../../../apps/desktop/mac/resources/host/" + name)
		if err != nil {
			t.Error(err)
			continue
		}
		if got := squeeze(string(raw)); got != squeeze(want) {
			t.Errorf("%s:\n%s\nwant:\n%s", name, got, squeeze(want))
		}
	}
}

// squeeze drops comments and the space between tags.
func squeeze(s string) string {
	s = regexp.MustCompile(`(?s)<!--.*?-->`).ReplaceAllString(s, "")
	return strings.TrimSpace(regexp.MustCompile(`>\s+<`).ReplaceAllString(s, "><"))
}
