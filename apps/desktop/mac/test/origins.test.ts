import { describe, expect, it } from "vitest";
import { gatewayAllowed, originsFor } from "../src/access/origins";
import { azarisdSource, hasAzarisd } from "./repo";
import targets from "../../cloud-target.cjs";

describe("the servers this Mac talks to", () => {
  it("are fixed, and open the same Cloud as the app's own window", () => {
    expect(originsFor("production")).toEqual({ api: "https://azaris-prod-api.fly.dev", web: "https://azaris.ai" });
    expect(originsFor("beta")).toEqual({ api: "https://azaris-beta-api.fly.dev", web: "https://beta.azaris.ai" });
    for (const t of ["production", "beta"] as const) expect(originsFor(t).web).toBe(targets.targets[t].origin);
  });
});

describe("the tunnel's address", () => {
  it.each(["wss://devices.azaris.ai", "https://devices.azaris.ai/", "https://azaris-devgw-prod.fly.dev", "wss://devices.beta.azaris.ai", "https://azaris-devgw-beta.fly.dev"])("allows %s", (u) => {
    expect(gatewayAllowed(u, true)).toBe(true);
  });
  it.each([
    "wss://evil.example",
    "ws://devices.azaris.ai",
    "http://devices.azaris.ai",
    "wss://devices.azaris.ai.evil.example",
    "wss://devices.azaris.ai@evil.example",
    "wss://x@devices.azaris.ai",
    "wss://devices.azaris.ai:8443",
    "wss://devices.azaris.ai/elsewhere",
    "wss://devices.azaris.ai/?to=x",
    "ws://localhost:8099",
    "not a url",
    "",
  ])("refuses %s in the packaged app", (u) => {
    expect(gatewayAllowed(u, true)).toBe(false);
  });
  it("allows one on this Mac only from source", () => {
    expect(gatewayAllowed("ws://localhost:8099", false)).toBe(true);
    expect(gatewayAllowed("http://127.0.0.1:8099", false)).toBe(true);
    expect(gatewayAllowed("ws://192.168.1.4:8099", false)).toBe(false);
  });
  it.skipIf(!hasAzarisd)("is on the hosting daemon's list too", () => {
    const urls = [.../releaseTunnelURLs = \[\]string\{([^}]*)\}/.exec(azarisdSource("releaseTunnelURLs = "))![1]!.matchAll(/"([^"]+)"/g)].map((m) => new URL(m[1]!));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(gatewayAllowed(`wss://${u.host}`, true), u.host).toBe(true);
  });
});
