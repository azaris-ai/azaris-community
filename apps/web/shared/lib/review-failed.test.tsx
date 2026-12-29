// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReviewItemPane } from "@/app/app/review/review-item";
import { isOpenItem, type ReviewItem } from "@/lib/review";

// A failed send waits under Needs you, not Done: it isn't. The pane says why
// it failed, the banner and the bar both say Resend, and either sends the box
// again.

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

const FAILED: ReviewItem = {
  id: "item-1",
  workflow_id: "wf-1",
  agent_id: "agent-1",
  external_key: "dm-1",
  title: "Sam Rivera",
  sender_name: "Sam Rivera",
  sender_ref: "@sam",
  original_text: "Which app do you use for calls?",
  original_hash: "h",
  context: [],
  summary: "",
  draft: "Our phone number takes calls and texts.",
  draft_version: 1,
  action: { kind: "skool_dm" },
  status: "failed",
  result: { error: "Registered DM URL redirected to the community feed" },
  created_at: "2026-10-06T20:00:00Z",
  updated_at: "2026-10-06T21:58:00Z",
};

it("a failed send stays open, says why, and Resend sends it again", async () => {
  expect(isOpenItem(FAILED)).toBe(true);
  const onSend = vi.fn();
  await act(async () =>
    root.render(
      <ReviewItemPane
        item={FAILED}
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
  expect(container.textContent).toContain("Sending failed: Registered DM URL redirected to the community feed.");
  const resends = [...container.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Resend");
  expect(resends).toHaveLength(2);
  for (const b of resends) {
    expect(b.disabled).toBe(false);
    await act(async () => b.click());
  }
  expect(onSend).toHaveBeenCalledTimes(2);
  expect(onSend).toHaveBeenCalledWith(FAILED.draft);
});
