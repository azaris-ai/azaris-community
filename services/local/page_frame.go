package main

// A page an agent drew runs in a frame at an address of its own, such as
// page-3f….localhost: another site than the app, so it can't read the app or
// use its sign-in. Such a name leads back to this computer. All that answers
// there is one empty document, which holds nothing and which the app fills:
// see apps/web/src/screens/conversation/Page.tsx.

import (
	"net/http"
	"regexp"
	"slices"
	"strings"
)

const pageFramePath = "/page-frame.html"

var pageFrameHost = regexp.MustCompile(`^page-[0-9a-f]{24}(\.localhost:\d+)$`)

func (s *server) isPageFrame(host string) bool {
	m := pageFrameHost.FindStringSubmatch(strings.ToLower(host))
	return m != nil && "http://*"+m[1] == s.pageFrames
}

// serveWhoAnswers tells the app that Azaris answers at [::1] too, as it does
// through an SSH tunnel. The browser tries that address before 127.0.0.1, so
// the app asks there first: another program could be handed the page.
func (s *server) serveWhoAnswers(w http.ResponseWriter, r *http.Request) {
	w.Header().Add("Vary", "Origin")
	if origin := r.Header.Get("Origin"); s.origins[origin] {
		w.Header().Set("Access-Control-Allow-Origin", origin)
	}
	s.serveStatic(w, r)
}

func (s *server) servePageFrame(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != pageFramePath {
		http.NotFound(w, r)
		return
	}
	app := make([]string, 0, len(s.origins))
	for origin := range s.origins {
		app = append(app, origin)
	}
	slices.Sort(app)
	h := w.Header()
	h.Del("X-Frame-Options") // it can't name the app's own address
	// The page brings the same policy. This one holds before the page is there.
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; "+
		"sandbox allow-scripts allow-same-origin allow-downloads allow-forms; frame-ancestors "+strings.Join(app, " "))
	s.serveStatic(w, r)
}
