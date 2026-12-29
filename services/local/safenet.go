package main

// Requests to addresses the owner types, or that another service names. They
// only ever go to public HTTPS servers: never to this computer, the network it
// is on or a cloud's own metadata address.

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	safeTimeout    = 10 * time.Second
	maxURLChars    = 1024
	maxSecretChars = 512
	maxLabelRunes  = 48
)

var (
	composioHeaderModes = map[string]string{
		"x-api-key":          "x-api-key",
		"x-consumer-api-key": "x-consumer-api-key",
		"bearer":             "Authorization",
	}
	dnsLabelRE        = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
	errBlockedAddress = errors.New("blocked non-public network address")
)

// safeNet makes such requests.
type safeNet struct {
	allowInsecureNet bool // tests only: servers on this computer, over HTTP
	httpClient       *http.Client
	lookupIPAddr     func(ctx context.Context, host string) ([]net.IPAddr, error)
}

func newSafeNet() *safeNet {
	s := &safeNet{lookupIPAddr: net.DefaultResolver.LookupIPAddr}
	s.httpClient = s.buildSafeHTTPClient()
	return s
}

// validateNoInterpolation rejects MCP config variable expansion syntax (e.g.
// $VAR, ${VAR}, $(cmd)), backticks, and control characters so Hermes config
// loading can never expand runtime secrets or inject YAML/header lines.
func validateNoInterpolation(val string) error {
	if !utf8.ValidString(val) {
		return errors.New("must be valid UTF-8")
	}
	for _, r := range val {
		if r < 0x20 || r == 0x7f {
			return errors.New("must not contain control characters or newlines")
		}
		if r == '$' || r == '`' {
			return errors.New("must not contain '$' or template interpolation syntax")
		}
	}
	return nil
}

func validateSecretValue(val string, minLen int) error {
	if len(val) < minLen {
		return fmt.Errorf("must be at least %d characters", minLen)
	}
	if len(val) > maxSecretChars {
		return fmt.Errorf("must be at most %d characters", maxSecretChars)
	}
	if err := validateNoInterpolation(val); err != nil {
		return err
	}
	for _, r := range val {
		if r < 0x21 || r > 0x7e {
			return errors.New("must contain printable ASCII characters with no spaces")
		}
	}
	return nil
}

func validateDisplayLabel(val string, maxRunes int) error {
	if utf8.RuneCountInString(val) > maxRunes {
		return fmt.Errorf("must be at most %d characters", maxRunes)
	}
	if err := validateNoInterpolation(val); err != nil {
		return err
	}
	for _, r := range val {
		if !unicode.IsPrint(r) {
			return errors.New("must contain printable characters only")
		}
	}
	return nil
}

func buildComposioHeader(mode, key string) (string, string, error) {
	hdrName, ok := composioHeaderModes[mode]
	if !ok {
		return "", "", errors.New("unsupported Composio header mode")
	}
	if mode == "bearer" {
		return hdrName, "Bearer " + key, nil
	}
	return hdrName, key, nil
}

func validateCustomHTTPSURL(raw string, allowInsecure bool) error {
	_, err := parseStrictHTTPSURL(raw, allowInsecure)
	return err
}

