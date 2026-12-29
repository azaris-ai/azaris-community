import { createPublicKey, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { originsFor } from "../src/access/origins";
import type { FetchLike } from "../src/access/pairing";
import { createPairing, type PairingDeps } from "../src/app/pairing";
import type { PairingView } from "../src/shared/ipc";

const origins = originsFor("production");
const start = { pairing_id: "p1", user_code: "ABCD-EFGH", approve_url: `${origins.web}/app/devices/pair?p=p1`, expires_at: "2026-12-01T00:00:00Z" };
const device = { device_id: "d1", devgw_url: "https://devices.azaris.ai", account_email: "owner@example.com" };

function setup(answer: [number, unknown], over: Partial<PairingDeps> = {}) {
  const views: (PairingView | null)[] = [];
  const shown: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const paired = vi.fn(async () => true);
  const declined = vi.fn();
  const fetch: FetchLike = async (url, init) => {
    bodies.push(JSON.parse(init.body) as Record<string, unknown>);
    const [status, body] = url.endsWith("/start") ? [200, start] : answer;
    return { status, text: async () => JSON.stringify(body) };
  };
  const pairing = createPairing({
    origins,
    packaged: true,
    version: "0.6.8",
    device: () => ({ name: "Test Mac", model: "Mac0,0", os: "macOS 26" }),
    show: (url) => shown.push(url),
    paired,
    declined,
    changed: (v) => views.push(v),
    fetch,
    ...over,
  });
  return { pairing, views, shown, bodies, paired, declined };
}
const statuses = (views: (PairingView | null)[]) => views.map((v) => v?.status ?? null);

describe("connecting this Mac", () => {
  it("shows the approval page in Cloud, then hands over the device and its key", async () => {
    const s = setup([200, device]);
    await s.pairing.begin();
    expect(statuses(s.views)).toEqual(["starting", "waiting", "paired", null]);
    expect(s.shown).toEqual([start.approve_url]);
    expect(s.bodies[0]).toMatchObject({ name: "Test Mac", app_version: "0.6.8" });
    expect(s.paired).toHaveBeenCalledWith(device, expect.objectContaining({ privateKey: expect.anything() }));
    expect(s.pairing.active()).toBe(false);
  });

  it("signs the request it is waiting on, and nothing else", async () => {
    let during: (string | null)[] = [];
    const s = setup([200, device], {
      show: () => {
        during = [s.pairing.prove("p1"), s.pairing.prove("p2")];
      },
    });
    expect(s.pairing.prove("p1")).toBeNull();
    await s.pairing.begin();
    const key = createPublicKey({ key: Buffer.from(String(s.bodies[0]!.public_key), "base64"), format: "der", type: "spki" });
    expect(verify("sha256", Buffer.from("azaris-pair-v1\np1"), key, Buffer.from(during[0]!, "base64"))).toBe(true);
    expect(during[1]).toBeNull();
    expect(s.pairing.prove("p1")).toBeNull();
  });

  it("ends without pairing when the owner says no on this Mac or on their account", async () => {
    const here = setup([200, device], { paired: async () => false });
    await here.pairing.begin();
    expect(statuses(here.views)).toEqual(["starting", "waiting", "denied", null]);
    expect(here.declined).not.toHaveBeenCalled();
    const there = setup([403, {}]);
    await there.pairing.begin();
    expect(there.declined).toHaveBeenCalledOnce();
    expect(there.paired).not.toHaveBeenCalled();
  });

  it("never dials a gateway that isn't Azaris's", async () => {
    const s = setup([200, { ...device, devgw_url: "https://devices.azaris.ai.example.org" }]);
    await s.pairing.begin();
    expect(statuses(s.views).at(-2)).toBe("error");
    expect(s.paired).not.toHaveBeenCalled();
  });

  it("returns to the approval page once, after signing in on the way", async () => {
    const waiting = setup([202, {}]);
    const run = waiting.pairing.begin();
    await vi.waitFor(() => expect(waiting.shown).toHaveLength(1));
    for (const url of ["https://example.org/app", `${origins.web}/login`, "not a url"]) waiting.pairing.arrived(url);
    expect(waiting.shown).toHaveLength(1);
    waiting.pairing.arrived(`${origins.web}/app`);
    waiting.pairing.arrived(`${origins.web}/app`);
    expect(waiting.shown).toEqual([start.approve_url, start.approve_url]);
    // Asking again brings the same request forward instead of starting another.
    await waiting.pairing.begin();
    expect(waiting.shown).toHaveLength(3);
    expect(waiting.bodies.filter((b) => "public_key" in b)).toHaveLength(1);
    waiting.pairing.cancel();
    await run;
    expect(waiting.pairing.active()).toBe(false);
  });
});
