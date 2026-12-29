package main

// Provider access check: POST /api/setup/check asks the chosen provider, at
// its fixed host, whether a key is accepted and a model is listed. It reads
// metadata only (key info and model listings) and never runs inference, so
// it costs nothing and proves less than a real turn: a model can be listed
// and still refuse a request later (billing, rate limits, region).
//
// The browser never picks a host: requests go to the managedProvider's
// fixed BaseURL host over HTTPS, with no proxy and no redirects. The key,
// typed or saved, is never echoed or logged.

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	providerCheckTimeout = 10 * time.Second
	providerCheckMaxBody = 1 << 20
	providerCheckBodyCap = 4 << 10
)

// Reuse the integration probe's direct TLS transport. It checks every
// resolved IP and dials the validated address without a second DNS lookup.
var providerCheckTransport http.RoundTripper = (&safeNet{}).buildSafeHTTPClient().Transport

var errCheckRedirect = errors.New("redirect refused")

func providerCheckClient() *http.Client {
	return &http.Client{
		Transport: providerCheckTransport,
		Timeout:   providerCheckTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errCheckRedirect
		},
	}
}

type providerCheckRequest struct {
	Provider *string `json:"provider"`
	Model    *string `json:"model"`
	APIKey   *string `json:"apiKey"`
}

// providerCheckResult is what the browser sees. Status is one of:
// "ok", "invalid_key", "model_not_found", "no_credits", "rate_limited",
// "unreachable", "error". Kind is always "metadata": a turn was not run.
type providerCheckResult struct {
	OK        bool   `json:"ok"`
	Status    string `json:"status"`
	Kind      string `json:"kind"`
	Provider  string `json:"provider"`
	Model     string `json:"model"`
	KeySource string `json:"keySource"` // "entered" | "saved"
	KeyValid  *bool  `json:"keyValid,omitempty"`
	ModelOK   *bool  `json:"modelListed,omitempty"`
	Message   string `json:"message"`
	CheckedAt string `json:"checkedAt"`
}

// checkProvider handles POST /api/setup/check.
func (m *managedRuntime) checkProvider(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if r.Header.Get("Origin") == "" {
		writeError(w, http.StatusForbidden, "Origin header required.")
		return
	}
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json.")
		return
	}
	var req providerCheckRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, providerCheckBodyCap))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "Request body must be JSON: {provider, model, apiKey}.")
		return
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "Request body must be a single JSON object.")
		return
	}
	if req.Provider == nil {
		writeError(w, http.StatusBadRequest, "provider is required.")
		return
	}
	prov, ok := findManagedProvider(*req.Provider)
	if !ok || prov.KeyEnv == "" {
		writeError(w, http.StatusBadRequest, "Unknown API key provider.")
		return
	}
	model := prov.Model
	if req.Model != nil && strings.TrimSpace(*req.Model) != "" {
		model = strings.TrimSpace(*req.Model)
	}
	if !validCredentialModel(model) {
		writeError(w, http.StatusBadRequest, "model has unexpected characters.")
		return
	}
	key, source := "", "entered"
	if req.APIKey != nil {
		key = strings.TrimSpace(*req.APIKey)
	}
	if key == "" {
		// The saved key must belong to this provider and configured endpoint.
		key, source = m.savedKey(prov), "saved"
		if key == "" {
			writeError(w, http.StatusBadRequest, "apiKey is required.")
			return
		}
	} else if err := validAPIKey(key); err != nil {
		writeError(w, http.StatusBadRequest, "That API key doesn't look right.")
		return
	}

	res := runProviderCheck(r.Context(), prov, model, key)
	res.KeySource = source
	log.Printf("managed: provider check %s: %s", prov.ID, res.Status) // never the key or model body
	writeJSON(w, http.StatusOK, res)
}

