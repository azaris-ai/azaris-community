import { describe, expect, it } from "vitest";
import { approveUrlFor, PairingError, pollExchange, startPairing, type FetchLike } from "../src/access/pairing";

function fakeFetch(responses: Array<[number, unknown]>) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next[0] === -1) throw new Error("network");
    return { status: next[0], text: async () => JSON.stringify(next[1]) };
  };
  return { fn, calls };
}

const noSleep = async () => undefined;
const gatewayAllowed = () => true;

describe("pairing", () => {
  it("start posts the body and parses the response", async () => {
    const f = fakeFetch([[200, { pairing_id: "p1", user_code: "ABCD-EFGH", approve_url: "https://beta.azaris.ai/app/devices/pair?p=p1", expires_at: "2026-09-30T12:10:00Z" }]]);
    const req = { public_key: "pk", code_challenge: "cc", name: "Mac", model: "Mac14,2", os: "macOS 26.0", app_version: "0.1.0" };
    const res = await startPairing(f.fn, "https://api.example", req);
    expect(f.calls[0]).toEqual({ url: "https://api.example/api/devices/pair/start", body: req });
    expect(res.user_code).toBe("ABCD-EFGH");
  });

  it("start surfaces rate limiting and bad responses", async () => {
    await expect(startPairing(fakeFetch([[429, {}]]).fn, "https://a", {} as never)).rejects.toBeInstanceOf(PairingError);
    await expect(startPairing(fakeFetch([[200, { pairing_id: 1 }]]).fn, "https://a", {} as never)).rejects.toBeInstanceOf(PairingError);
  });

  it("polls through 202 / 5xx / network errors to 200", async () => {
    const f = fakeFetch([[202, { status: "pending" }], [503, {}], [-1, null], [200, { device_id: "d1", devgw_url: "https://devices.beta.azaris.ai", account_email: "t@x.ai" }]]);
    const out = await pollExchange(f.fn, "https://a", "p1", "ver", { gatewayAllowed, deadline: Date.now() + 60_000, sleep: noSleep });
    expect(out).toEqual({ kind: "paired", device: { device_id: "d1", devgw_url: "https://devices.beta.azaris.ai", account_email: "t@x.ai" } });
    expect(f.calls[0]).toEqual({ url: "https://a/api/devices/pair/exchange", body: { pairing_id: "p1", code_verifier: "ver" } });
    expect(f.calls).toHaveLength(4);
  });

  it.each([
    [403, "denied"],
    [410, "expired"],
    [400, "bad_verifier"],
  ])("HTTP %i → %s", async (status, kind) => {
    const out = await pollExchange(fakeFetch([[status, {}]]).fn, "https://a", "p", "v", { gatewayAllowed, deadline: Date.now() + 1000, sleep: noSleep });
    expect(out.kind).toBe(kind);
  });

  it("gives up at the deadline", async () => {
    let t = 0;
    const f = fakeFetch(Array.from({ length: 10 }, () => [202, {}] as [number, unknown]));
    const out = await pollExchange(f.fn, "https://a", "p", "v", { gatewayAllowed, deadline: 5, now: () => t, sleep: async (ms) => void (t += ms), intervalMs: 2 });
    expect(out.kind).toBe("timeout");
    expect(f.calls.length).toBeLessThanOrEqual(3);
  });

  it("stops when cancelled", async () => {
    const ac = new AbortController();
    ac.abort();
    const out = await pollExchange(fakeFetch([]).fn, "https://a", "p", "v", { gatewayAllowed, deadline: Date.now() + 1000, signal: ac.signal });
    expect(out.kind).toBe("cancelled");
  });

  it("won't pair with an address that isn't Azaris's", async () => {
    const asked: string[] = [];
    const f = fakeFetch([[200, { device_id: "d1", devgw_url: "wss://evil.example", account_email: "t@x.ai" }]]);
    const poll = pollExchange(f.fn, "https://a", "p1", "ver", { gatewayAllowed: (u) => (asked.push(u), false), deadline: Date.now() + 1000, sleep: noSleep });
    await expect(poll).rejects.toBeInstanceOf(PairingError);
    await expect(poll).rejects.toThrow(/an address this app doesn't connect to/);
    expect(asked).toEqual(["wss://evil.example"]);
  });

  it("approve_url is only trusted on the configured web origin", () => {
    expect(approveUrlFor({ pairing_id: "p1", approve_url: "https://beta.azaris.ai/app/devices/pair?p=p1" }, "https://beta.azaris.ai")).toBe(
      "https://beta.azaris.ai/app/devices/pair?p=p1",
    );
    expect(approveUrlFor({ pairing_id: "p 1", approve_url: "https://evil.example/app/devices/pair?p=p1" }, "https://beta.azaris.ai")).toBe(
      "https://beta.azaris.ai/app/devices/pair?p=p%201",
    );
    expect(approveUrlFor({ pairing_id: "p1", approve_url: "not a url" }, "http://localhost:3100")).toBe("http://localhost:3100/app/devices/pair?p=p1");
  });
});
