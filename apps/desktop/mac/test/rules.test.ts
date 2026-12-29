import { describe, expect, it, vi } from "vitest";
import {
  createRuleStore,
  createToolApprover,
  isCovered,
  ruleCovers,
  type AlwaysRule,
  type ApprovalRequest,
  type ApprovalResult,
} from "../src/access/approvals";
import type { ToolApprovalRequest } from "../src/access/toolContext";

function rule(over: Partial<AlwaysRule> = {}): AlwaysRule {
  return {
    id: "r1",
    agent_id: "a1",
    agent_name: "Azaris",
    class: "write",
    scope: "/Users/me/Documents",
    label: "in ~/Documents",
    created_at: "2026-09-30T00:00:00.000Z",
    ...over,
  };
}

const who = { agentId: "a1", agentName: "Azaris", tool: "local_files_write" };

function setup(answer: ApprovalResult, initial: AlwaysRule[] = []) {
  const saved: AlwaysRule[][] = [];
  const rules = createRuleStore(initial, (r) => saved.push(r), () => 1_000);
  const ask = vi.fn(async (_r: ApprovalRequest) => answer);
  const approve = createToolApprover({ ask, rules, caseInsensitive: true, labelFor: (_c, s) => `in ${s}` });
  return { rules, ask, approve, saved };
}

const writeReq = (scope: string, extra: Partial<NonNullable<ToolApprovalRequest["always"]>> = {}): ToolApprovalRequest => ({
  action: "Save a file",
  summary: `${scope}/a.txt`,
  always: { class: "write", scope, label: `in ${scope}`, ...extra },
});

describe("ruleCovers", () => {
  it("write: a folder rule covers the folder and its subfolders only", () => {
    const r = rule();
    expect(ruleCovers(r, "a1", "write", "/Users/me/Documents", false)).toBe(true);
    expect(ruleCovers(r, "a1", "write", "/Users/me/Documents/Reports/2026", false)).toBe(true);
    expect(ruleCovers(r, "a1", "write", "/Users/me/Documents2", false)).toBe(false);
    expect(ruleCovers(r, "a1", "write", "/Users/me", false)).toBe(false);
    expect(ruleCovers(r, "a1", "write", "/Users/me/documents/x", false)).toBe(false);
    expect(ruleCovers(r, "a1", "write", "/Users/me/documents/x", true)).toBe(true);
  });

  it("is per agent and per class", () => {
    expect(ruleCovers(rule(), "a2", "write", "/Users/me/Documents", false)).toBe(false);
    expect(ruleCovers(rule(), "a1", "browser", "/Users/me/Documents", false)).toBe(false);
  });

  it("browser: origin must match exactly", () => {
    const r = rule({ class: "browser", scope: "https://admin.shopify.com", label: "on admin.shopify.com" });
    expect(ruleCovers(r, "a1", "browser", "https://admin.shopify.com", true)).toBe(true);
    expect(ruleCovers(r, "a1", "browser", "https://shopify.com", true)).toBe(false);
    expect(ruleCovers(r, "a1", "browser", "https://evil.admin.shopify.com", true)).toBe(false);
    expect(ruleCovers(r, "a1", "browser", "http://admin.shopify.com", true)).toBe(false);
    expect(ruleCovers(r, "a1", "browser", "https://admin.shopify.com:8443", true)).toBe(false);
  });
});