// safeModelPath rejects ids that could walk out of the models path.
func safeModelPath(model string) bool {
	for _, seg := range strings.Split(model, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

func runProviderCheck(ctx context.Context, prov managedProvider, model, key string) providerCheckResult {
	res := providerCheckResult{Kind: "metadata", Provider: prov.ID, Model: model,
		CheckedAt: time.Now().UTC().Format(time.RFC3339)}
	base, err := url.Parse(prov.BaseURL)
	if err != nil || base.Scheme != "https" || base.Host == "" {
		return res.fail("error", "This provider can't be checked.")
	}
	c := &checker{client: providerCheckClient(), base: base, key: key, provider: prov.ID}
	switch prov.ID {
	case "openai", "xai", "anthropic":
		return c.modelDetails(ctx, res, model)
	case "custom":
		return c.customModel(ctx, res, model)
	case "openrouter":
		return c.openRouter(ctx, res, model)
	}
	return res.fail("error", "This provider can't be checked.")
}

func (r providerCheckResult) fail(status, msg string) providerCheckResult {
	r.OK, r.Status, r.Message = false, status, msg
	return r
}

type checker struct {
	client   *http.Client
	base     *url.URL
	key      string
	provider string
	query    url.Values // optional
	limit    int64      // response size; providerCheckMaxBody when 0
}

// get fetches base path + segs (each escaped) from the fixed host.
func (c *checker) get(ctx context.Context, segs ...string) (int, []byte, error) {
	u := *c.base
	u.RawQuery, u.Fragment, u.User = c.query.Encode(), "", nil
	raw := strings.TrimRight(u.EscapedPath(), "/")
	plain := strings.TrimRight(u.Path, "/")
	for _, s := range segs {
		raw += "/" + url.PathEscape(s)
		plain += "/" + s
	}
	u.Path, u.RawPath = plain, raw
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return 0, nil, err
	}
	if req.URL.Host != c.base.Host || req.URL.Scheme != "https" {
		return 0, nil, errors.New("host mismatch")
	}
	req.Header.Set("Accept", "application/json")
	if c.provider == "anthropic" {
		req.Header.Set("x-api-key", c.key)
		req.Header.Set("anthropic-version", "2023-06-01")
	} else {
		req.Header.Set("Authorization", "Bearer "+c.key)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	limit := c.limit
	if limit == 0 {
		limit = providerCheckMaxBody
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, body, nil
}

func boolp(b bool) *bool { return &b }

// commonStatus leaves successful responses and model-specific 404s to the caller.
func commonStatus(res providerCheckResult, code int, err error) (providerCheckResult, bool) {
	switch {
	case err != nil:
		if errors.Is(err, errCheckRedirect) {
			return res.fail("error", "The provider answered with a redirect, which isn't followed."), true
		}
		return res.fail("unreachable", "Couldn't reach the provider. Check this machine's internet connection."), true
	case code == http.StatusUnauthorized || code == http.StatusForbidden:
		res.KeyValid = boolp(false)
		return res.fail("invalid_key", "The provider rejected this API key."), true
	case code == http.StatusTooManyRequests:
		return res.fail("rate_limited", "The provider is rate limiting this key. Try again in a minute."), true
	case code == http.StatusPaymentRequired:
		res.KeyValid = boolp(true)
		return res.fail("no_credits", "The key works but the account has no credit left."), true
	case code >= 500:
		return res.fail("unreachable", "The provider is having trouble. Try again shortly."), true
	case code < 200 || code > 299:
		if code == http.StatusNotFound {
			return res, false // caller decides what 404 means
		}
		return res.fail("error", "The provider returned an unexpected answer."), true
	}
	return res, false
}

// Each service offers a read-only lookup by model ID. Anthropic uses a
// versioned models path relative to its root endpoint.
func (c *checker) modelDetails(ctx context.Context, res providerCheckResult, model string) providerCheckResult {
	segments := []string{"models", model}
	if c.provider == "anthropic" {
		segments = append([]string{"v1"}, segments...)
	}
	code, body, err := c.get(ctx, segments...)
	if r, done := commonStatus(res, code, err); done {
		return r
	}
	if code == http.StatusNotFound {
		res.ModelOK = boolp(false)
		return res.fail("model_not_found", "The provider couldn't find this model for this key. Check the name and access permissions.")
	}
	var metadata struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(body, &metadata) != nil || metadata.ID == "" {
		return res.fail("error", "The provider returned incomplete model information.")
	}
	res.KeyValid = boolp(true)
	res.ModelOK = boolp(true)
	res.OK, res.Status = true, "ok"
	res.Message = "Key accepted and model listed."
	return res
}

// OpenAI-compatible servers often support only the list endpoint. Listing
// can be public, so do not present a match as proof the key is valid.
func (c *checker) customModel(ctx context.Context, res providerCheckResult, model string) providerCheckResult {
	code, body, err := c.get(ctx, "models")
	if r, done := commonStatus(res, code, err); done {
		return r
	}
	var listing struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if code == http.StatusNotFound || json.Unmarshal(body, &listing) != nil || listing.Data == nil {
		return res.fail("error", "This endpoint did not return a compatible model list.")
	}
	for _, entry := range listing.Data {
		if entry.ID == model {
			res.ModelOK = boolp(true)
			res.OK, res.Status = true, "ok"
			res.Message = "Model listed. The endpoint may allow public listings. Send a message to verify your key."
			return res
		}
	}
	res.ModelOK = boolp(false)
	return res.fail("model_not_found", "This model is absent from the endpoint’s model list.")
}

// openRouter: GET /key validates the key (free, read-only); then
// GET /models/{author}/{slug}/endpoints lists where the model runs.
func (c *checker) openRouter(ctx context.Context, res providerCheckResult, model string) providerCheckResult {
	code, body, err := c.get(ctx, "key")
	if r, done := commonStatus(res, code, err); done {
		return r
	}
	if code == http.StatusNotFound {
		return res.fail("error", "The provider returned an unexpected answer.")
	}
	var keyInfo struct {
		Data *struct {
			LimitRemaining *float64 `json:"limit_remaining"`
		} `json:"data"`
	}
	if json.Unmarshal(body, &keyInfo) != nil || keyInfo.Data == nil {
		return res.fail("error", "The provider returned an unexpected answer.")
	}
	res.KeyValid = boolp(true)
	if lr := keyInfo.Data.LimitRemaining; lr != nil && *lr <= 0 {
		return res.fail("no_credits", "This key has reached its spending limit.")
	}

	segs := append([]string{"models"}, strings.Split(model, "/")...)
	segs = append(segs, "endpoints")
	code, body, err = c.get(ctx, segs...)
	if r, done := commonStatus(res, code, err); done {
		return r
	}
	var ep struct {
		Data *struct {
			Endpoints []json.RawMessage `json:"endpoints"`
		} `json:"data"`
	}
	if code != http.StatusNotFound && (json.Unmarshal(body, &ep) != nil || ep.Data == nil) {
		return res.fail("error", "The provider returned incomplete model information.")
	}
	if code == http.StatusNotFound || len(ep.Data.Endpoints) == 0 {
		res.ModelOK = boolp(false)
		return res.fail("model_not_found", "The key works. OpenRouter lists no endpoints for this ID. Automatic routing aliases may still work.")
	}
	res.ModelOK = boolp(true)
	res.OK, res.Status = true, "ok"
	res.Message = "Key accepted and model listed."
	return res
}
