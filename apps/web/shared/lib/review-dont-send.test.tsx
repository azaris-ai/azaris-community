// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReviewItemPane } from "@/app/app/review/review-item";
import type { ReviewItem } from "@/lib/review";

// Don't send decides at once, with no reason, as D does; the chevron beside it
// offers the reasons.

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
  agent_id: "agent-1",
  external_key: "t1",
  title: "Sam Rivera",
  sender_name: "Sam Rivera",
  sender_ref: "sam@example.com",
  original_text: "What are the next steps?",
  original_hash: "h",
  context: [],
  summary: "Lead asking about next steps.",
  draft: "Hi Sam, happy to walk you through them.",
  draft_version: 2,
  action: { kind: "gmail_reply" },
  status: "pending",
  created_at: "2026-09-30T20:00:00Z",
  updated_at: "2026-09-30T20:00:00Z",
};

async function renderPane(onSkip: (reason: string) => void, onSend = vi.fn()) {
  await act(async () =>
    root.render(
      <ReviewItemPane
        item={ITEM}
        workflow={null}
        recipients={{ check: null, loading: false, failed: false }}
        busy={false}
        error={null}
        onSend={onSend}
        onSkip={onSkip}
        onRevise={() => {}}
        onUndo={() => {}}
        onBack={() => {}}
      />,
    ),
  );
}

function button(name: RegExp): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) =>
    name.test((b.getAttribute("aria-label") ?? b.textContent ?? "").trim()),
  );
  if (!found) throw new Error(`no button ${name}`);
  return found;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

it("Don't send decides at once, with no reason and no menu to pick from", async () => {
  const onSkip = vi.fn();
  const onSend = vi.fn();
  await renderPane(onSkip, onSend);
  await click(button(/^Don.t send$/));
  expect(onSkip).toHaveBeenCalledTimes(1);
  expect(onSkip).toHaveBeenCalledWith("");
  expect(onSend).not.toHaveBeenCalled();
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("the chevron offers the reasons, and the one picked goes with the decision", async () => {
  const onSkip = vi.fn();
  await renderPane(onSkip);
  const chevron = button(/with a reason/);
  expect(chevron.getAttribute("aria-haspopup")).toBe("menu");
  await click(chevron);
  const menu = document.querySelector('[role="menu"]');
  expect(menu?.textContent).toContain("Not needed");
  expect(menu?.textContent).toContain("No reason");
  expect(onSkip).not.toHaveBeenCalled();
  const spam = [...(menu?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === "Spam");
  await click(spam as HTMLButtonElement);
  expect(onSkip).toHaveBeenCalledWith("Spam");
});

it("the item's entrance animation never holds its transform after it ends", () => {
  // both/forwards keep the transform applied, and a transformed ancestor is
  // where position: fixed menus measure from: they drew off the screen.
  const css = readFileSync(path.join(__dirname, "..", "..", "src", "tailwind.css"), "utf8");
  const rule = css.match(/\.review-item-in\s*\{[^}]*\}/)?.[0] ?? "";
  expect(rule).toContain("animation:");
  expect(rule).not.toMatch(/\b(both|forwards)\b/);
});
