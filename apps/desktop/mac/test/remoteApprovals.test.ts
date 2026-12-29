import { describe, expect, it } from "vitest";
import { createApprovals, createRuleStore, createToolApprover, type ApprovalDecision, type ApprovalView, type PresentedApproval } from "../src/access/approvals";
import { createRemoteApprovals, parseApprovalAnswer } from "../src/access/remoteApprovals";

function localPresenter() {
  const shown: { view: ApprovalView; answer(d: ApprovalDecision): void; closed: boolean }[] = [];
  const present = (view: ApprovalView): PresentedApproval => {
    let resolve!: (d: ApprovalDecision | null) => void;
    const answer = new Promise<ApprovalDecision | null>((r) => (resolve = r));
    const entry = { view, answer: (d: ApprovalDecision) => resolve(d), closed: false };
    shown.push(entry);
    return { answer, close: () => void (entry.closed = true) };
  };
  return { present, shown };
}

function setup(enabled = true) {
  const frames: Record<string, unknown>[] = [];
  let on = enabled;
  const remote = createRemoteApprovals({ enabled: () => on, send: (f) => (frames.push(f as Record<string, unknown>), true) });
  const local = localPresenter();
  const ask = createApprovals({ present: remote.wrap(local.present), timeoutMs: 60_000, newId: () => `a${local.shown.length + 1}` });
  return { remote, local, ask, frames, setEnabled: (v: boolean) => (on = v) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("remote approvals", () => {
  it("offers the prompt up the tunnel; a remote answer wins and is reported as remote", async () => {
    const { remote, local, ask, frames } = setup();
    let via = "";
    const p = ask({ agentName: "Azaris", agentId: "ag1", tool: "local_files_write", action: "Save a file", summary: "~/x", allowAlways: true, alwaysLabel: "in ~", onAnswered: (v) => (via = v) });
    await flush();
    expect(frames[0]).toMatchObject({ type: "approval_request", approval: { id: "a1", agent_id: "ag1", action: "Save a file", allow_always: true, always_label: "in ~" } });
    remote.answer({ id: "a1", decision: "allow_always", via: "web" });
    expect(await p).toBe("allow_always");
    expect(via).toBe("web");
    // Settled: the local notification closes and the gateway is told.
    expect(local.shown[0]!.closed).toBe(true);
    expect(frames.at(-1)).toEqual({ type: "approval_settled", id: "a1" });
    // A late answer for it does nothing.
    remote.answer({ id: "a1", decision: "deny", via: "web" });
  });

  it("the Mac's own answer wins too, and the gateway hears it's settled", async () => {
    const { local, ask, frames } = setup();
    let via = "";
    const p = ask({ agentName: "Azaris", agentId: "ag1", tool: "t", summary: "s", allowAlways: false, onAnswered: (v) => (via = v) });
    await flush();
    local.shown[0]!.answer("deny");
    expect(await p).toBe("deny");
    expect(via).toBe("mac");
    expect(frames.map((f) => f.type)).toEqual(["approval_request", "approval_settled"]);
  });

  it("off: nothing goes up, and answers from the gateway are ignored", async () => {
    const { remote, local, ask, frames } = setup(false);
    const p = ask({ agentName: "Azaris", tool: "t", summary: "s", allowAlways: false });
    await flush();
    expect(frames).toEqual([]);
    remote.answer({ id: "a1", decision: "allow", via: "web" });
    await flush();
    local.shown[0]!.answer("deny");
    expect(await p).toBe("deny");
  });

  it("keeps a request the chat's card would cut on the Mac, and takes no answer for it from anywhere else", async () => {
    for (const over of [{ detail: "a".repeat(20_001) }, { detail: "é".repeat(10_001) }, { summary: "s".repeat(1_201) }, { action: "a".repeat(301) }]) {
      const { remote, local, ask, frames } = setup();
      const p = ask({ agentName: "Azaris", agentId: "ag1", tool: "t", summary: "s", allowAlways: false, ...over });
      await flush();
      remote.answer({ id: "a1", decision: "allow", via: "web" });
      remote.reoffer();
      await flush();
      expect(local.shown[0]!.closed).toBe(false);
      local.shown[0]!.answer("deny");
      expect(await p).toBe("deny");
      expect(frames).toEqual([]);
    }
    const { ask, frames } = setup();
    void ask({ agentName: "Azaris", agentId: "ag1", tool: "t", summary: "s", allowAlways: false, detail: "a".repeat(20_000) });
    await flush();
    expect(frames).toHaveLength(1);
  });

  it("re-offers what's still waiting after a reconnect", async () => {
    const { remote, ask, frames } = setup();
    void ask({ agentName: "Azaris", tool: "t", summary: "s", allowAlways: false });
    await flush();
    remote.reoffer();
    expect(frames.filter((f) => f.type === "approval_request")).toHaveLength(2);
  });

  it("the tool approver logs a remote answer as remote, and an always from the web stores the rule", async () => {
    const { remote, ask } = setup();
    const rules = createRuleStore([], () => undefined);
    const approve = createToolApprover({ ask, rules, caseInsensitive: true });
    const p = approve({ agentId: "ag1", agentName: "Azaris", tool: "local_screen_click" }, { action: "Click", summary: "In Notes", always: { class: "screen", scope: "com.apple.Notes", label: "to control Notes" } });
    await flush();
    remote.answer({ id: "a1", decision: "allow_always", via: "web" });
    expect(await p).toEqual({ outcome: "allow", decision: "allowed-remotely" });
    expect(rules.list()).toHaveLength(1);
  });
});

describe("parseApprovalAnswer", () => {
  it("takes only well-formed answers", () => {
    expect(parseApprovalAnswer('{"type":"approval_answer","id":"a1","decision":"deny","via":"web"}')).toEqual({ id: "a1", decision: "deny", via: "web" });
    for (const bad of ['{"type":"approval_answer","id":"a1","decision":"maybe"}', '{"type":"call","id":"x"}', "nope", '{"type":"approval_answer","decision":"allow"}']) {
      expect(parseApprovalAnswer(bad), bad).toBeNull();
    }
  });
});
