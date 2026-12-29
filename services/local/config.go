package main

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

const (
	defaultPort   = 3210
	defaultWebDir = "../../apps/web/dist"
	defaultModel  = "hermes-agent"
)

// config is everything the server reads from the environment. It is loaded
// once at startup; nothing in it ever comes from a browser request.
type config struct {
	Port      int
	WebDir    string
	DevOrigin string // optional extra loopback origin allowed to call /api ("" = none)

	// Live mode only. HermesBase is nil in replay mode.
	HermesBase  *url.URL
	HermesKey   string
	HermesModel string
}

func (c config) mode() string {
	if c.HermesBase != nil {
		return "live"
	}
	return "replay"
}

var (
	digitsRE = regexp.MustCompile(`^[0-9]{1,5}$`)
	modelRE  = regexp.MustCompile(`^[A-Za-z0-9._:/-]{1,128}$`)
)

func loadConfig(getenv func(string) string) (config, error) {
	cfg := config{Port: defaultPort, WebDir: defaultWebDir, HermesModel: defaultModel}

	if p := getenv("PORT"); p != "" {
		if !digitsRE.MatchString(p) {
			return cfg, errors.New("PORT must be digits only")
		}
		n, _ := strconv.Atoi(p)
		if n < 1 || n > 65535 {
			return cfg, errors.New("PORT must be between 1 and 65535")
		}
		cfg.Port = n
	}

	if d := getenv("AZARIS_WEB_DIR"); d != "" {
		cfg.WebDir = d
	}

	if o := getenv("AZARIS_DEV_ORIGIN"); o != "" {
		norm, err := parseLoopbackOrigin(o)
		if err != nil {
			return cfg, fmt.Errorf("AZARIS_DEV_ORIGIN: %w", err)
		}
		cfg.DevOrigin = norm
	}

	base := getenv("HERMES_BASE_URL")
	if base == "" {
		return cfg, nil // replay mode
	}
	u, err := parseHermesBase(base)
	if err != nil {
		return cfg, fmt.Errorf("HERMES_BASE_URL: %w", err)
	}
	key := strings.TrimSpace(getenv("HERMES_API_KEY"))
	if key == "" {
		return cfg, errors.New("HERMES_API_KEY is required when HERMES_BASE_URL is set")
	}
	for _, r := range key {
		if r < 0x21 || r > 0x7e {
			return cfg, errors.New("HERMES_API_KEY must be printable ASCII with no spaces")
		}
	}
	if m := getenv("HERMES_MODEL"); m != "" {
		if !modelRE.MatchString(m) {
			return cfg, errors.New("HERMES_MODEL has unexpected characters")
		}
		cfg.HermesModel = m
	}
	cfg.HermesBase, cfg.HermesKey = u, key
	return cfg, nil
}

// parseHermesBase accepts https for any host, and plain http only for a
// loopback host, so the API key never crosses a network in clear text.
func parseHermesBase(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return nil, errors.New("must be an absolute http(s) URL")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return nil, errors.New("must not contain credentials, a query or a fragment")
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !isLoopbackHost(u.Hostname()) {
			return nil, errors.New("plain http is only allowed for a loopback host; use https")
		}
	default:
		return nil, errors.New("scheme must be http or https")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = ""
	return u, nil
}

func parseLoopbackOrigin(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || u.Port() == "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New(`must look like "http://127.0.0.1:5173"`)
	}
	h := strings.ToLower(u.Hostname())
	if h != "127.0.0.1" && h != "localhost" {
		return "", errors.New("host must be 127.0.0.1 or localhost")
	}
	return "http://" + net.JoinHostPort(h, u.Port()), nil
}

func isLoopbackHost(h string) bool {
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}