func parseStrictHTTPSURL(raw string, allowInsecure bool) (*url.URL, error) {
	if len(raw) > maxURLChars {
		return nil, errors.New("Endpoint URL is too long.")
	}
	if err := validateNoInterpolation(raw); err != nil {
		return nil, errors.New("Endpoint URL " + err.Error() + ".")
	}
	for _, r := range raw {
		if r < 0x21 || r > 0x7e {
			return nil, errors.New("Endpoint URL must not contain spaces or non-ASCII characters.")
		}
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Opaque != "" {
		return nil, errors.New("Endpoint URL must be an absolute HTTPS URL.")
	}
	if u.User != nil || u.Fragment != "" {
		return nil, errors.New("Endpoint URL must not contain embedded credentials or a fragment.")
	}
	if allowInsecure {
		if u.Scheme != "https" && u.Scheme != "http" {
			return nil, errors.New("Endpoint URL must use HTTPS.")
		}
		return u, nil
	}
	if u.Scheme != "https" {
		return nil, errors.New("Endpoint URL must use HTTPS.")
	}
	if port := u.Port(); port != "" && port != "443" {
		return nil, errors.New("Endpoint URL must use the standard HTTPS port (443).")
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host == "" || !isPublicHostname(host) {
		return nil, errors.New("Endpoint URL must point to a public internet hostname (private, local, and IP-literal addresses are blocked).")
	}
	return u, nil
}

func isPublicHostname(host string) bool {
	if host == "" || len(host) > 253 {
		return false
	}
	// Block IP literals (IPv4 or IPv6) directly to prevent SSRF bypasses and raw IP metadata access.
	if net.ParseIP(host) != nil {
		return false
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return false
	}
	// Require a multi-label public DNS name and block local/internal suffixes.
	if !strings.Contains(host, ".") {
		return false
	}
	blockedSuffixes := []string{
		".localhost",
		".local",
		".internal",
		".home.arpa",
		".localdomain",
		".lan",
		".corp",
		".intranet",
	}
	if host == "localhost" {
		return false
	}
	for _, suf := range blockedSuffixes {
		if strings.HasSuffix(host, suf) {
			return false
		}
	}
	labels := strings.Split(host, ".")
	for _, label := range labels {
		if !dnsLabelRE.MatchString(label) {
			return false
		}
	}
	// TLD must not be all digits (blocks decimal/octal IPv4 encodings like 2130706433 or 0177.0.0.1).
	tld := labels[len(labels)-1]
	allDigits := true
	for _, r := range tld {
		if r < '0' || r > '9' {
			allDigits = false
			break
		}
	}
	return !allDigits
}

// isPublicIP returns true only for globally routable unicast IP addresses.
func isPublicIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	addr = addr.Unmap()
	if !addr.IsValid() || !addr.IsGlobalUnicast() || addr.IsPrivate() ||
		addr.IsLoopback() || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() ||
		addr.IsMulticast() || addr.IsUnspecified() {
		return false
	}
	if addr.Is4() {
		b := addr.As4()
		switch {
		case b[0] == 0: // 0.0.0.0/8 "this network"
			return false
		case b[0] == 100 && b[1] >= 64 && b[1] <= 127: // 100.64.0.0/10 CGNAT / Tailscale
			return false
		case b[0] == 192 && b[1] == 0 && b[2] == 0: // 192.0.0.0/24 IETF protocol assignments
			return false
		case b[0] == 192 && b[1] == 0 && b[2] == 2: // 192.0.2.0/24 TEST-NET-1
			return false
		case b[0] == 198 && (b[1] == 18 || b[1] == 19): // 198.18.0.0/15 benchmark
			return false
		case b[0] == 198 && b[1] == 51 && b[2] == 100: // 198.51.100.0/24 TEST-NET-2
			return false
		case b[0] == 203 && b[1] == 0 && b[2] == 113: // 203.0.113.0/24 TEST-NET-3
			return false
		case b[0] >= 224: // multicast & reserved 240.0.0.0/4
			return false
		}
	} else {
		b := addr.As16()
		// Block 2001:db8::/32 documentation, 64:ff9b::/96 NAT64 well-known prefix, 100::/64 discard.
		if b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8 {
			return false
		}
		if b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b {
			return false
		}
		if b[0] == 0x01 && b[1] == 0x00 && b[2] == 0x00 && b[3] == 0x00 &&
			b[4] == 0x00 && b[5] == 0x00 && b[6] == 0x00 && b[7] == 0x00 {
			return false
		}
	}
	return true
}

func (s *safeNet) buildSafeHTTPClient() *http.Client {
	dialer := &net.Dialer{
		Timeout:   5 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	tr := &http.Transport{
		Proxy:                 nil, // never leak credentials through an environment proxy
		DialContext:           s.safeDialContext(dialer),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          4,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: 8 * time.Second,
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
		},
	}
	return &http.Client{
		Transport: tr,
		Timeout:   safeTimeout,
		// Never follow redirects: credentials must never be forwarded to another host or path.
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (s *safeNet) safeDialContext(dialer *net.Dialer) func(ctx context.Context, network, addr string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		if s.allowInsecureNet {
			return dialer.DialContext(ctx, network, addr)
		}
		if !isPublicHostname(strings.ToLower(strings.TrimSuffix(host, "."))) {
			return nil, errBlockedAddress
		}
		lookup := s.lookupIPAddr
		if lookup == nil {
			lookup = net.DefaultResolver.LookupIPAddr
		}
		ips, err := lookup(ctx, host)
		if err != nil || len(ips) == 0 {
			return nil, fmt.Errorf("dns lookup failed")
		}
		// Reject the entire host if ANY resolved address is non-public (defends against split-horizon / DNS rebinding).
		for _, ip := range ips {
			if !isPublicIP(ip.IP) {
				return nil, errBlockedAddress
			}
		}
		var lastErr error
		for _, ip := range ips {
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port))
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		return nil, lastErr
	}
}

func isAllowedIntegrationOrigin(origin, host string) bool {
	if origin == "" || origin == "null" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return false
	}
	if host != "" && strings.EqualFold(u.Host, host) {
		return true
	}
	return u.Scheme == "http" && isLoopbackHost(u.Hostname()) && u.Port() != ""
}

type limitedBuffer struct {
	buf   bytes.Buffer
	limit int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	rem := b.limit - b.buf.Len()
	if rem > 0 {
		if len(p) > rem {
			b.buf.Write(p[:rem])
		} else {
			b.buf.Write(p)
		}
	}
	return len(p), nil
}

func (b *limitedBuffer) String() string {
	return b.buf.String()
}
