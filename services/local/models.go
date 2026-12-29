package main

// The model picker's data. GET /api/models lists what each saved connection
// can run: the provider's own model list for an API key, and the list Hermes
// reports for a plan. Lists are metadata requests to the provider's fixed
// host (provider_check.go). They never run a model, and a list that cannot be
// read falls back to the built-in catalog instead of hiding choices.

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type modelRow struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Vendor      string  `json:"vendor"`
	Provider    string  `json:"provider"`
	Source      string  `json:"source"`
	Cost        string  `json:"cost,omitempty"`
	Input       float64 `json:"input,omitempty"`
	Output      float64 `json:"output,omitempty"`
	ContextK    int     `json:"contextK,omitempty"`
	Vision      bool    `json:"vision,omitempty"`
	Reasoning   bool    `json:"reasoning,omitempty"`
	Recommended bool    `json:"recommended,omitempty"`
	New         bool    `json:"new,omitempty"`
	MaxEffort   bool    `json:"maxEffort,omitempty"`
}

type modelList struct {
	Provider string     `json:"provider"`
	Model    string     `json:"model"`
	Effort   string     `json:"effort"` // the agent's own; "" is Medium
	Models   []modelRow `json:"models"`
}

const (
	modelListTimeout = 8 * time.Second
	modelListMaxBody = 8 << 20
	modelListTTL     = 10 * time.Minute
	modelListRetry   = time.Minute
	modelsPerVendor  = 8
)

type cachedModels struct {
	key     [32]byte
	rows    []modelRow
	expires time.Time
}

type modelCache struct {
	mu   sync.Mutex
	list map[string]cachedModels
}

func (m *managedRuntime) serveModels(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	writeJSON(w, http.StatusOK, m.listModels(r.Context()))
}

func (m *managedRuntime) listModels(ctx context.Context) modelList {
	out := modelList{Models: []modelRow{}}
	m.mu.Lock()
	if m.settings != nil {
		out.Provider, out.Model, out.Effort = m.settings.Provider, m.settings.Model, m.settings.Effort
	}
	m.mu.Unlock()
	if m.memory != nil {
		return out
	}

	ctx, cancel := context.WithTimeout(ctx, modelListTimeout)
	defer cancel()
	var saved []managedProvider
	plans := false
	for _, p := range append(append(apiProviders(), planProviders...), nativeProviders...) {
		if _, plan := planProvider(p.ID); plan {
			if m.plans == nil || !m.plans.connected(p.ID) {
				continue
			}
			plans = true
		} else if m.savedKey(p) == "" {
			continue
		}
		saved = append(saved, p)
	}
	var reported map[string][]string
	if plans {
		reported = m.planModels(ctx)
	}
	windows := map[string]int{}
	if m.plans != nil && m.plans.connected(chatgptID) {
		reported = maps.Clone(reported)
		if reported == nil {
			reported = map[string][]string{}
		}
		reported[chatgptProvider.Hermes] = nil
		for _, model := range m.plans.chatgpt.catalog(ctx) {
			reported[chatgptProvider.Hermes] = append(reported[chatgptProvider.Hermes], model.Slug)
			windows[model.Slug] = model.Context / 1000
		}
	}
	lists := make([][]modelRow, len(saved))
	var wg sync.WaitGroup
	for i, p := range saved {
		if _, plan := planProvider(p.ID); plan {
			lists[i] = planRows(p, reported[p.Hermes])
			for j := range lists[i] {
				if k := windows[lists[i][j].ID]; p.ID == chatgptID && k > 0 {
					lists[i][j].ContextK = k
				}
			}
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			m.mu.Lock()
			saved, _ := m.settings.credential(p)
			m.mu.Unlock()
			rows := m.keyRows(ctx, p, saved.APIKey)
			if saved.Model != "" && !slices.ContainsFunc(rows, func(r modelRow) bool { return r.ID == saved.Model }) {
				rows = append(slices.Clone(rows), describeModel(p.ID, saved.Model))
			}
			lists[i] = rows
		}()
	}
	wg.Wait()
	out.Models = arrange(lists, out.Provider, out.Model)
	return out
}

