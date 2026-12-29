import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FilesExecutor } from "../src/executors/files";
import { checkTransferUrl, hostAllowed, TRANSFER_HOSTS, uploadFile } from "../src/executors/transfer";
import { ToolError } from "../src/access/protocol";
import type { ToolApprovalOutcome, ToolApprovalRequest, ToolContext } from "../src/access/toolContext";

let home: string;
let server: Server;
let base: string;
let handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void;
let received: { method: string; headers: IncomingMessage["headers"]; body: Buffer }[];

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

beforeEach(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), "azaris-tx-"));
  mkdirSync(path.join(home, "Desktop"));
  mkdirSync(path.join(home, "Private"));
  received = [];
  handler = (_req, res) => res.writeHead(200).end();
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      received.push({ method: req.method ?? "", headers: req.headers, body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(home, { recursive: true, force: true });
});

function fx(hosts: readonly string[] = ["127.0.0.1"]): FilesExecutor {
  return new FilesExecutor({ home, roots: ["~/Desktop"], caseInsensitive: true, transfer: { hosts, allowHttp: true } });
}

function ctx(answer: ToolApprovalOutcome = "allow") {
  const asked: ToolApprovalRequest[] = [];
  const c: ToolContext & { asked: ToolApprovalRequest[] } = {
    agentId: "a1",
    agentName: "Azaris",
    signal: new AbortController().signal,
    approve: async (req) => (asked.push(req), answer),
    asked,
  };
  return c;
}

async function code(pr: Promise<unknown>): Promise<string> {
  try {
    await pr;
  } catch (e) {
    if (e instanceof ToolError) return e.code;
    throw e;
  }
  return "ok";
}

describe("host allowlist", () => {
  it("matches exact hosts and *.suffix subdomains only", () => {
    expect(hostAllowed("fly.storage.tigris.dev", TRANSFER_HOSTS)).toBe(true);
    expect(hostAllowed("t3.storage.dev", TRANSFER_HOSTS)).toBe(true);
    expect(hostAllowed("azaris-docs.t3.storage.dev", TRANSFER_HOSTS)).toBe(true);
    expect(hostAllowed("T3.STORAGE.DEV.", TRANSFER_HOSTS)).toBe(true);
    expect(hostAllowed("evilt3.storage.dev", TRANSFER_HOSTS)).toBe(false);
    expect(hostAllowed("t3.storage.dev.evil.com", TRANSFER_HOSTS)).toBe(false);
    // Virtual-hosted bucket URLs (uploads are signed for <bucket>.<endpoint host>).
    expect(hostAllowed("bucket.fly.storage.tigris.dev", TRANSFER_HOSTS)).toBe(true);
    expect(hostAllowed("evilfly.storage.tigris.dev", TRANSFER_HOSTS)).toBe(false);
    expect(hostAllowed("example.com", TRANSFER_HOSTS)).toBe(false);
  });

  it("requires https (unless a test allows http) and no credentials", () => {
    expect(() => checkTransferUrl("http://t3.storage.dev/x", { hosts: TRANSFER_HOSTS })).toThrow(ToolError);
    expect(() => checkTransferUrl("https://user:pw@t3.storage.dev/x", { hosts: TRANSFER_HOSTS })).toThrow(ToolError);
    expect(() => checkTransferUrl("file:///etc/passwd", { hosts: TRANSFER_HOSTS })).toThrow(ToolError);
    expect(checkTransferUrl("https://b.t3.storage.dev/k?sig=1", { hosts: TRANSFER_HOSTS }).hostname).toBe("b.t3.storage.dev");
  });
});