describe("asking turned off", () => {
  it("allows everything without a prompt, whatever the request, and says so in the log", async () => {
    let askFirst = false;
    const ask = vi.fn(async (_r: ApprovalRequest): Promise<ApprovalResult> => "deny");
    const approve = createToolApprover({ ask, rules: createRuleStore([], () => {}), askFirst: () => askFirst });
    for (const req of [writeReq("/x"), { action: "Send an email", summary: "to a@example.com" }]) {
      expect(await approve(who, req)).toEqual({ outcome: "allow", decision: "not-asked" });
    }
    expect(ask).not.toHaveBeenCalled();
    askFirst = true;
    expect((await approve(who, writeReq("/x"))).decision).toBe("declined");
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe("rule store", () => {
  it("adds, lists, revokes and persists", () => {
    const { rules, saved } = setup("allow");
    const r = rules.add({ agent_id: "a1", agent_name: "Azaris", class: "write", scope: "/x", label: "in /x" });
    expect(rules.list()).toEqual([r]);
    expect(r.created_at).toBe(new Date(1000).toISOString());
    expect(isCovered(rules.list(), "a1", "write", "/x/y", false)).toBe(true);
    expect(rules.revoke(r.id)).toBe(true);
    expect(rules.revoke(r.id)).toBe(false);
    expect(rules.list()).toEqual([]);
    expect(isCovered(rules.list(), "a1", "write", "/x/y", false)).toBe(false);
    expect(saved).toHaveLength(2);
  });
});

describe("createToolApprover", () => {
  it("a matching rule allows without asking", async () => {
    const { approve, ask } = setup("deny", [rule()]);
    await expect(approve(who, writeReq("/Users/me/Documents/sub"))).resolves.toEqual({ outcome: "allow", decision: "allowed-by-rule" });
    expect(ask).not.toHaveBeenCalled();
  });

  it("no rule → asks; allow → asked", async () => {
    const { approve, ask } = setup("allow");
    await expect(approve(who, writeReq("/Users/me/Desktop"))).resolves.toEqual({ outcome: "allow", decision: "asked" });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ agentName: "Azaris", action: "Save a file", allowAlways: true, alwaysLabel: "in /Users/me/Desktop" }));
  });

  it("deny → declined, timeout → timeout", async () => {
    await expect(setup("deny").approve(who, writeReq("/d"))).resolves.toEqual({ outcome: "deny", decision: "declined" });
    await expect(setup("timeout").approve(who, writeReq("/d"))).resolves.toEqual({ outcome: "timeout", decision: "timeout" });
  });

  it("allow_always stores a rule that covers the next call (and subfolders)", async () => {
    const { approve, ask, rules } = setup("allow_always");
    await approve(who, writeReq("/Users/me/Desktop"));
    expect(rules.list()).toMatchObject([{ agent_id: "a1", class: "write", scope: "/Users/me/Desktop" }]);
    ask.mockClear();
    await expect(approve(who, writeReq("/Users/me/Desktop/deeper"))).resolves.toMatchObject({ decision: "allowed-by-rule" });
    expect(ask).not.toHaveBeenCalled();
    // …but not another agent
    await approve({ ...who, agentId: "a2" }, writeReq("/Users/me/Desktop"));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("a revoked rule asks again", async () => {
    const { approve, ask, rules } = setup("allow", [rule()]);
    rules.revoke("r1");
    await approve(who, writeReq("/Users/me/Documents"));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("move: both ends must be covered; always stores both", async () => {
    const { approve, ask, rules } = setup("allow_always", [rule({ scope: "/Users/me/Desktop", label: "in ~/Desktop" })]);
    const req = writeReq("/Users/me/Desktop", { alsoScope: "/Users/me/Documents", label: "in ~/Desktop and ~/Documents" });
    await expect(approve(who, req)).resolves.toMatchObject({ decision: "asked" });
    expect(ask).toHaveBeenCalledTimes(1);
    // Desktop was already covered; only Documents is added, with its own label.
    expect(rules.list().map((r) => [r.scope, r.label])).toEqual([
      ["/Users/me/Desktop", "in ~/Desktop"],
      ["/Users/me/Documents", "in /Users/me/Documents"],
    ]);
    ask.mockClear();
    await expect(approve(who, req)).resolves.toMatchObject({ decision: "allowed-by-rule" });
    expect(ask).not.toHaveBeenCalled();
  });

  it("no `always` (trash, sends): never matched by a rule, never offered, allow_always downgraded", async () => {
    const { approve, ask, rules } = setup("allow_always", [rule({ scope: "/" }), rule({ id: "r2", scope: "/Users/me/Desktop" })]);
    const trash: ToolApprovalRequest = { action: "Move to Trash", summary: "~/Desktop/a.txt" };
    await expect(approve({ ...who, tool: "local_files_trash" }, trash)).resolves.toEqual({ outcome: "allow", decision: "asked" });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ allowAlways: false }));
    expect(ask.mock.calls[0]![0].alwaysLabel).toBeUndefined();
    expect(rules.list()).toHaveLength(2); // nothing stored
  });

  it("offer:false (texts): a stored rule still answers, but the ask never offers always and allow_always stores nothing", async () => {
    const msgReq: ToolApprovalRequest = { action: "Send a text message as you", summary: "To Ann", always: { class: "messages", scope: "*", label: "can send texts without asking", offer: false } };
    const asked = setup("allow_always");
    expect(await asked.approve({ ...who, tool: "local_messages_send" }, msgReq)).toEqual({ outcome: "allow", decision: "asked" });
    expect(asked.ask.mock.calls[0]![0]).toMatchObject({ allowAlways: false });
    expect(asked.ask.mock.calls[0]![0].alwaysLabel).toBeUndefined();
    expect(asked.rules.list()).toHaveLength(0);

    const ruled = setup("deny", [rule({ class: "messages", scope: "*", label: "can send texts without asking" })]);
    expect(await ruled.approve({ ...who, tool: "local_messages_send" }, msgReq)).toEqual({ outcome: "allow", decision: "allowed-by-rule" });
    expect(ruled.ask).not.toHaveBeenCalled();
    // Another agent's switch doesn't cover this one.
    expect(await ruled.approve({ ...who, agentId: "a2", tool: "local_messages_send" }, msgReq)).toEqual({ outcome: "deny", decision: "declined" });
  });

  it("browser class: exact origin", async () => {
    const { approve, ask } = setup("allow", [rule({ class: "browser", scope: "https://shopify.com" })]);
    const req = (origin: string): ToolApprovalRequest => ({ action: "Click a button", summary: origin, always: { class: "browser", scope: origin, label: `on ${origin}` } });
    await expect(approve(who, req("https://shopify.com"))).resolves.toMatchObject({ decision: "allowed-by-rule" });
    await expect(approve(who, req("https://admin.shopify.com"))).resolves.toMatchObject({ decision: "asked" });
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
