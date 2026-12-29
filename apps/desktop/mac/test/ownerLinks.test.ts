import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentChromeRunning, chromeAppFor, LOCAL_AGENTS_DIR, ownersChromeLaunch } from "../src/browser/ownerLinks";

const CHROME = "/Applications/Google Chrome.app";

describe("a link from Desktop while Agent Chrome runs", () => {
  it("starts a new Chrome on the owner's profile folder, which hands it to their own Chrome", () => {
    expect(ownersChromeLaunch("https://auth.openai.com/codex/device", CHROME, true)).toEqual(["-n", "-a", CHROME, "--args", "https://auth.openai.com/codex/device"]);
    expect(ownersChromeLaunch("http://localhost:3000/x", CHROME, true)?.at(-1)).toBe("http://localhost:3000/x");
  });

  it("leaves LaunchServices to it when no Agent Chrome runs or the link isn't for Chrome", () => {
    expect(ownersChromeLaunch("https://auth.openai.com/codex/device", CHROME, false)).toBeNull();
    expect(ownersChromeLaunch("https://auth.openai.com/codex/device", null, true)).toBeNull();
    expect(ownersChromeLaunch("mailto:help@azaris.ai", CHROME, true)).toBeNull();
    expect(ownersChromeLaunch("x-apple.systempreferences:com.apple.LoginItems-Settings.extension", CHROME, true)).toBeNull();
    expect(ownersChromeLaunch("not a url", CHROME, true)).toBeNull();
  });

  it("never hands Chrome a switch", () => {
    for (const u of ["--renderer-cmd-prefix=/bin/sh", " --headless https://x.com"]) {
      const launch = ownersChromeLaunch(u, CHROME, true);
      expect(launch === null || !launch.at(-1)!.startsWith("-"), u).toBe(true);
    }
  });

  it("knows Google Chrome from the default browser's app, and nothing else", () => {
    expect(chromeAppFor(CHROME)).toBe(CHROME);
    expect(chromeAppFor("/Users/me/Applications/Google Chrome.app")).toBe("/Users/me/Applications/Google Chrome.app");
    for (const other of ["/Applications/Google Chrome Beta.app", "/Applications/Safari.app", "/Applications/Arc.app", "", null, undefined]) {
      expect(chromeAppFor(other), String(other)).toBeNull();
    }
  });
});

describe("whether an Agent Chrome runs", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("checks the shared Agent Chrome and every agent's own", () => {
    dir = mkdtempSync(path.join(tmpdir(), "owner-links-"));
    expect(agentChromeRunning(dir, () => false)).toBe(false);
    expect(agentChromeRunning(dir, (d) => d === path.join(dir, "agent-chrome"))).toBe(true);
    // The agents of the workspace on this computer have one of their own.
    expect(/^const localFolder = '(.+?)'/m.exec(readFileSync(path.join(__dirname, "../../mac-access.cjs"), "utf8"))![1]).toBe(LOCAL_AGENTS_DIR);
    expect(agentChromeRunning(dir, (d) => d === path.join(dir, LOCAL_AGENTS_DIR, "agent-chrome"))).toBe(true);
    // An agent's own Chrome: <userData>/agent-browsers/<hash>/agent-chrome (ProfileFallback.profileDir).
    const own = path.join(dir, "agent-browsers", "0123456789abcdef01234567", "agent-chrome");
    mkdirSync(own, { recursive: true });
    expect(agentChromeRunning(dir, (d) => d === own)).toBe(true);
    expect(agentChromeRunning(dir, () => false)).toBe(false);
  });
});
