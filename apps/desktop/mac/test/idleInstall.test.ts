import { describe, expect, it, vi } from "vitest";
import {
  AGENTS_QUIET_MS,
  HOSTING_AGENTS_GIVE_UP_MS,
  HOSTING_OWNER_IDLE_S,
  HOSTING_SETTLE_MS,
  idleInstallWait,
  OTHER_OWNER_IDLE_S,
  OTHER_SETTLE_MS,
  RETRY_MS,
  relaunchHidden,
  startIdleInstall,
  type IdleInstallInput,
} from "../src/hosting/idleInstall";

const NOW = 1_800_000_000_000;
// A hosting Mac nobody has touched for an hour, update waiting an hour, agents quiet.
const away: IdleInstallInput = {
  now: NOW,
  readySince: NOW - 60 * 60_000,
  hosting: true,
  ownerIdleSeconds: 3600,
  locked: false,
  lastAgentActivity: NOW - 60 * 60_000,
  busy: null,
};

describe("installing an update while the Mac is idle", () => {
  it("installs on a hosting Mac once the owner and the agents are away", () => {
    expect(idleInstallWait(away)).toBeNull();
  });

  it("waits for a download, a settle period, and anything a restart would cut off", () => {
    expect(idleInstallWait({ ...away, readySince: null })).toBe("no update");
    expect(idleInstallWait({ ...away, readySince: NOW - HOSTING_SETTLE_MS + 1 })).toBe("just downloaded");
    expect(idleInstallWait({ ...away, busy: "an approval is waiting" })).toBe("an approval is waiting");
  });

  it("waits while the owner uses the Mac, unless the screen is locked", () => {
    const using = { ...away, ownerIdleSeconds: HOSTING_OWNER_IDLE_S - 1 };
    expect(idleInstallWait(using)).toBe("the owner is using this Mac");
    expect(idleInstallWait({ ...using, locked: true })).toBeNull();
  });

  it("waits while agents use this Mac, but not forever on a hosting Mac", () => {
    const browsing = { ...away, lastAgentActivity: NOW - AGENTS_QUIET_MS + 1 };
    expect(idleInstallWait(browsing)).toBe("an agent is using this Mac");
    expect(idleInstallWait({ ...browsing, readySince: NOW - HOSTING_AGENTS_GIVE_UP_MS })).toBeNull();
    // Still never through something open.
    expect(idleInstallWait({ ...browsing, readySince: NOW - HOSTING_AGENTS_GIVE_UP_MS, busy: "a Terminal tab is open" })).toBe("a Terminal tab is open");
  });

  it("gives a Mac that only lends its tools a day, then needs a longer idle", () => {
    const other = { ...away, hosting: false };
    expect(idleInstallWait(other)).toBe("just downloaded");
    const aDayOn = { ...other, readySince: NOW - OTHER_SETTLE_MS };
    expect(idleInstallWait(aDayOn)).toBeNull();
    expect(idleInstallWait({ ...aDayOn, ownerIdleSeconds: OTHER_OWNER_IDLE_S - 1 })).toBe("the owner is using this Mac");
    // No give-up on agents for a Mac that doesn't host them.
    expect(idleInstallWait({ ...aDayOn, readySince: NOW - 30 * 86_400_000, lastAgentActivity: NOW })).toBe("an agent is using this Mac");
  });

  it("checks every minute, installs once, and logs each new reason to wait once", () => {
    vi.useFakeTimers();
    let input: Omit<IdleInstallInput, "now"> = { ...away, ownerIdleSeconds: 0 };
    const install = vi.fn();
    const log = vi.fn();
    const loop = startIdleInstall({ input: () => input, install, log, now: () => NOW });
    vi.advanceTimersByTime(3 * 60_000);
    expect(install).not.toHaveBeenCalled();
    expect(log.mock.calls.filter(([m]) => String(m).includes("the owner is using this Mac"))).toHaveLength(1);
    input = { ...away };
    vi.advanceTimersByTime(60_000);
    expect(install).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10 * 60_000);
    expect(install).toHaveBeenCalledTimes(1);
    loop.stop();
    vi.useRealTimers();
  });

  it("leaves a page with unsaved work alone for an hour, then tries again", async () => {
    vi.useFakeTimers();
    let at = NOW;
    const install = vi.fn(async () => false);
    const loop = startIdleInstall({ input: () => ({ ...away }), install, log: () => undefined, now: () => at });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(install).toHaveBeenCalledTimes(1);
    at += RETRY_MS;
    install.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(install).toHaveBeenCalledTimes(2);
    loop.stop();
    vi.useRealTimers();
  });

  it("relaunches hidden only right after an idle install of a hidden window", () => {
    expect(relaunchHidden({ at: NOW - 30_000, windowVisible: false }, NOW)).toBe(true);
    expect(relaunchHidden({ at: NOW - 30_000, windowVisible: true }, NOW)).toBe(false);
    expect(relaunchHidden({ at: NOW - 11 * 60_000, windowVisible: false }, NOW)).toBe(false);
    expect(relaunchHidden(null, NOW)).toBe(false);
    expect(relaunchHidden("junk", NOW)).toBe(false);
  });
});
