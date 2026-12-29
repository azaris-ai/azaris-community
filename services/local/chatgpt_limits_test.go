//go:build unix

package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeCodex answers like OpenAI's app-server. dir/mode picks how, dir/log has
// what it was asked, and approving a code is making dir/approved.
func fakeCodex(t *testing.T, l *chatgptLimits) (dir string) {
	t.Helper()
	dir = t.TempDir()
	l.bin = filepath.Join(dir, "codex-app-server")
	script := `#!/bin/sh
D='` + dir + `'
mode() { cat "$D/mode" 2>/dev/null; }
case "$*" in *'cli_auth_credentials_store="file"'*) ;; *) exit 9 ;; esac
[ "$HOME" = "$CODEX_HOME" ] || exit 9
while read -r line; do
  id=$(echo "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  method=$(echo "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  echo "$method $(cat "$CODEX_HOME/auth.json" 2>/dev/null)" >> "$D/log"
  ok() { echo '{"id":'$id',"result":'"$1"'}'; }
  no() { echo '{"id":'$id',"error":{"code":-32603,"message":"'"$1"'"}}'; }
  case "$method" in
    initialize) ok '{}'; echo '{"method":"configWarning","params":{}}' ;;
    account/login/start)
      ok '{"type":"chatgptDeviceCode","loginId":"L","verificationUrl":"'"$(cat "$D/page" 2>/dev/null || echo https://auth.openai.com/codex/device)"'","userCode":"ABCD-12345"}'
      while [ ! -e "$D/approved" ]; do sleep 0.02; done
      echo '{"n":1}' > "$CODEX_HOME/auth.json"
      echo '{"method":"account/login/completed","params":{"loginId":"L","success":'$(cat "$D/approved")'}}' ;;
    account/read) ok '{"account":{"type":"chatgpt","email":"'"$(cat "$D/who")"'","planType":"prolite"}}' ;;
    account/rateLimits/read)
      case "$(mode)" in
        ended) no 'private: GET x failed: 401 Unauthorized'; continue ;;
        broken) no private; continue ;;
      esac
      echo '{"n":2}' > "$CODEX_HOME/auth.json"
      used=30; [ "$(mode)" = full ] && used=100
      ok '{"rateLimits":{"limitId":"codex","planType":"prolite","primary":{"usedPercent":'$used',"windowDurationMins":300,"resetsAt":1798844688},"secondary":{"usedPercent":4,"windowDurationMins":10080,"resetsAt":null}},"rateLimitsByLimitId":{"codex":{"limitName":null,"primary":{"usedPercent":30}},"b":{"limitName":"GPT-9 Spark","primary":{"usedPercent":7,"windowDurationMins":10080}},"c":{"limitName":"codex_other","primary":{"usedPercent":9}}},"rateLimitResetCredits":{"availableCount":2,"credits":null}}' ;;
    account/rateLimitResetCredit/consume) echo > "$D/mode"; ok '{"outcome":"reset"}' ;;
    account/logout) rm -f "$CODEX_HOME/auth.json"; ok '{}' ;;
  esac
done
`
	if err := os.WriteFile(l.bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, "who"), []byte("Dana@example.com"), 0o600)
	return dir
}

