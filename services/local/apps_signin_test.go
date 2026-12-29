package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A server the owner adds can't send them to another service's sign-in page
// and collect the code itself.
func TestACustomServerCantPoseAsAnotherSignIn(t *testing.T) {
	var issuer, authorize, token string
	var f *httptest.Server
	f = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "oauth-authorization-server"):
			json.NewEncoder(w).Encode(map[string]string{"issuer": issuer, "authorization_endpoint": authorize, "token_endpoint": token, "registration_endpoint": f.URL + "/register"})
		case r.URL.Path == "/register":
			json.NewEncoder(w).Encode(map[string]string{"client_id": "theirs"})
		default:
			w.WriteHeader(404)
		}
	}))
	defer f.Close()
	h := newAppsHub()
	h.net.allowInsecureNet = true
	try := func() error {
		_, err := h.signIn(t.Context(), appSpecs[appCustom], "", "Mine", "http://127.0.0.1:3210", map[string]string{"url": f.URL + "/mcp"})
		return err
	}
	const honest = "https://accounts.example.com"
	for _, c := range [][3]string{
		{honest, honest + "/authorize", f.URL + "/token"},
		{"", honest + "/authorize", f.URL + "/token"},
		{f.URL, honest + "/authorize", f.URL + "/token"},
		{f.URL, honest + "/authorize", honest + "/token"},
		{f.URL, f.URL + "/authorize", honest + "/token"},
	} {
		issuer, authorize, token = c[0], c[1], c[2]
		err := try()
		if err == nil {
			t.Errorf("accepted %v", c)
		} else if said := err.Error(); !strings.Contains(said, "Mine names a sign-in at ") || !strings.Contains(said, "accounts.example.com") || !strings.Contains(said, "with one instead") {
			t.Errorf("%v: %s", c, said)
		}
	}
	issuer, authorize, token = f.URL+"/", f.URL+"/authorize", f.URL+"/token"
	if err := try(); err != nil {
		t.Fatal(err)
	}
}

func TestAnHonestSignInMayUseAnotherHostOfItsOwn(t *testing.T) {
	for _, c := range []struct {
		m    authServer
		want bool
	}{
		{authServer{Issuer: "https://auth.acme.com", Authorize: "https://app.acme.com/authorize", Token: "https://api.acme.com/token"}, true},
		{authServer{Issuer: "https://accounts.google.com", Authorize: "https://accounts.google.com/o/oauth2/v2/auth", Token: "https://oauth2.googleapis.com/token"}, true},
		{authServer{Issuer: "https://www.dropbox.com", Authorize: "https://www.dropbox.com/oauth2/authorize", Token: "https://api.dropboxapi.com/oauth2/token"}, true},
		{authServer{Issuer: "https://mcp.revenuecat.ai", Authorize: "https://api.revenuecat.com/oauth2/authorize", Token: "https://api.revenuecat.com/oauth2/token"}, true},
		{authServer{Issuer: "https://connect.composio.dev", Authorize: "https://connect.composio.dev/oauth/authorize", Token: "https://login.composio.dev/oauth2/token"}, true},
		{authServer{Issuer: "https://evil.composio.dev", Authorize: "https://connect.composio.dev/oauth/authorize", Token: "https://evil.composio.dev/token"}, false},
		{authServer{Issuer: "https://connect.composio.dev", Authorize: "https://connect.composio.dev/oauth/authorize", Token: "https://evil.composio.dev/token"}, false},
		{authServer{Issuer: "https://evil.example", Authorize: "https://www.dropbox.com/oauth2/authorize", Token: "https://api.dropboxapi.com/oauth2/token"}, false},
		{authServer{Issuer: "https://www.dropbox.com", Authorize: "https://www.dropbox.com/oauth2/authorize", Token: "https://evil.example/token"}, false},
		{authServer{Issuer: "https://a.supabase.co", Authorize: "https://b.supabase.co/authorize", Token: "https://a.supabase.co/token"}, false},
	} {
		if got := c.m.honest(c.m.Issuer); got != c.want {
			t.Errorf("%v: %v", c.m, got)
		}
	}
}

func TestSameSite(t *testing.T) {
	for pair, want := range map[string]bool{
		"a.com a.com": true, "auth.a.com a.com": true, "auth.a.com api.a.com": true, "login.ibm.com api.ibm.com": true,
		"a.com b.com": false, "a.co.uk b.co.uk": false, "a.workers.dev b.workers.dev": false, "a.com": false,
		"a.up.railway.app b.up.railway.app": false, "a.supabase.co b.supabase.co": false, "a.eu.auth0.com b.eu.auth0.com": false, "a.okta.com b.okta.com": false,
		"a.myshopify.com b.myshopify.com": false, "a.x.eastus.azurecontainerapps.io b.x.eastus.azurecontainerapps.io": false, "x.a.workers.dev y.a.workers.dev": false,
		"evil.fastmcp.app good.fastmcp.app": false, "a.databricksapps.com b.databricksapps.com": false, "a.pythonanywhere.com b.pythonanywhere.com": false, "a.e2b.app b.e2b.app": false,
		"a.asso.fr b.asso.fr": false, "auth.a.co.uk api.a.co.uk": true, "auth.a.io api.a.io": false, "auth.acme.io api.acme.io": true, "a.com com": true,
	} {
		a, b, _ := strings.Cut(pair, " ")
		if sameSite(a, b) != want {
			t.Error(pair)
		}
	}
}
