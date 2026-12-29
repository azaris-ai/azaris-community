import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FilesExecutor } from "../src/executors/files";
import { encodeForAgent, fitLongEdge, IMAGE_MAX_BYTES, type DecodedImage } from "../src/executors/images";
import { helloFrame } from "../src/access/protocol";
import { FILES_READ_TOOLS, FILES_WRITE_TOOLS } from "../src/access/tools";
import { capabilitiesFor, DEFAULT_SETTINGS, normaliseRules, normaliseSettings, rootRefusal, type Settings } from "../src/access/settings";

const otherDisk = path.join("/", "Volumes", "Work");
const S = (over: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...over });

describe("capabilities from switches", () => {
  it("read + change files by default, no browser tools without a service", () => {
    expect(capabilitiesFor({ settings: S(), browserTools: null, browserAvailable: false })).toEqual([...FILES_READ_TOOLS, ...FILES_WRITE_TOOLS]);
  });

  it("each switch shrinks the list", () => {
    expect(capabilitiesFor({ settings: S({ changeFiles: false }), browserTools: null, browserAvailable: false })).toEqual([...FILES_READ_TOOLS]);
    expect(capabilitiesFor({ settings: S({ readFiles: false }), browserTools: null, browserAvailable: false })).toEqual([...FILES_WRITE_TOOLS]);
    expect(capabilitiesFor({ settings: S({ readFiles: false, changeFiles: false }), browserTools: null, browserAvailable: false })).toEqual([]);
  });

  it("browser tools only when the service is available and Chrome is on", () => {
    const tools = ["local_browser_tabs", "local_browser_click"];
    expect(capabilitiesFor({ settings: S(), browserTools: tools, browserAvailable: true })).toEqual([...FILES_READ_TOOLS, ...FILES_WRITE_TOOLS, ...tools]);
    expect(capabilitiesFor({ settings: S(), browserTools: tools, browserAvailable: false })).not.toContain("local_browser_tabs");
    expect(capabilitiesFor({ settings: S({ chrome: false }), browserTools: tools, browserAvailable: true })).not.toContain("local_browser_tabs");
  });

  it("the tool names", () => {
    expect([...FILES_READ_TOOLS, ...FILES_WRITE_TOOLS].sort()).toEqual(
      [
        "local_files_list",
        "local_files_read",
        "local_files_search",
        "local_files_send_to_agent",
        "local_files_write",
        "local_files_move",
        "local_files_trash",
        "local_files_mkdir",
        "local_files_save_from_agent",
      ].sort(),
    );
  });
});

describe("hello", () => {
  it("carries capabilities and ~-relative roots", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "azaris-hello-"));
    try {
      mkdirSync(path.join(home, "Desktop"));
      const fx = new FilesExecutor({ home, roots: ["~/Desktop", `${home}/Projects`, otherDisk], caseInsensitive: true });
      const caps = capabilitiesFor({ settings: S({ changeFiles: false }), browserTools: null, browserAvailable: false });
      expect(helloFrame(caps, "Mac", "0.2.0", "macOS 26", fx.rootsDisplay())).toEqual({
        type: "hello",
        capabilities: ["local_files_list", "local_files_read", "local_files_search", "local_files_send_to_agent"],
        device_name: "Mac",
        app_version: "0.2.0",
        os: "macOS 26",
        roots: ["~/Desktop", "~/Projects", otherDisk],
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a hello still works without roots", () => {
    expect(helloFrame(["local_files_list"], "Mac", "0.1.0", "macOS")).not.toHaveProperty("roots");
  });
});

describe("shared folder validation", () => {
  const home = "/Users/me";
  it("refuses system folders, ~/Library, secrets", () => {
    for (const p of ["/System", "/System/Library", "/Library", "/Library/Keychains", "/Users/me/Library", "/Users/me/Library/Keychains", "/private/etc", "/tmp", "/usr/local", "/Users/me/.ssh", "/Users/me/Code/.aws"]) {
      expect(rootRefusal(p, home, true), p).not.toBeNull();
    }
  });
  it("allows the whole disk and the whole home folder (their protected zones stay out)", () => {
    for (const p of ["/", "/Users/me"]) {
      expect(rootRefusal(p, home, true), p).toBeNull();
    }
  });
  it("allows ordinary folders, external drives and cloud drives under ~/Library", () => {
    for (const p of ["/Users/me/Desktop", "/Users/me/Documents/Clients", otherDisk, "/Users/me/Library/CloudStorage/Dropbox", "/Users/me/Library/Mobile Documents/com~apple~CloudDocs"]) {
      expect(rootRefusal(p, home, true), p).toBeNull();
    }
    expect(rootRefusal("/Users/me/Library/CloudStorage", home, true)).not.toBeNull();
  });
});

