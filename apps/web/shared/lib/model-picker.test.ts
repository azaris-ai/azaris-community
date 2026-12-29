import { describe, expect, it } from "vitest";

import { accountNote, billingNote, applyingNote, mergeFavorites, mixesRecommended, modelDetail, railVendors, rowKey, rowProvider, spansProviders, toggleFavorite, visibleModels, type PickerModel, type PickerModels } from "./model-picker";

const m = (id: string, vendor: string, extra: Partial<PickerModel> = {}): PickerModel => ({
  id,
  name: id,
  vendor,
  vision: false,
  reasoning: false,
  ...extra,
});

const models = [
  m("managed-std", "azaris", { tier: "Standard", name: "Standard" }),
  m("openai/gpt-6-sol", "openai", { name: "GPT-6 Sol", vision: true, reasoning: true }),
  m("anthropic/claude-opus-5.5", "anthropic", { name: "Claude Opus 5.5", reasoning: true }),
  m("moonshotai/kimi-k3", "moonshot", { name: "Kimi K3" }),
];
const none = { query: "", vision: false, reasoning: false };

describe("visibleModels", () => {
  it("shows a vendor, all, or favorites", () => {
    expect(visibleModels(models, "anthropic", [], none).map((x) => x.id)).toEqual(["anthropic/claude-opus-5.5"]);
    expect(visibleModels(models, "all", [], none)).toHaveLength(4);
    expect(visibleModels(models, "favorites", ["moonshotai/kimi-k3"], none).map((x) => x.id)).toEqual(["moonshotai/kimi-k3"]);
  });

  it("searches every vendor by name, id or vendor name", () => {
    expect(visibleModels(models, "anthropic", [], { ...none, query: "kimi" }).map((x) => x.id)).toEqual(["moonshotai/kimi-k3"]);
    expect(visibleModels(models, "all", [], { ...none, query: "anthropic" }).map((x) => x.id)).toEqual(["anthropic/claude-opus-5.5"]);
  });

  it("filters by capability but keeps tiers", () => {
    expect(visibleModels(models, "all", [], { ...none, vision: true }).map((x) => x.id)).toEqual(["managed-std", "openai/gpt-6-sol"]);
  });
});

describe("recommended", () => {
  const list = [
    m("t", "azaris", { tier: "Standard" }),
    m("a", "openai", { recommended: true }),
    m("b", "openai"),
  ];
  it("filters to recommended, keeping tiers", () => {
    expect(visibleModels(list, "all", [], { ...none, recommended: true }).map((x) => x.id)).toEqual(["t", "a"]);
  });
  it("only badges a mixed list", () => {
    expect(mixesRecommended(list)).toBe(true);
    expect(mixesRecommended(list.slice(0, 2))).toBe(false);
  });
});

describe("railVendors", () => {
  it("lists only vendors on the list, in rail order", () => {
    expect(railVendors(models).map((v) => v.id)).toEqual(["azaris", "openai", "anthropic", "moonshot"]);
  });
});

describe("modelDetail", () => {
  it("prices bring-your-own rows and never Azaris AI ones", () => {
    const row = m("x", "openai", { input_per_m: 2, output_per_m: 10, context_k: 1050 });
    expect(modelDetail(row, "openrouter")).toBe("$2 in · $10 out per 1M tokens · 1.1M context");
    expect(modelDetail(row, "managed")).toBe("1.1M context");
    // The plan line is the server's per-row source, never guessed from the
    // agent's connection.
    expect(modelDetail(m("y", "openai", { context_k: 400 }), "openai-codex")).toBe("400K context");
    expect(
      modelDetail(m("y", "openai", { context_k: 400, provider: "openai-codex", source: "Included with your ChatGPT plan" }), "openai-codex"),
    ).toBe("Included with your ChatGPT plan · 400K context");
  });
});