describe("local_files_send_to_agent", () => {
  it("streams a PUT with Content-Length and reports size/mime/sha256/name", async () => {
    const data = Buffer.from("%PDF-1.4 pretend pdf bytes");
    writeFileSync(path.join(home, "Desktop", "report.pdf"), data);
    const c = ctx();
    const out = await fx().sendToAgent({ path: "~/Desktop/report.pdf", upload: { url: `${base}/put/key?sig=x`, max_bytes: 104857600 } }, c);
    expect(JSON.parse((out[0] as { text: string }).text)).toEqual({ uploaded: true, size: data.length, mime: "application/pdf", sha256: sha(data), name: "report.pdf" });
    expect(received).toHaveLength(1);
    expect(received[0]!.method).toBe("PUT");
    expect(received[0]!.headers["content-length"]).toBe(String(data.length));
    expect(received[0]!.body.equals(data)).toBe(true);
    expect(c.asked).toHaveLength(0); // free: it's a read
  });

  it("an empty file uploads", async () => {
    writeFileSync(path.join(home, "Desktop", "empty.bin"), "");
    const out = await fx().sendToAgent({ path: "~/Desktop/empty.bin", upload: { url: `${base}/e` } }, ctx());
    expect(JSON.parse((out[0] as { text: string }).text)).toMatchObject({ size: 0, sha256: sha("") });
  });

  it("enforces the size cap from upload.max_bytes (≤ 100 MiB)", async () => {
    writeFileSync(path.join(home, "Desktop", "big.bin"), Buffer.alloc(2048));
    await expect(fx().sendToAgent({ path: "~/Desktop/big.bin", upload: { url: `${base}/p`, max_bytes: 1024 } }, ctx())).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("the limit is 1.0 KB"),
    });
    expect(received).toHaveLength(0);
  });

  it("refuses a disallowed host, a missing upload, and paths outside the roots", async () => {
    writeFileSync(path.join(home, "Desktop", "a.txt"), "a");
    writeFileSync(path.join(home, "Private", "s.txt"), "s");
    expect(await code(fx(["t3.storage.dev"]).sendToAgent({ path: "~/Desktop/a.txt", upload: { url: `${base}/p` } }, ctx()))).toBe("forbidden_path");
    expect(await code(fx().sendToAgent({ path: "~/Desktop/a.txt" }, ctx()))).toBe("invalid");
    expect(await code(fx().sendToAgent({ path: "~/Private/s.txt", upload: { url: `${base}/p` } }, ctx()))).toBe("forbidden_path");
    expect(received).toHaveLength(0);
  });

  it("a storage error is reported", async () => {
    handler = (_q, res) => res.writeHead(403).end("SignatureDoesNotMatch");
    writeFileSync(path.join(home, "Desktop", "a.txt"), "a");
    await expect(fx().sendToAgent({ path: "~/Desktop/a.txt", upload: { url: `${base}/p` } }, ctx())).rejects.toMatchObject({
      code: "internal",
      message: expect.stringContaining("HTTP 403"),
    });
  });
});