describe("persisted settings", () => {
  it("Agent Chrome is on by default; the old chromeProfileCopy key is ignored", () => {
    expect(DEFAULT_SETTINGS.agentChrome).toBe(true);
    expect(normaliseSettings({}).agentChrome).toBe(true);
    expect(normaliseSettings({ chromeProfileCopy: false }).agentChrome).toBe(true);
    expect(normaliseSettings({ chromeProfileCopy: false })).not.toHaveProperty("chromeProfileCopy");
    expect(normaliseSettings({ agentChrome: false }).agentChrome).toBe(false);
  });

  it("Screen control is off until the owner turns it on; screen and app rules persist", () => {
    expect(DEFAULT_SETTINGS.screen).toBe(false);
    expect(normaliseSettings({ screen: true }).screen).toBe(true);
    expect(capabilitiesFor({ settings: S(), browserTools: null, browserAvailable: false }).some((t) => t.startsWith("local_screen_"))).toBe(false);
    expect(capabilitiesFor({ settings: S({ screen: true }), browserTools: null, browserAvailable: false })).toEqual(
      expect.arrayContaining(["local_screen_screenshot", "local_screen_click", "local_screen_open_app"]),
    );
    expect(DEFAULT_SETTINGS.macApps).toBe(false);
    expect(DEFAULT_SETTINGS.messages).toBe(false);
    expect(capabilitiesFor({ settings: S({ messages: true }), browserTools: null, browserAvailable: false })).toEqual(
      expect.arrayContaining(["local_messages_list", "local_messages_read", "local_messages_search", "local_messages_send"]),
    );
    expect(capabilitiesFor({ settings: S({ macApps: true }), browserTools: null, browserAvailable: false })).toEqual(
      expect.arrayContaining(["local_mail_search", "local_mail_send", "local_calendar_create", "local_contacts_search", "local_notes_read", "local_reminders_list"]),
    );
    const rules = normaliseRules([
      { id: "s", agent_id: "a", class: "screen", scope: "com.apple.Notes" },
      { id: "p", agent_id: "a", class: "app", scope: "calendar" },
    ]);
    expect(rules.map((r) => r.class)).toEqual(["screen", "app"]);
  });

  it("keeps Terminal's, tools' and browsers' rules, and drops control of apps that ask every time", () => {
    const rule = (cls: string, scope: string) => ({ id: scope, agent_id: "a", class: cls, scope });
    const kept = normaliseRules([
      rule("terminal", "/Users/me"),
      rule("code", "/Users/me/app\ntool:mcp__github__create_pr"),
      rule("screen", "com.apple.finder"),
      rule("screen", "com.google.Chrome"),
      rule("screen", "com.apple.Terminal"),
      rule("code", "/Users/me/app\nbash:npm test"),
      rule("code", "/Users/me/app"),
      rule("write", "/Users/me/Documents"),
      rule("screen", "com.apple.Notes"),
      rule("messages", "*"),
    ]);
    expect(kept.map((r) => `${r.class} ${r.scope}`)).toEqual(["terminal /Users/me", "code /Users/me/app\ntool:mcp__github__create_pr", "screen com.apple.finder", "screen com.google.Chrome", "code /Users/me/app\nbash:npm test", "code /Users/me/app", "write /Users/me/Documents", "screen com.apple.Notes", "messages *"]);
  });

  it("fills defaults and drops junk", () => {
    expect(normaliseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normaliseSettings({ readFiles: false, roots: ["~/A", 3, ""], chrome: "yes" })).toEqual({ ...DEFAULT_SETTINGS, readFiles: false, roots: ["~/A"] });
    expect(normaliseRules([{ id: "r", agent_id: "a", class: "write", scope: "/x" }, { id: "bad", class: "shell", scope: "/" }, null])).toHaveLength(1);
  });
});

function fake(width: number, height: number, alpha: boolean, bytesPerPixel = 0.1, calls: string[] = []): DecodedImage {
  return {
    width,
    height,
    hasAlpha: () => alpha,
    resize: (w, h) => (calls.push(`resize ${w}x${h}`), fake(w, h, alpha, bytesPerPixel, calls)),
    toJPEG: (q) => (calls.push(`jpeg q${q}`), Buffer.alloc(Math.round(width * height * bytesPerPixel * (q / 85)))),
    toPNG: () => (calls.push("png"), Buffer.alloc(Math.round(width * height * bytesPerPixel))),
  };
}

describe("image downscale math", () => {
  it("fitLongEdge keeps aspect, never upscales", () => {
    expect(fitLongEdge(4032, 3024)).toEqual({ width: 1568, height: 1176 });
    expect(fitLongEdge(3024, 4032)).toEqual({ width: 1176, height: 1568 });
    expect(fitLongEdge(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitLongEdge(1568, 10)).toEqual({ width: 1568, height: 10 });
    expect(fitLongEdge(100_000, 10)).toEqual({ width: 1568, height: 1 });
  });

  it("JPEG q85 for opaque, PNG for alpha; small images are not resized", () => {
    const calls: string[] = [];
    expect(encodeForAgent(fake(800, 600, false, 0.1, calls))).toMatchObject({ mimeType: "image/jpeg", width: 800, height: 600 });
    expect(calls).toEqual(["jpeg q85"]);
    expect(encodeForAgent(fake(4000, 1000, true))).toMatchObject({ mimeType: "image/png", width: 1568, height: 392 });
  });

  it("over 5 MiB: JPEG drops quality, then shrinks; PNG shrinks", () => {
    const calls: string[] = [];
    const out = encodeForAgent(fake(4000, 3000, false, 6, calls));
    expect(out.data.length).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
    expect(calls.slice(0, 4)).toEqual(["resize 1568x1176", "jpeg q85", "jpeg q70", "jpeg q55"]);
    expect(calls).toContain("resize 1176x882");
    const pngCalls: string[] = [];
    const png = encodeForAgent(fake(4000, 3000, true, 4, pngCalls));
    expect(png.mimeType).toBe("image/png");
    expect(png.data.length).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
    expect(pngCalls.filter((c) => c.startsWith("jpeg"))).toEqual([]);
  });
});

describe("Your Chrome by default", () => {
  it("is on for a new install", () => {
    expect(normaliseSettings({}).everydayChrome).toBe(true);
  });

  it("turns on for a saved install that never chose (false was the old default)", () => {
    expect(normaliseSettings({ everydayChrome: false }).everydayChrome).toBe(true);
  });

  it("keeps the owner's own pick either way", () => {
    expect(normaliseSettings({ everydayChrome: false, everydayChromePicked: true })).toMatchObject({ everydayChrome: false, everydayChromePicked: true });
    expect(normaliseSettings({ everydayChrome: true, everydayChromePicked: true }).everydayChrome).toBe(true);
  });
});