// arrange groups rows by vendor, recommended first. The active connection
// keeps all its models. A model on several other connections appears once,
// on the one that costs least to use: a plan, the vendor's key, then a router.
func arrange(lists [][]modelRow, provider, model string) []modelRow {
	rows := []modelRow{}
	for _, list := range lists {
		rows = append(rows, list...)
	}
	if model != "" && !slices.ContainsFunc(rows, func(r modelRow) bool { return r.Provider == provider && r.ID == model }) {
		rows = append(rows, describeModel(provider, model))
	}
	rank := func(r modelRow) int {
		if r.Provider == provider {
			return 0
		}
		if _, plan := planProvider(r.Provider); plan {
			return 1
		}
		if r.Provider == "openrouter" {
			return 3
		}
		return 2
	}
	slices.SortStableFunc(rows, func(a, b modelRow) int { return rank(a) - rank(b) })
	seen := map[string]bool{}
	kept := rows[:0]
	for _, r := range rows {
		if r.Provider != provider {
			if seen[r.Name] {
				continue
			}
			seen[r.Name] = true
		}
		kept = append(kept, r)
	}
	slices.SortStableFunc(kept, func(a, b modelRow) int {
		if d := vendorRank(a.Vendor) - vendorRank(b.Vendor); d != 0 {
			return d
		}
		switch {
		case a.Recommended == b.Recommended:
			return 0
		case a.Recommended:
			return -1
		}
		return 1
	})
	return kept
}

func sourceLabel(provider string) string {
	switch provider {
	case "chatgpt":
		return "ChatGPT plan"
	case "supergrok":
		return "SuperGrok plan"
	case "claude-plan":
		return "Claude plan"
	case "custom":
		return "Your endpoint"
	}
	if p, ok := modelProvider(provider); ok {
		return p.Name + " key"
	}
	return ""
}

var vendorPrefixes = map[string]string{
	"openai": "openai", "anthropic": "anthropic", "google": "google", "x-ai": "xai",
	"moonshotai": "moonshot", "z-ai": "zai", "qwen": "qwen", "deepseek": "deepseek",
	"minimax": "minimax", "mistralai": "mistral",
}

func providerVendor(provider string) string {
	switch provider {
	case "openai", "chatgpt":
		return "openai"
	case "anthropic", "claude-plan":
		return "anthropic"
	case "xai", "supergrok":
		return "xai"
	}
	return "other"
}

func describeModel(provider, id string) modelRow {
	if m, ok := catalogEntry(provider, id); ok {
		return catalogRow(provider, id, m)
	}
	row := modelRow{ID: id, Name: id, Vendor: providerVendor(provider), Provider: provider,
		Source: sourceLabel(provider), MaxEffort: supportsMaxEffort(id)}
	if prefix, bare, ok := strings.Cut(id, "/"); ok && provider == "openrouter" {
		row.Vendor = "other"
		if v := vendorPrefixes[prefix]; v != "" {
			row.Vendor, row.Name = v, modelName(bare)
		}
	} else if row.Vendor != "other" {
		row.Name = modelName(id)
	}
	return row
}

func catalogRow(provider, id string, m catalogModel) modelRow {
	row := modelRow{ID: id, Name: m.Name, Vendor: m.Vendor, Provider: provider, Source: sourceLabel(provider),
		ContextK: m.ContextK, Vision: m.Vision, Reasoning: m.Reasoning, Recommended: m.Recommended,
		New: recentlyAdded(m.Added, time.Now()), MaxEffort: supportsMaxEffort(id), Cost: costTag(m.Input, m.Output)}
	if _, plan := planProvider(provider); !plan {
		row.Input, row.Output = m.Input, m.Output
	}
	return row
}