describe("local_files_save_from_agent", () => {
  const payload = Buffer.from("chart bytes from the agent");
  const serve = (body: Buffer, status = 200) => {
    handler = (_q, res) => res.writeHead(status, { "Content-Length": String(body.length) }).end(body);
  };
  const args = (over: Record<string, unknown> = {}, dl: Record<string, unknown> = {}) => ({
    workspace_path: "/opt/data/workspace/out/chart.png",
    dest_path: "~/Desktop/chart.png",
    download: { url: `${base}/get/k?sig=x`, size: payload.length, mime: "image/png", sha256: sha(payload), ...dl },
    ...over,
  });

  it("asks (Save a file from <agent>), downloads, verifies and writes atomically", async () => {
    serve(payload);
    const c = ctx();
    const out = await fx().saveFromAgent(args(), c);
    expect(out).toBe(`Saved to ~/Desktop/chart.png (${payload.length} B).`);
    expect(readFileSync(path.join(home, "Desktop", "chart.png")).equals(payload)).toBe(true);
    expect(readdirSync(path.join(home, "Desktop"))).toEqual(["chart.png"]); // no temp left
    expect(c.asked[0]).toMatchObject({
      action: "Save a file from Azaris",
      summary: "~/Desktop/chart.png",
      detail: `chart.png · ${payload.length} B · image/png\nFrom the agent's workspace: /opt/data/workspace/out/chart.png`,
      always: { class: "write", label: "in ~/Desktop" },
    });
  });

  it("a folder destination keeps the workspace file name", async () => {
    serve(payload);
    mkdirSync(path.join(home, "Desktop", "Charts"));
    expect(await fx().saveFromAgent(args({ dest_path: "~/Desktop/Charts" }), ctx())).toBe(`Saved to ~/Desktop/Charts/chart.png (${payload.length} B).`);
  });

  it("sha256 mismatch → invalid, nothing written", async () => {
    serve(payload);
    await expect(fx().saveFromAgent(args({}, { sha256: sha("something else") }), ctx())).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("checksum") });
    expect(readdirSync(path.join(home, "Desktop"))).toEqual([]);
  });

  it("size mismatch (header or body) → invalid, nothing written", async () => {
    serve(payload);
    expect(await code(fx().saveFromAgent(args({}, { size: payload.length - 1 }), ctx()))).toBe("invalid");
    handler = (_q, res) => res.writeHead(200).end(Buffer.concat([payload, Buffer.from("extra")])); // chunked, no length
    expect(await code(fx().saveFromAgent(args(), ctx()))).toBe("invalid");
    expect(readdirSync(path.join(home, "Desktop"))).toEqual([]);
  });

  it("over 100 MiB is refused before downloading", async () => {
    expect(await code(fx().saveFromAgent(args({}, { size: 100 * 1024 * 1024 + 1 }), ctx()))).toBe("invalid");
    expect(received).toHaveLength(0);
  });

  it("a disallowed host is refused before asking", async () => {
    const c = ctx();
    expect(await code(fx(["fly.storage.tigris.dev"]).saveFromAgent(args(), c))).toBe("forbidden_path");
    expect(c.asked).toHaveLength(0);
    expect(received).toHaveLength(0);
  });

  it("deny → denied, nothing downloaded", async () => {
    serve(payload);
    expect(await code(fx().saveFromAgent(args(), ctx("deny")))).toBe("denied");
    expect(received).toHaveLength(0);
    expect(existsSync(path.join(home, "Desktop", "chart.png"))).toBe(false);
  });

  it("existing file needs overwrite:true", async () => {
    serve(payload);
    writeFileSync(path.join(home, "Desktop", "chart.png"), "old");
    expect(await code(fx().saveFromAgent(args(), ctx()))).toBe("invalid");
    await fx().saveFromAgent(args({ overwrite: true }), ctx());
    expect(readFileSync(path.join(home, "Desktop", "chart.png")).equals(payload)).toBe(true);
  });

  it("the destination is confined", async () => {
    serve(payload);
    expect(await code(fx().saveFromAgent(args({ dest_path: "~/Private/chart.png" }), ctx()))).toBe("forbidden_path");
    expect(await code(fx().saveFromAgent(args({ dest_path: "~/Desktop/.env" }), ctx()))).toBe("forbidden_path");
  });

  it("HTTP errors and redirects are failures", async () => {
    handler = (_q, res) => res.writeHead(302, { Location: "https://evil.example/x" }).end();
    expect(await code(fx().saveFromAgent(args(), ctx()))).toBe("internal");
    serve(Buffer.from("nope"), 404);
    expect(await code(fx().saveFromAgent(args(), ctx()))).toBe("internal");
    expect(readdirSync(path.join(home, "Desktop"))).toEqual([]);
  });
});

describe("the workspace on this computer", () => {
  it("is the only address, down to the port, and hears where a write comes from", async () => {
    const policy = { hosts: ["127.0.0.1"], allowHttp: true, origin: base };
    expect(checkTransferUrl(`${base}/api/mac/file?id=a`, policy).href).toBe(`${base}/api/mac/file?id=a`);
    for (const other of ["http://127.0.0.1:1/x", base.replace("127.0.0.1", "localhost"), base.replace("http:", "https:"), "http://10.0.0.1/x"]) {
      expect(() => checkTransferUrl(other, policy)).toThrow(ToolError);
    }
    const file = path.join(home, "Desktop", "a.txt");
    writeFileSync(file, "hi");
    await uploadFile(new URL(`${base}/up`), file, 2);
    expect(received[0]).toMatchObject({ method: "PUT", headers: { origin: base } });
  });
});