func TestChatGPTLimits(t *testing.T) {
	m := newTestManaged(t, t.TempDir(), nil)
	l := m.plans.limits
	ask := func(method, path, body string, out any) int {
		t.Helper()
		w := httptest.NewRecorder()
		m.servePlan(w, httptest.NewRequest(method, "/api/subscriptions/"+path, strings.NewReader(body)))
		if strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), `"n"`) {
			t.Fatal(w.Body)
		}
		if out != nil {
			json.Unmarshal(w.Body.Bytes(), out)
		}
		return w.Code
	}
	do := func(action string) (code int, st grokStatus, problem string) {
		t.Helper()
		var got struct {
			grokStatus
			Error string `json:"error"`
		}
		code = ask("POST", chatgptLimitsID, `{"action":"`+action+`"}`, &got)
		return code, got.grokStatus, got.Error
	}
	status := func() (st grokStatus) { ask("GET", chatgptLimitsID, "", &st); return st }
	card := func() planLimits {
		t.Helper()
		var got struct{ Plans []planLimits }
		ask("GET", "limits", "", &got)
		if len(got.Plans) != 1 || got.Plans[0].Provider != chatgptID {
			t.Fatalf("%+v", got)
		}
		return got.Plans[0]
	}
	soon := func(what string, ok func() bool) {
		t.Helper()
		for end := time.Now().Add(10 * time.Second); !ok(); time.Sleep(10 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal(what)
			}
		}
	}

	// Without the program, as outside Live, it isn't offered.
	l.bin = filepath.Join(t.TempDir(), "none")
	signedIn(t, m.plans)
	if got := card(); !got.Unknown || got.Offer || got.Manage != chatgptUsage {
		t.Fatalf("%+v", got)
	}
	if code, _, _ := do("start"); code != 409 {
		t.Fatal(code)
	}
	dir := fakeCodex(t, l)
	put := func(name, text string) { os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600) }
	asked := func() string { raw, _ := os.ReadFile(filepath.Join(dir, "log")); return string(raw) }
	if got := card(); !got.Unknown || !got.Offer {
		t.Fatalf("%+v", got)
	}

	// A page that isn't OpenAI's is never shown.
	put("page", "https://auth.openai.com.example.com/codex/device")
	do("start")
	soon("a strange page was taken", func() bool { return status().State == "error" })
	if st := status(); st.URL != "" || st.Code != "" {
		t.Fatalf("%+v", st)
	}
	os.Remove(filepath.Join(dir, "page"))

	// Another account is turned away, and signed out again.
	put("who", "other@example.com")
	do("start")
	soon("no code", func() bool { return status().Code == "ABCD-12345" })
	if st := status(); st.State != "pending" || st.URL != codexDevicePage || st.Connected {
		t.Fatalf("%+v", st)
	}
	put("approved", "true")
	soon("another account was taken", func() bool { return strings.Contains(status().Message, "another ChatGPT account") })
	if l.connected() || !strings.Contains(asked(), "account/logout") {
		t.Fatal(asked())
	}

	put("approved", "false")
	put("who", "Dana@example.com")
	do("start")
	soon("a refusal was not told", func() bool { return strings.Contains(status().Message, "didn't finish") })

	put("approved", "true")
	do("start")
	soon("not signed in", func() bool { return status().Connected })
	if st := status(); st.State != "connected" || st.Plan != "Pro Lite" || st.Account != "Dana@example.com" {
		t.Fatalf("%+v", st)
	}
	if got := card(); got.Unknown || got.Offer || got.Plan != "Pro Lite" || got.Manage == "" || !got.Usage.Stale {
		t.Fatalf("%+v", got)
	}
	var one planLimits
	if code := ask("GET", "limits?read=chatgpt", "", &one); code != 200 || one.Usage.Stale || one.Usage.Banked != 2 {
		t.Fatalf("%d %+v", code, one)
	}
	want := []usageWindow{{Label: "Session", Used: 30, Minutes: 300, Reset: "2027-01-01T23:04:48Z"}, {Label: "Weekly", Used: 4, Minutes: 10080}, {Label: "Weekly", Model: "GPT-9 Spark", Used: 7, Minutes: 10080}}
	if len(one.Usage.Windows) != len(want) {
		t.Fatalf("%+v", one.Usage)
	}
	for i := range want {
		if one.Usage.Windows[i] != want[i] {
			t.Errorf("got %+v, want %+v", one.Usage.Windows[i], want[i])
		}
	}
	// What Codex renewed is kept, on the disk too, and its folder is empty.
	again := newChatGPTLimits(l.ctx, l.path, l.dir, nil)
	if got := string(again.now.Auth); got != `{"n":2}` {
		t.Fatal(got)
	}
	if left, _ := os.ReadDir(l.dir); len(left) != 0 {
		t.Fatal(left)
	}

	// A reset is spent only when a limit is used up.
	if code, _, problem := do("reset"); code != 409 || !strings.Contains(problem, "no reset was spent") || strings.Contains(asked(), "consume") {
		t.Fatal(code, problem)
	}
	put("mode", "full")
	if code, _, problem := do("reset"); code != 200 || !strings.Contains(asked(), "consume") || l.usage.last.usedUp() {
		t.Fatal(code, problem, l.usage.last)
	}

	// Trouble keeps the last numbers and the sign-in. An ended one is offered again.
	put("mode", "broken")
	l.usage.last.Checked = 1
	if ask("GET", "limits?read=chatgpt", "", &one); !one.Usage.Stale || len(one.Usage.Windows) != 3 || !l.connected() {
		t.Fatalf("%+v", one)
	}
	put("mode", "ended")
	one = planLimits{}
	if ask("GET", "limits?read=chatgpt", "", &one); !one.Offer || !one.Unknown || l.connected() {
		t.Fatalf("%+v", one)
	}
	if _, err := os.Stat(l.path); err == nil {
		t.Fatal("the ended sign-in is still there")
	}

	// It goes with the plan it belongs to.
	put("mode", "")
	do("start")
	soon("not signed in again", func() bool { return status().Connected })
	if code := ask("POST", "chatgpt", `{"action":"disconnect"}`, nil); code != 200 {
		t.Fatal(code)
	}
	soon("it outlived the plan", func() bool { return len(l.session().Auth) == 0 })
	if code, _, _ := do("start"); code != 409 {
		t.Fatal(code)
	}
	for _, bad := range []string{"", "{}", `{"action":"x"}`, `{"action":"start","more":1}`} {
		if code := ask("POST", chatgptLimitsID, bad, nil); code != 400 {
			t.Fatal(bad, code)
		}
	}
}

// Giving up while the code waits ends the program.
func TestChatGPTLimitsCancel(t *testing.T) {
	m := newTestManaged(t, t.TempDir(), nil)
	signedIn(t, m.plans)
	l := m.plans.limits
	fakeCodex(t, l)
	l.start()
	for end := time.Now().Add(10 * time.Second); l.status().Code == ""; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("no code")
		}
	}
	l.cancel()
	if st := l.status(); st.State != "idle" || st.Message != "" {
		t.Fatalf("%+v", st)
	}
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if left, _ := os.ReadDir(l.dir); len(left) == 0 {
			return
		}
		if time.Now().After(end) {
			t.Fatal("it still runs")
		}
	}
}
