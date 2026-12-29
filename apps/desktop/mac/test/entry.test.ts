import { build } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OUR_BUNDLES } from "../src/access/tools";
import shell from "../../identity.cjs";

// Someone who only runs local agents must never notice the Mac module. The app
// doesn't load it for them; and loading it alone must do nothing either.

describe("loading the Mac module", () => {
  it("touches nothing of Electron's, starts no program and opens no socket", async () => {
    const { outputFiles } = await build({
      entryPoints: [path.join(__dirname, "../src/index.ts")],
      bundle: true,
      write: false,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["electron", "bufferutil", "utf-8-validate"],
    });
    const used: string[] = [];
    const record = (name: string): unknown =>
      new Proxy(function () {}, {
        get: (_t, key) => (typeof key === "symbol" ? undefined : record(`${name}.${key}`)),
        apply: () => {
          used.push(name);
          return record(`${name}()`);
        },
        construct: () => {
          used.push(`new ${name}`);
          return {};
        },
      });
    const real = createRequire(__filename);
    const quiet = (name: string, calls: string[]) => {
      const mod = real(name) as Record<string, unknown>;
      return { ...mod, ...Object.fromEntries(calls.map((c) => [c, record(`${name}.${c}`)])) };
    };
    const load = (id: string): unknown => {
      const name = id.replace(/^node:/, "");
      if (name.startsWith("electron")) return record("electron");
      if (name === "child_process") return quiet(name, ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]);
      if (name === "net" || name === "tls") return quiet(name, ["connect", "createConnection", "createServer"]);
      if (name === "http" || name === "https") return quiet(name, ["request", "get", "createServer"]);
      if (name === "fs") return quiet(name, ["writeFileSync", "mkdirSync", "rmSync", "writeFile", "unlinkSync", "renameSync"]);
      if (name === "bufferutil" || name === "utf-8-validate") throw new Error("not installed");
      return real(id);
    };
    const code = outputFiles[0]!.text;
    const mod = { exports: {} as Record<string, unknown> };
    const wrapped = new Function("exports", "require", "module", "__filename", "__dirname", code);
    wrapped(mod.exports, load, mod, __filename, __dirname);
    expect(Object.keys(mod.exports).sort()).toEqual(["createLocalAccess", "createMacAccess", "handOffToLoginAgent", "takeSilentUpdateMark", "watchForCrashes"]);
    // Putting it together does nothing either. Only start() does.
    (mod.exports.createMacAccess as (host: unknown) => unknown)({ folder: "/nowhere", target: "production", canHost: true, helperPath: "/nowhere/helper", cloud: {}, identity: {} });
    (mod.exports.createLocalAccess as (host: unknown) => unknown)({ folder: "/nowhere", helperPath: "/nowhere/helper" });
    // The crash reporter reads where the app is. It sends nothing until started.
    expect(used.filter((u) => u !== "electron.app.getAppPath")).toEqual([]);
  });
});

describe("this app's own names", () => {
  it("are all refused as targets for screen control", () => {
    const ids = [shell.stampedIdentity("darwin", { azarisOfficialRelease: true }), shell.stampedIdentity("darwin")].map((i) => i.appId);
    expect([...OUR_BUNDLES].sort()).toEqual(ids.sort());
  });
});
