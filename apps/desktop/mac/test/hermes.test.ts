import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrateHermes, tarPack } from "../src/hermes/migrate";
import { findHermes, integrationNames, packList, scanAgents } from "../src/hermes/scan";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function tmp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hermes-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(root: string, rel: string, body: string | Buffer = "x"): void {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), body);
}

/** A home with a Hermes install: a main agent and two profiles. */
function home(): { home: string; root: string } {
  const h = tmp();
  const root = path.join(h, ".hermes");
  put(root, "SOUL.md", "# Persona\n\nYour name is Azaris. You help Robin.\n");
  put(root, "memories/MEMORY.md", "remembers");
  put(root, "memories/USER.md", "Robin");
  put(root, "skills/research/SKILL.md", "---\nname: research\n---");
  put(root, "skills/research/notes.txt", "n");
  put(root, "skills/research/run.py", "print()");
  put(root, "skills/research/node_modules/dep/package.json", "{}");
  put(root, "workspace/AGENTS.md", "rules");
  put(root, "workspace/integrations/custom/crm.py", "crm");
  put(root, "config.yaml", "model: x\nchannels:\n  telegram:\n    token: SECRET\n  \"Slack\":\n    token: S\nmcp_servers:\n  linear: {}\n# done\nother:\n  nope: 1\n");
  put(root, ".env", "OPENAI_API_KEY=sk-secret");
  put(root, "auth.json", "{}");
  put(root, "state.db", "db");
  put(root, "sessions/one.json", "{}");
  put(root, "profiles/ada/SOUL.md", "# Ada\n");
  put(root, "profiles/ada/memories/MEMORY.md", "ada remembers");
  put(root, "profiles/ada/skills/x/SKILL.md", "s");
  put(root, "profiles/bare/memories/MEMORY.md", "m");
  return { home: h, root };
}

describe("finding Hermes on this Mac", () => {
  it("finds ~/.hermes and the agents in it", () => {
    const h = home();
    expect(findHermes(h.home)).toBe(h.root);
    expect(findHermes(tmp())).toBeNull();
    const agents = scanAgents(h.root);
    expect(agents.map((a) => [a.key, a.name, a.memories, a.skills])).toEqual([
      ["__main__", "Azaris", 2, 1],
      ["profiles/ada", "Ada", 1, 1],
      ["profiles/bare", "bare", 1, 0],
    ]);
  });

  it("packs only what an import takes", () => {
    const { root } = home();
    const symTarget = path.join(tmp(), "secret.md");
    writeFileSync(symTarget, "not yours");
    symlinkSync(symTarget, path.join(root, "memories/linked.md"));
    expect(packList(root, "__main__").files).toEqual([
      "SOUL.md",
      "workspace/AGENTS.md",
      "memories/MEMORY.md",
      "memories/USER.md",
      "skills/research/SKILL.md",
      "skills/research/notes.txt",
      "workspace/integrations/custom/crm.py",
    ]);
    expect(packList(root, "profiles/ada").files).toEqual(["profiles/ada/SOUL.md", "profiles/ada/memories/MEMORY.md", "profiles/ada/skills/x/SKILL.md"]);
  });

  it("leaves out a file over its limit", () => {
    const { root } = home();
    put(root, "memories/MEMORY.md", Buffer.alloc(300 * 1024, 97));
    const list = packList(root, "__main__");
    expect(list.skipped).toEqual(["memories/MEMORY.md"]);
    expect(list.files).not.toContain("memories/MEMORY.md");
  });

  it("reads only the names of channels and MCP servers", () => {
    expect(integrationNames(home().root)).toEqual(["linear", "slack", "telegram"]);
  });

  it.runIf(process.platform === "darwin")("packs a tar.gz of just those files", async () => {
    const { root } = home();
    const out = path.join(tmp(), "a.tgz");
    await tarPack(root, packList(root, "profiles/ada").files, out);
    const names = execFileSync("/usr/bin/tar", ["-tzf", out]).toString().trim().split("\n");
    expect(names).toEqual(["profiles/ada/SOUL.md", "profiles/ada/memories/MEMORY.md", "profiles/ada/skills/x/SKILL.md"]);
  });
});

