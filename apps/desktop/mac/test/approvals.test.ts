import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVAL_TIMEOUT_MS, createApprovals, type ApprovalDecision, type Presenter } from "../src/access/approvals";

function fakePresenter() {
  let answer: (d: ApprovalDecision | null) => void = () => undefined;
  const close = vi.fn();
  const present: Presenter = vi.fn(() => ({
    answer: new Promise<ApprovalDecision | null>((r) => (answer = r)),
    close,
  }));
  return { present, close, answer: (d: ApprovalDecision | null) => answer(d) };
}

const req = { agentName: "Azaris", tool: "local_files_write", summary: "Write ~/Desktop/a.txt", allowAlways: true };

describe("requestApproval", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("times out after 120 s (→ timeout, a deny) and closes the window", async () => {
    const p = fakePresenter();
    const ask = createApprovals({ present: p.present });
    const result = ask(req);
    await vi.advanceTimersByTimeAsync(APPROVAL_TIMEOUT_MS - 1);
    let settled = false;
    void result.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("timeout");
    expect(p.close).toHaveBeenCalledTimes(1);
    expect(APPROVAL_TIMEOUT_MS).toBe(120_000);
  });

  it("owner's answer wins before the timeout; a late timeout changes nothing", async () => {
    const p = fakePresenter();
    const result = createApprovals({ present: p.present })(req);
    await vi.advanceTimersByTimeAsync(5_000);
    p.answer("allow");
    await expect(result).resolves.toBe("allow");
    await vi.advanceTimersByTimeAsync(APPROVAL_TIMEOUT_MS);
    expect(p.close).toHaveBeenCalledTimes(1);
  });

  it("closing the window denies", async () => {
    const p = fakePresenter();
    const result = createApprovals({ present: p.present })(req);
    p.answer(null);
    await expect(result).resolves.toBe("deny");
  });

  it("allow_always is downgraded to allow when not offered", async () => {
    const p = fakePresenter();
    const result = createApprovals({ present: p.present })({ ...req, allowAlways: false });
    p.answer("allow_always");
    await expect(result).resolves.toBe("allow");
  });

  it("allow_always passes through when offered", async () => {
    const p = fakePresenter();
    const result = createApprovals({ present: p.present })(req);
    p.answer("allow_always");
    await expect(result).resolves.toBe("allow_always");
  });

  it("a presenter that throws denies", async () => {
    const ask = createApprovals({ present: () => { throw new Error("no display"); } });
    await expect(ask(req)).resolves.toBe("deny");
  });

  it("the call's deadline (signal) closes the window as a timeout", async () => {
    const p = fakePresenter();
    const ctl = new AbortController();
    const result = createApprovals({ present: p.present })({ ...req, signal: ctl.signal });
    ctl.abort();
    await expect(result).resolves.toBe("timeout");
    expect(p.close).toHaveBeenCalledTimes(1);
  });

  it("the view carries an expiry 120 s out", () => {
    const p = fakePresenter();
    createApprovals({ present: p.present, now: () => 1000 })(req);
    expect(p.present).toHaveBeenCalledWith(expect.objectContaining({ expiresAt: 1000 + APPROVAL_TIMEOUT_MS, agentName: "Azaris" }));
  });
});
