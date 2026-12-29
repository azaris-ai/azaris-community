// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReviewItemPane } from "@/app/app/review/review-item";
import { isAgentHandoffTool, sendTarget, type ReviewItem } from "@/lib/review";

// An item handed to another of the owner's agents names that agent, both
// next to Send and in the Send toast, not its raw id and not whoever wrote.

const ATLAS = "6f4c28e0-0000-4000-8000-000000000001";
const names: Record<string, string> = { [ATLAS]: "Atlas" };
const agentName = (id: string) => names[id];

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

const HANDOFF: ReviewItem = {
  id: "item-1",
  workflow_id: "wf-1",
  workflow_name: "Email task approvals",
  agent_id: "agent-1",
  external_key: "claim-1",
  title: "insurance claim",
  sender_name: "Acme Insurance",
  sender_ref: "claims@acme.example",
  original_text: "Your claim needs a signature.",
  original_hash: "h",
  context: [],
  summary: "",
  draft: "Atlas, please sign and return the insurance claim form.",
  draft_version: 1,
  action: { kind: "agent_send", tool: "mcp__azaris_agents__MESSAGE_AGENT", to: ATLAS },
  status: "pending",
  created_at: "2026-11-06T16:50:00Z",
  updated_at: "2026-11-06T16:50:00Z",
};

it("recognises MESSAGE_AGENT under any prefix, and nothing else", () => {
  expect(isAgentHandoffTool("mcp__azaris_agents__MESSAGE_AGENT")).toBe(true);
  expect(isAgentHandoffTool("MESSAGE_AGENT")).toBe(true);
  expect(isAgentHandoffTool("PHONE_SEND_MESSAGE")).toBe(false);
  expect(isAgentHandoffTool("SLACKMESSAGE_AGENT")).toBe(false);
});

it("Send's target is the action's, not the email's sender", () => {
  expect(sendTarget(HANDOFF, agentName)).toEqual({ label: "Atlas", handoff: true });
  // Not one of the owner's agents (or the list hasn't loaded): the id, never the sender.
  expect(sendTarget(HANDOFF, () => undefined)).toEqual({ label: ATLAS, handoff: true });
  const text: ReviewItem = { ...HANDOFF, action: { kind: "agent_send", tool: "PHONE_SEND_MESSAGE", to: "+15550100" } };
  expect(sendTarget(text, agentName)).toEqual({ label: "+15550100", handoff: false });
  const gmail: ReviewItem = { ...HANDOFF, action: { kind: "gmail_reply", to: "claims@acme.example" } };
  expect(sendTarget(gmail, agentName)).toEqual({ label: "Acme Insurance", handoff: false });
});

it("a hand-off names the agent next to Send", async () => {
  await act(async () =>
    root.render(
      <ReviewItemPane
        item={HANDOFF}
        workflow={null}
        recipients={{ check: null, loading: false, failed: false }}
        busy={false}
        error={null}
        onSend={() => {}}
        onSkip={() => {}}
        onRevise={() => {}}
        onUndo={() => {}}
        onBack={() => {}}
        agentName={agentName}
      />,
    ),
  );
  expect(container.textContent).toContain("Your agent hands this to Atlas as a task.");
  expect(container.textContent).not.toContain(ATLAS);
});
