// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReviewItemPane } from "@/app/app/review/review-item";
import { agentPosts, mayHaveRecipients, reviewStatusLabel, type ReviewItem } from "@/lib/review";

// A workflow whose action is none sends nothing, so its items never say
// Send or Sent. An agent_send item says who it
// goes to and with what, and the agent posts it.

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const ITEM: ReviewItem = {
  id: "item-1",
  workflow_id: "wf-1",
  workflow_name: "Customer messages",
  agent_id: "agent-1",
  external_key: "cn-sam",
  title: "Paid in full",
  sender_name: "Sam",
  sender_ref: "+15550100",
  original_text: "Just sent the last payment!",
  original_hash: "h",
  context: [],
  summary: "",
  draft: "Thank you, Sam! You're paid in full.",
  draft_version: 1,
  action: { kind: "none" },
  status: "pending",
  created_at: "2026-10-29T13:20:00Z",
  updated_at: "2026-10-29T13:20:00Z",
};

async function render(item: ReviewItem, onSend = vi.fn()) {
  await act(async () =>
    root.render(
      <ReviewItemPane
        item={item}
        workflow={null}
        recipients={{ check: null, loading: false, failed: false }}
        busy={false}
        error={null}
        onSend={onSend}
        onSkip={() => {}}
        onRevise={() => {}}
        onUndo={() => {}}
        onBack={() => {}}
      />,
    ),
  );
  return onSend;
}

function button(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
}

it("a none item's button says Mark done and that nothing is sent", async () => {
  const onSend = await render(ITEM);
  expect(button("Send")).toBeUndefined();
  expect(container.textContent).toContain("Nothing is sent: this workflow has no send action.");
  await act(async () => button("Mark done")!.click());
  expect(onSend).toHaveBeenCalledWith(ITEM.draft);
});

it("a none item that was marked done never reads Sent", async () => {
  const done: ReviewItem = {
    ...ITEM,
    status: "sent",
    result: { kind: "none" },
    decision: { action: "send", by: "u", at: "2026-10-29T13:25:00Z", version: 1, via: "azaris" },
    decided_at: "2026-10-29T13:25:00Z",
    sent_at: "2026-10-29T13:25:00Z",
  };
  expect(reviewStatusLabel(done)).toBe("Done");
  await render(done);
  expect(container.textContent).toContain("Marked done");
  expect(container.textContent).toContain("Nothing was sent");
  expect(container.textContent).not.toMatch(/\bSent\b/);
});

it("a none item the agent claimed and reported posted reads Sent", async () => {
  // Approved in Slack, posted there by the agent.
  const mirrored: ReviewItem = {
    ...ITEM,
    status: "sent",
    result: { kind: "none", url: "https://x.slack.com/archives/C1/p2", provider_ref: "1730.2", reported_by: "agent" },
    decision: { action: "send", by: "u", at: "2026-10-28T15:03:00Z", version: 1, via: "slack" },
    decided_at: "2026-10-28T15:03:00Z",
    sent_at: "2026-10-28T15:03:20Z",
  };
  expect(reviewStatusLabel(mirrored)).toBe("Sent");
  await render(mirrored);
  expect(container.textContent).toContain("Sent");
  expect(container.textContent).not.toContain("Marked done");
  expect(container.textContent).not.toContain("Nothing was sent");
});

it("an agent_send item names its recipient and tool, and the agent posts it", async () => {
  const text: ReviewItem = { ...ITEM, action: { kind: "agent_send", tool: "PHONE_SEND_MESSAGE", to: "+15550100" } };
  expect(agentPosts(text)).toBe(true);
  expect(mayHaveRecipients(text)).toBe(false);
  expect(mayHaveRecipients(ITEM)).toBe(false);
  await render(text);
  expect(container.textContent).toContain("Your agent sends this to +15550100 with PHONE_SEND_MESSAGE.");
  expect(button("Send")).toBeDefined();
  expect(button("Mark done")).toBeUndefined();

  await render({ ...text, status: "sending" });
  expect(container.textContent).toContain("Your agent is posting it");

  const sent: ReviewItem = {
    ...text,
    status: "sent",
    result: { kind: "agent_send", provider_ref: "AC123", reported_by: "agent" },
    sent_at: "2026-10-29T13:25:00Z",
  };
  expect(reviewStatusLabel(sent)).toBe("Sent");
  await render(sent);
  expect(container.textContent).toContain("Message id AC123.");
});
