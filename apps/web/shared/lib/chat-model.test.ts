import { afterEach, describe, expect, it, vi } from "vitest";

import {
  chatModelPill,
  chatModelRows,
  chatModelRunField,
  effectiveChatModel,
  isChatModelRefusal,
  pendingChatModel,
  runningModelRow,
  setPendingChatModel,
  subscribePendingChatModel,
} from "@/lib/chat-model";
import type { PickerModels } from "@/lib/model-picker";

const codex: PickerModels = {
  provider: "openai-codex",
  model: "gpt-6.1-sol",
  fast_mode: false,
  configured: true,
  inherited: false,
  account_filtered: true,
  models: [
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", vendor: "openai", vision: true, reasoning: true, provider: "openai-codex" },
    { id: "gpt-6-astra", name: "GPT-6 Astra", vendor: "openai", vision: true, reasoning: true, provider: "openai-codex" },
    { id: "anthropic/claude-opus-5.5", name: "Claude Opus 5.5", vendor: "anthropic", vision: true, reasoning: true, provider: "managed" },
  ],
};

afterEach(() => {
  setPendingChatModel("a1", "s1", undefined);
  setPendingChatModel("a1", "s2", undefined);
});

describe("This chat only", () => {
  it("offers only the agent's current connection", () => {
    expect(chatModelRows(codex).map((m) => m.id)).toEqual(["gpt-6.1-sol", "gpt-6-astra"]);
  });

  it("reads the chat's model: a pick waiting in this tab wins, a stale connection is ignored", () => {
    expect(effectiveChatModel(codex, undefined, undefined)).toBe("");
    expect(effectiveChatModel(codex, { chat_model: "gpt-6-astra", chat_model_provider: "openai-codex" }, undefined)).toBe("gpt-6-astra");
    // Picked on Azaris AI, and the agent is on its ChatGPT plan now.
    expect(effectiveChatModel(codex, { chat_model: "openai/gpt-6-astra", chat_model_provider: "managed" }, undefined)).toBe("");
    expect(effectiveChatModel(codex, { chat_model: "gpt-6-astra", chat_model_provider: "openai-codex" }, "")).toBe("");
    expect(effectiveChatModel(codex, undefined, "gpt-6-astra")).toBe("gpt-6-astra");
  });

  it("finds the row a chat runs on, never the same model on another connection", () => {
    const onKey = { id: "gpt-6-luna", name: "GPT-6 Luna", vendor: "openai", vision: true, reasoning: true, provider: "openai" };
    const data = { ...codex, models: [onKey, ...codex.models] };
    expect(runningModelRow(data, undefined, undefined)?.id).toBe("gpt-6.1-sol");
    expect(runningModelRow(data, { chat_model: "gpt-6-astra", chat_model_provider: "openai-codex" }, undefined)?.id).toBe("gpt-6-astra");
    expect(runningModelRow(data, undefined, "gpt-6-luna")).toBeUndefined();
    // The agent's model, now listed on a connection it prefers: the row it runs is apart.
    const running = { ...onKey, provider: "openai-codex" };
    expect(runningModelRow({ ...data, model: "gpt-6-luna" }, undefined, undefined)).toBeUndefined();
    expect(runningModelRow({ ...data, model: "gpt-6-luna", current: running }, undefined, undefined)).toBe(running);
  });

  it("carries a new chat's pick on its messages, for that chat only", () => {
    const heard = vi.fn();
    const stop = subscribePendingChatModel(heard);
    expect(chatModelRunField("a1", "s1")).toEqual({});
    setPendingChatModel("a1", "s1", "gpt-6-astra");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(pendingChatModel("a1", "s1")).toBe("gpt-6-astra");
    expect(chatModelRunField("a1", "s1")).toEqual({ chat_model: "gpt-6-astra" });
    expect(chatModelRunField("a1", "s2")).toEqual({});
    // Back to the agent's model: nothing rides the message.
    setPendingChatModel("a1", "s1", "");
    expect(chatModelRunField("a1", "s1")).toEqual({});
    setPendingChatModel("a1", "s1", undefined);
    expect(pendingChatModel("a1", "s1")).toBeUndefined();
    stop();
    setPendingChatModel("a1", "s1", "gpt-6-astra");
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("knows the server's refusals", () => {
    expect(isChatModelRefusal(JSON.stringify({ error: "x", code: "chat_model_not_offered" }))).toBe(true);
    expect(isChatModelRefusal(JSON.stringify({ error: "x", code: "chat_model_plan_locked" }))).toBe(true);
    expect(isChatModelRefusal(JSON.stringify({ error: "agent stopped" }))).toBe(false);
    expect(isChatModelRefusal("<html>")).toBe(false);
  });

  it("says the pill is this chat's", () => {
    expect(chatModelPill("GPT-6 Astra")).toBe("GPT-6 Astra · this chat");
  });
});