// modelName reads a vendor's ID as a name: "claude-haiku-5-5" is "Claude
// Haiku 5.5" and "gpt-6.1-terra" is "GPT-6.1 Terra".
func modelName(id string) string {
	var words []string
	for _, part := range strings.Split(datedModel.ReplaceAllString(id, ""), "-") {
		if part == "" {
			continue
		}
		last := len(words) - 1
		switch {
		case last >= 0 && shortNumber.MatchString(part) && shortNumber.MatchString(words[last]):
			words[last] += "." + part
		case last == 0 && words[0] == "GPT":
			words[0] += "-" + part
		case part == "gpt" || part == "glm":
			words = append(words, strings.ToUpper(part))
		default:
			words = append(words, strings.ToUpper(part[:1])+part[1:])
		}
	}
	return strings.Join(words, " ")
}

var (
	shortNumber = regexp.MustCompile(`^\d{1,2}$`)
	datedModel  = regexp.MustCompile(`-(\d{8}|\d{4}-\d{2}-\d{2})$`)
	chatGPT     = regexp.MustCompile(`^gpt-([5-9]|\d\d)`)
	smallModel  = regexp.MustCompile(`(?:^|[-/])(\d+(?:\.\d+)?)b(?:[-.]|$)`)
	// Models for speech, pictures, search or code completion rather than agents.
	specialist = regexp.MustCompile(`audio|image|imagine|video|tts|transcribe|realtime|live|search|embed|instruct|moderation|safeguard|guard|voxtral|codex|coder|devstral|-code|-build|-chat|customtools|-exp|robotics|computer-use|cyber|banana|omni|multi-agent`)
)

func agentModel(id string) bool {
	id = strings.ToLower(id)
	if specialist.MatchString(id) {
		return false
	}
	for _, size := range smallModel.FindAllStringSubmatch(id, -1) {
		if b, err := strconv.ParseFloat(size[1], 64); err == nil && b < 30 {
			return false
		}
	}
	return true
}

// vendorModel reports whether a vendor's own list entry can run an agent.
func vendorModel(vendor, id string) bool {
	if !validCredentialModel(id) || !agentModel(id) {
		return false
	}
	switch vendor {
	case "openai":
		return chatGPT.MatchString(id)
	case "anthropic":
		return strings.HasPrefix(id, "claude-")
	case "xai":
		return strings.HasPrefix(id, "grok-")
	}
	return true
}

// vendorRows describes a list of the vendor's own IDs. A dated snapshot or a
// "-pro" or "-preview" variant is left out when its base model is listed.
func vendorRows(p managedProvider, ids []string) []modelRow {
	vendor := providerVendor(p.ID)
	listed := map[string]bool{}
	for _, id := range ids {
		listed[id] = true
	}
	var rows []modelRow
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] || !vendorModel(vendor, id) {
			continue
		}
		if _, known := catalogEntry(p.ID, id); !known && variantOf(id, listed) {
			continue
		}
		seen[id] = true
		rows = append(rows, describeModel(p.ID, id))
	}
	// Vendors list models in no useful order. Follow the catalog, then put
	// the highest version first.
	order := func(id string) int {
		i := slices.IndexFunc(modelCatalog, func(m catalogModel) bool { return m.Native == id })
		if i < 0 {
			return len(modelCatalog)
		}
		return i
	}
	slices.SortStableFunc(rows, func(a, b modelRow) int {
		if d := order(a.ID) - order(b.ID); d != 0 {
			return d
		}
		return strings.Compare(b.ID, a.ID)
	})
	return rows
}

func variantOf(id string, listed map[string]bool) bool {
	if base := datedModel.ReplaceAllString(id, ""); base != id && listed[base] {
		return true
	}
	for _, suffix := range []string{"-pro", "-preview"} {
		if base, ok := strings.CutSuffix(id, suffix); ok && listed[base] {
			return true
		}
	}
	return false
}

func catalogRows(p managedProvider) []modelRow {
	var rows []modelRow
	for _, m := range modelCatalog {
		switch {
		case p.ID == "openrouter" && m.Recommended && m.OpenRouter != "":
			rows = append(rows, catalogRow(p.ID, m.OpenRouter, m))
		case p.ID != "openrouter" && m.Native != "" && m.Vendor == providerVendor(p.ID):
			rows = append(rows, catalogRow(p.ID, m.Native, m))
		}
	}
	return rows
}

