// @vitest-environment jsdom

// The connected Telegram card's live check: an agent that gave up polling the bot says so, while the agent runs, even when
// Telegram itself could not be asked.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { TelegramHealth } from "@/app/app/integrations/telegram-card";

const fixture = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/lib/api", async () => ({ ...(await vi.importActual<object>("@/lib/api")), api: fixture.api }));

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeAll(() => Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }));
beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

// A new agentId per render: the check runs once per agent.
let renders = 0;
async function render(view: Record<string, unknown>, live = true) {
  fixture.api.mockResolvedValue(view);
  const agentId = renders++ === 0 ? "a1" : `a${renders}`;
  await act(async () => root.render(createElement(TelegramHealth, { agentId, name: "Nova", live })));
}

const down = "Nova isn't receiving Telegram messages right now";

describe("TelegramHealth", () => {
  it("warns when the agent stopped receiving, and says to restart", async () => {
    renders = 0;
    await render({ checked: true, bot_username: "NovaBot", receiver_down: true });
    expect(fixture.api).toHaveBeenCalledWith("/api/agents/a1/telegram/health");
    expect(container.textContent).toContain(down);
    expect(container.textContent).toContain("messages to @NovaBot go unanswered");
    expect(container.textContent).toContain("Restart Nova to reconnect.");
  });

  it("still warns when Telegram itself could not be asked", async () => {
    await render({ checked: false, receiver_down: true });
    expect(container.textContent).toContain(down);
    expect(container.textContent).toContain("messages to your bot go unanswered");
  });

  it("says nothing of it for a stopped agent, a revoked token, or a healthy bot", async () => {
    await render({ checked: true, receiver_down: true }, false);
    expect(container.textContent).not.toContain(down);
    await render({ checked: true, token_revoked: true, receiver_down: true });
    expect(container.textContent).not.toContain(down);
    expect(container.textContent).toContain("no longer accepts this bot");
    await render({ checked: true });
    expect(container.textContent).toBe("");
  });

  it("fetches again when the agent comes back from a restart, and while it warns", async () => {
    vi.useFakeTimers();
    try {
      fixture.api.mockResolvedValue({ checked: true, receiver_down: true });
      await act(async () => root.render(createElement(TelegramHealth, { agentId: "r1", name: "Nova", live: true })));
      expect(container.textContent).toContain(down);
      // Restarting: not live, so no warning and no stale view.
      fixture.api.mockResolvedValue({ checked: true });
      await act(async () => root.render(createElement(TelegramHealth, { agentId: "r1", name: "Nova", live: false })));
      expect(container.textContent).not.toContain(down);
      await act(async () => root.render(createElement(TelegramHealth, { agentId: "r1", name: "Nova", live: true })));
      expect(container.textContent).toBe("");
      expect(fixture.api).toHaveBeenCalledTimes(3);
      // Down again: polled every minute until the watch clears it.
      fixture.api.mockResolvedValue({ checked: true, receiver_down: true });
      await act(async () => root.render(createElement(TelegramHealth, { agentId: "r1", name: "Nova", live: false })));
      await act(async () => root.render(createElement(TelegramHealth, { agentId: "r1", name: "Nova", live: true })));
      expect(container.textContent).toContain(down);
      fixture.api.mockResolvedValue({ checked: true });
      await act(async () => vi.advanceTimersByTime(60_000));
      expect(container.textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