/** The import endpoints, as the API answers them. */
function fakeAzaris(opts: { plan: unknown[]; failPut?: number }) {
  const calls: string[] = [];
  const bodies: Record<string, string> = {};
  let plans = 0;
  let puts = 0;
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const code = (init?.headers as Record<string, string> | undefined)?.["X-Import-Code"] ?? "";
    calls.push(`${init?.method ?? "GET"} ${url.replace("https://azaris.test", "")} ${code}`.trim());
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.startsWith("https://bucket.test/")) {
      puts++;
      return new Response("", { status: puts <= (opts.failPut ?? 0) ? 503 : 200 });
    }
    const route = new URL(url).pathname.replace("/api/hermes-import/", "");
    if (typeof init?.body === "string") bodies[route] = init.body;
    switch (route) {
      case "plan":
        return json(opts.plan[Math.min(plans++, opts.plan.length - 1)]);
      case "scan":
        return json({ status: "stored" });
      case "presign":
        return json({ upload_url: `https://bucket.test/put/${code}` });
      case "stage":
      case "commit":
        return json({ status: "staged" });
    }
    return json({ error: "not found" }, 404);
  }) as typeof globalThis.fetch;
  return { fetch, calls, bodies };
}

const quick = { sleep: async () => {}, pollMs: 0, heartbeatMs: 60_000, retryWaitMs: 0, pack: async (_r: string, _f: string[], out: string) => writeFileSync(out, "tgz") };

describe("importing the Hermes on this Mac", () => {
  it("scans, waits for the owner's picks, and uploads each chosen agent", async () => {
    const { root } = home();
    const az = fakeAzaris({
      plan: [
        { status: "waiting" },
        { status: "waiting" },
        {
          status: "ready",
          deferred: true,
          transfers: [
            { source: "__main__", profile: "", code: "MAIN" },
            { source: "profiles/ada", profile: "ada", code: "ADA" },
          ],
        },
      ],
    });
    const res = await migrateHermes({ ...quick, base: "https://azaris.test/", code: "BOOT", root, fetch: az.fetch });
    expect(res).toEqual({ ok: true, transfers: 2, failed: 0 });
    expect(JSON.parse(az.bodies.scan!).agents.map((a: { key: string }) => a.key)).toEqual(["__main__", "profiles/ada", "profiles/bare"]);
    const work = az.calls.filter((c) => !c.includes("/plan"));
    expect(work).toEqual([
      "POST /api/hermes-import/scan BOOT",
      "POST /api/hermes-import/presign MAIN",
      "PUT https://bucket.test/put/MAIN",
      "POST /api/hermes-import/stage?integrations=linear%2Cslack%2Ctelegram MAIN",
      "POST /api/hermes-import/presign ADA",
      "PUT https://bucket.test/put/ADA",
      "POST /api/hermes-import/stage ADA",
    ]);
  });

  it("commits right away outside the pay-then-transfer flow", async () => {
    const { root } = home();
    const az = fakeAzaris({ plan: [{ status: "ready", transfers: [{ source: "profiles/ada", code: "ADA" }] }] });
    const res = await migrateHermes({ ...quick, base: "https://azaris.test", code: "BOOT", root, fetch: az.fetch });
    expect(res.ok).toBe(true);
    expect(az.calls).toContain("POST /api/hermes-import/commit ADA");
  });

  it("tries an upload again after a blip, and says when it gives up", async () => {
    const { root } = home();
    const plan = [{ status: "ready", deferred: true, transfers: [{ source: "profiles/ada", code: "ADA" }] }];
    const once = fakeAzaris({ plan, failPut: 1 });
    expect((await migrateHermes({ ...quick, base: "https://azaris.test", code: "BOOT", root, fetch: once.fetch })).ok).toBe(true);
    const always = fakeAzaris({ plan, failPut: 9 });
    const res = await migrateHermes({ ...quick, base: "https://azaris.test", code: "BOOT", root, fetch: always.fetch });
    expect(res).toMatchObject({ ok: false, transfers: 0, failed: 1, error: "Storage answered 503" });
    expect(always.calls.filter((c) => c.startsWith("PUT"))).toHaveLength(3);
  });

  it("has nothing to do when everything already came over", async () => {
    const az = fakeAzaris({ plan: [{ status: "complete" }] });
    expect(await migrateHermes({ ...quick, base: "https://azaris.test", code: "BOOT", root: home().root, fetch: az.fetch })).toEqual({ ok: true, transfers: 0, failed: 0 });
  });

  it("gives up waiting for picks after a while", async () => {
    const az = fakeAzaris({ plan: [{ status: "waiting" }] });
    const res = await migrateHermes({ ...quick, planWaitMs: 5, sleep: () => new Promise((r) => setTimeout(r, 2)), base: "https://azaris.test", code: "BOOT", root: home().root, fetch: az.fetch });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Timed out/);
  });
});