// --- plans ---

// planModel accepts a model of the plan's own vendor. The plan itself decides
// whether the account can run it.
func planModel(p managedProvider, id string) bool {
	return id == p.Model || (validCredentialModel(id) && vendorModel(providerVendor(p.ID), id))
}

func planRows(p managedProvider, ids []string) []modelRow {
	rows := vendorRows(p, ids)
	if len(rows) == 0 {
		// Without the account's list, offer only the model Community tests.
		return []modelRow{describeModel(p.ID, p.Model)}
	}
	return rows
}

// planModels asks the running gateway which models each signed-in plan has,
// other than ChatGPT. Those sign-ins stay with Hermes.
func (m *managedRuntime) planModels(ctx context.Context) map[string][]string {
	b, proc := m.current()
	if b == nil || proc == nil || proc.exited() {
		return nil
	}
	u := b.base.JoinPath("/api/model/options")
	u.RawQuery = url.Values{"include_unconfigured": {"false"}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Authorization", "Bearer "+b.key)
	resp, err := b.client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	var data struct {
		Providers []struct {
			Slug   string   `json:"slug"`
			Models []string `json:"models"`
		} `json:"providers"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, modelListMaxBody)).Decode(&data) != nil {
		return nil
	}
	out := map[string][]string{}
	for _, p := range data.Providers {
		for _, id := range p.Models {
			// The Claude plugin marks long-context routes. The plain ID works too.
			out[p.Slug] = append(out[p.Slug], strings.TrimSuffix(id, "[1m]"))
		}
	}
	return out
}

// --- API keys ---

func (m *managedRuntime) keyRows(ctx context.Context, p managedProvider, key string) []modelRow {
	sum := sha256.Sum256([]byte(p.BaseURL + "\x00" + key))
	m.models.mu.Lock()
	hit, ok := m.models.list[p.ID]
	m.models.mu.Unlock()
	if ok && hit.key == sum && time.Now().Before(hit.expires) {
		return hit.rows
	}
	rows := fetchKeyRows(ctx, p, key)
	ttl := modelListTTL
	if len(rows) == 0 {
		rows, ttl = catalogRows(p), modelListRetry
	}
	m.models.mu.Lock()
	defer m.models.mu.Unlock()
	if m.models.list == nil {
		m.models.list = map[string]cachedModels{}
	}
	m.models.list[p.ID] = cachedModels{sum, rows, time.Now().Add(ttl)}
	return rows
}

type listedModel struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Created       int64  `json:"created"`
	ContextLength int    `json:"context_length"`
	Architecture  struct {
		Input  []string `json:"input_modalities"`
		Output []string `json:"output_modalities"`
	} `json:"architecture"`
	Pricing struct {
		Prompt     string `json:"prompt"`
		Completion string `json:"completion"`
	} `json:"pricing"`
	Parameters []string `json:"supported_parameters"`
}

func fetchKeyRows(ctx context.Context, p managedProvider, key string) []modelRow {
	base, err := url.Parse(p.BaseURL)
	if err != nil || base.Scheme != "https" || base.Host == "" {
		return nil
	}
	c := &checker{client: providerCheckClient(), base: base, key: key, provider: p.ID, limit: modelListMaxBody}
	path := []string{"models"}
	if p.ID == "anthropic" {
		path = []string{"v1", "models"}
		c.query = url.Values{"limit": {"1000"}}
	}
	code, body, err := c.get(ctx, path...)
	var listing struct {
		Data []listedModel `json:"data"`
	}
	if err != nil || code != http.StatusOK || json.Unmarshal(body, &listing) != nil {
		return nil
	}
	if p.ID == "openrouter" {
		return routerRows(listing.Data, time.Now())
	}
	ids := make([]string, 0, len(listing.Data))
	for _, m := range listing.Data {
		ids = append(ids, strings.TrimPrefix(m.ID, "models/")) // Google prefixes its IDs
	}
	if p.ID != "custom" {
		return vendorRows(p, ids)
	}
	var rows []modelRow
	for _, id := range ids {
		if validCredentialModel(id) && len(rows) < 200 {
			rows = append(rows, describeModel(p.ID, id))
		}
	}
	return rows
}

// routerRows keeps the vendors in the picker's rail: models that call tools
// and answer in text, released within a year, newest first, a few per vendor.
func routerRows(all []listedModel, now time.Time) []modelRow {
	slices.SortStableFunc(all, func(a, b listedModel) int { return int(min(max(b.Created-a.Created, -1), 1)) })
	listed := map[string]bool{}
	for _, m := range all {
		listed[m.ID] = true
	}
	var rows []modelRow
	count := map[string]int{}
	for _, m := range all {
		prefix, _, _ := strings.Cut(m.ID, "/")
		vendor := vendorPrefixes[prefix]
		input, errIn := strconv.ParseFloat(m.Pricing.Prompt, 64)
		output, errOut := strconv.ParseFloat(m.Pricing.Completion, 64)
		if vendor == "" || strings.Contains(m.ID, ":") || !validCredentialModel(m.ID) || errIn != nil || errOut != nil || input < 0 || output < 0 ||
			!slices.Contains(m.Parameters, "tools") || !slices.Contains(m.Architecture.Output, "text") || slices.Contains(m.Architecture.Output, "image") {
			continue
		}
		row := describeModel("openrouter", m.ID)
		if !row.Recommended {
			if !agentModel(m.ID) || variantOf(m.ID, listed) || now.Sub(time.Unix(m.Created, 0)) > 365*24*time.Hour || count[vendor] >= modelsPerVendor {
				continue
			}
			count[vendor]++
			if name := strings.TrimSpace(m.Name); name != "" && len(name) <= 80 {
				if _, short, ok := strings.Cut(name, ": "); ok {
					name = short
				}
				row.Name = name
			}
		}
		row.Input, row.Output = input*1e6, output*1e6
		row.Cost = costTag(row.Input, row.Output)
		row.ContextK = m.ContextLength / 1000
		row.Vision = slices.Contains(m.Architecture.Input, "image")
		row.Reasoning = slices.Contains(m.Parameters, "reasoning")
		row.New = now.Sub(time.Unix(m.Created, 0)) < 14*24*time.Hour
		rows = append(rows, row)
	}
	return rows
}

// --- one chat's own choices ---

// turnChoice is what one chat set for itself. Hermes applies it to that run
// only; the agent's defaults stay in its config.
type turnChoice struct {
	Provider, Model, Effort string
}

// fastProvider is the connection that has a Fast mode.
const fastProvider = chatgptID

type turnChoiceKey struct{}

// allowedChoice drops a chat's model once the agent moved to another
// connection. That chat then follows the agent, as the picker shows.
func (m *managedRuntime) allowedChoice(c turnChoice) turnChoice {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.memory != nil || m.live == nil {
		return turnChoice{}
	}
	p, ok := modelProvider(m.live.Provider)
	_, plan := planProvider(m.live.Provider)
	if !ok || c.Provider != p.ID || (plan && !planModel(p, c.Model)) {
		c.Provider, c.Model = "", ""
	}
	// A new default that waits for the agent to be idle counts already.
	if now := m.settings; now != nil && now.Provider == m.live.Provider {
		if c.Model == "" && now.Model != m.live.Model {
			c.Provider, c.Model = now.Provider, now.Model
		}
		if c.Effort == "" && now.Effort != m.live.Effort {
			c.Effort = cmp.Or(now.Effort, "medium")
		}
	}
	return c
}

// apply adds the choice to a Hermes request body.
func (h *hermesBackend) apply(ctx context.Context, body map[string]any) map[string]any {
	c, _ := ctx.Value(turnChoiceKey{}).(turnChoice)
	body["model"] = h.model
	if c.Model != "" {
		body["model"] = c.Model
	}
	options := map[string]string{}
	if c.Effort != "" {
		options["reasoning_effort"] = c.Effort
	}
	if access := turnAccess(ctx); access != "" {
		options["azaris_tools"] = tierPrefix + access
	}
	if len(options) > 0 {
		body["model_options"] = options
	}
	return body
}
