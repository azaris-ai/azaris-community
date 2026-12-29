import { describe, expect, it } from "vitest";

import { agentEffort, offeredEfforts, persistentCost, persistentHours, sentChatEffort } from "@/lib/chat-effort";

const levels = (...args: Parameters<typeof offeredEfforts>) => offeredEfforts(...args).map((e) => e.value);

describe("Persistent, for one chat", () => {
  it("is offered last, and only where the chat can run it", () => {
    expect(levels(true, "medium")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(levels(true, "medium", true)).toEqual(["low", "medium", "high", "xhigh", "max", "persistent"]);
    // Chosen before, on a model that has it no longer.
    expect(levels(false, "persistent")).toEqual(["low", "medium", "high", "xhigh"]);
  });

  it("is never an agent's own effort", () => {
    expect(agentEffort("persistent")).toBe("medium");
    expect(agentEffort("max")).toBe("max");
  });

  it("gives way to the agent's effort where it can't run", () => {
    expect(sentChatEffort("persistent", true)).toBe("persistent");
    expect(sentChatEffort("persistent", false)).toBe("");
    expect(sentChatEffort("high", false)).toBe("high");
    expect(sentChatEffort("", true)).toBe("");
  });

  it("says what a message can take from the server's limits", () => {
    expect(persistentCost({ hours: 8, plan_percent: 25 })).toBe(
      "Works on one request for up to 8 hours. Can use up to 25% of your weekly ChatGPT plan.",
    );
    expect(persistentHours({ hours: 1, plan_percent: 25 })).toBe("Up to 1 hour");
  });

  it("says the worst when a limit is off or unknown", () => {
    const worst = "Works on one request for up to 24 hours. Can use all of your weekly ChatGPT plan.";
    expect(persistentCost({ hours: 0, plan_percent: 0 })).toBe(worst);
    expect(persistentCost(undefined)).toBe(worst);
  });
});
