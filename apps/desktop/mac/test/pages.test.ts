import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { pageUrl, rendererFile, serveRenderer } from "../src/windows/pages";

const dir = mkdtempSync(path.join(tmpdir(), "azp-"));
writeFileSync(path.join(dir, "settings.html"), "<!doctype html><title>s</title>");
writeFileSync(path.join(dir, "settings.js"), "1");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("azaris-app://renderer", () => {
  it("maps page URLs to files in the renderer dir", () => {
    expect(pageUrl("settings")).toBe("azaris-app://renderer/settings.html");
    expect(rendererFile(dir, "azaris-app://renderer/settings.html")).toBe(path.join(dir, "settings.html"));
    expect(rendererFile(dir, "azaris-app://renderer/styles.css?x=1#y")).toBe(path.join(dir, "styles.css"));
  });

  it("never resolves outside that one flat directory", () => {
    // The URL parser collapses dot segments before we see the path.
    expect(rendererFile(dir, "azaris-app://renderer/../main.js")).toBe(path.join(dir, "main.js"));
    expect(rendererFile(dir, "azaris-app://renderer/a/../../settings.html")).toBe(path.join(dir, "settings.html"));
    expect(rendererFile(dir, "azaris-app://renderer/%2e%2e/main.js")).toBe(path.join(dir, "main.js"));
    for (const url of [
      "azaris-app://renderer/%2e%2e%2fmain.js",
      "azaris-app://renderer/..%5cmain.js",
      "azaris-app://renderer/sub/settings.html",
      "azaris-app://renderer/%2Fetc%2Fpasswd",
      "azaris-app://renderer/settings.html%00.js",
      "azaris-app://renderer/main.js.map",
      "azaris-app://renderer/preload.ts",
      "azaris-app://other/settings.html",
      "azaris-app://user:pw@renderer/settings.html",
      "azaris-app://renderer:1/settings.html",
      "file:///etc/passwd",
      "https://renderer/settings.html",
      "not a url",
    ]) {
      expect(rendererFile(dir, url), url).toBeNull();
    }
  });

  it("serves bytes with a content type, 404 otherwise", async () => {
    const ok = await serveRenderer(dir, "azaris-app://renderer/settings.html");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await ok.text()).toContain("<title>s</title>");
    expect((await serveRenderer(dir, "azaris-app://renderer/settings.js")).headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect((await serveRenderer(dir, "azaris-app://renderer/missing.html")).status).toBe(404);
    expect((await serveRenderer(dir, "azaris-app://renderer/../x.html")).status).toBe(404);
  });
});