describe("toggleFavorite", () => {
  it("adds and removes", () => {
    expect(toggleFavorite(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleFavorite(["a", "b"], "a")).toEqual(["b"]);
  });
});

describe("connections", () => {
  const data: PickerModels = {
    provider: "openai-codex", model: "gpt-6-sol", fast_mode: false, configured: true, inherited: false, account_filtered: true,
    models: [
      m("gpt-6-sol", "openai", { provider: "openai-codex", source: "Included with your ChatGPT plan" }),
      m("openai/gpt-6-sol", "openai", { provider: "managed", source: "Uses AI credits" }),
    ],
  };
  it("keys and saves each row on its own connection", () => {
    expect(rowProvider(data.models[1], data)).toBe("managed");
    expect(rowKey(data.models[0], data)).not.toBe(rowKey(data.models[1], data));
    expect(spansProviders(data.models)).toBe(true);
    expect(spansProviders(data.models.slice(0, 1))).toBe(false);
  });
  it("labels a Claude row on a ChatGPT agent as AI credits, never the plan", () => {
    const claude = m("anthropic/claude-opus-5.5", "anthropic", { context_k: 200, provider: "managed", source: "Uses AI credits" });
    const codexAgent = { ...data, models: [claude] };
    expect(modelDetail(claude, rowProvider(claude, codexAgent))).toBe("Uses AI credits · 200K context");
    expect(modelDetail(claude, rowProvider(claude, codexAgent))).not.toContain("ChatGPT");
  });
  it("drops the plan line when the row carries the tag", () => {
    const codex = m("gpt-6-sol", "openai", { context_k: 400 });
    expect(modelDetail(codex, "openai-codex", true)).toBe("400K context");
  });
});

describe("accountNote", () => {
  const plan = m("gpt-6-sol", "openai", { provider: "openai-codex", source: "Included with your ChatGPT plan" });
  const claude = m("anthropic/claude-opus-5.5", "anthropic", { provider: "managed", source: "Uses AI credits" });
  const data: PickerModels = {
    provider: "openai-codex", model: "gpt-6-sol", fast_mode: false, configured: true, inherited: false, account_filtered: true,
    models: [plan, claude],
  };
  it("speaks only for the plan's rows", () => {
    expect(accountNote([plan], data)).toBe("Showing the models your ChatGPT plan can run.");
    expect(accountNote([claude], data)).toBeNull();
    expect(accountNote([plan, claude], data)).toBe("The models on your ChatGPT plan are the ones it can run.");
    expect(accountNote([plan], { ...data, account_filtered: false })).toBeNull();
  });
  it("names a SuperGrok plan as a plan, an xAI key as a key", () => {
    const grok = m("grok-4.7", "xai", { provider: "xai-oauth", source: "Included with your SuperGrok plan" });
    const onPlan: PickerModels = { ...data, provider: "xai-oauth", model: "grok-4.7", models: [grok] };
    expect(accountNote([grok], onPlan)).toBe("Showing the models your SuperGrok plan can run.");
    const keyed = { ...grok, provider: "xai", source: "Your xAI key" };
    expect(accountNote([keyed], { ...onPlan, provider: "xai", models: [keyed] })).toBe("Showing the models your key can run.");
  });
});

describe("mergeFavorites", () => {
  it("keeps the account's order and adds the browser's new ones once", () => {
    expect(mergeFavorites(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"]);
    expect(mergeFavorites([], [])).toEqual([]);
  });
});

describe("applyingNote", () => {
  it("is empty while the agent runs its pick", () => {
    expect(applyingNote(undefined, "Claude Opus 5.5")).toBe("");
    expect(applyingNote({}, "Claude Opus 5.5")).toBe("");
  });

  it("names what the agent runs until its restart", () => {
    expect(applyingNote({ applying: { since: "2026-12-08T18:50:40Z", running: "GPT-6.2 Sol" } }, "Claude Opus 5.5")).toBe(
      "Switching to Claude Opus 5.5. Your agent restarts to use it and runs GPT-6.2 Sol until then.",
    );
  });

  it("leaves the old pick out when the server can't tell it", () => {
    for (const running of [undefined, "", "Claude Opus 5.5"]) {
      expect(applyingNote({ applying: { since: "2026-12-08T18:50:40Z", running } }, "Claude Opus 5.5")).toBe(
        "Switching to Claude Opus 5.5. Your agent restarts to use it.",
      );
    }
  });
});

describe("billingNote", () => {
  const data: PickerModels = {
    provider: "managed", model: "standard", fast_mode: false, configured: true,
    inherited: false, account_filtered: false,
    models: [m("standard", "azaris"), m("opus", "anthropic", { provider: "anthropic" })],
  };
  it("explains keys before credits without promising a subscription", () => {
    expect(billingNote(data)).toBe("Models use your API key before AI credits.");
  });
  it("respects the owner's limit preference", () => {
    const models = [...data.models, m("gpt", "openai", { provider: "openai-codex" })];
    expect(billingNote({ ...data, models, limit_mode: "credits" })).toContain("uses available AI credits");
    expect(billingNote({ ...data, models, limit_mode: "wait" })).toContain("waits for a reset");
    expect(billingNote({ ...data, models })).toBe("If your plan doesn’t cover a model, your API key takes priority over credits.");
  });
});
