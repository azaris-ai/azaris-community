import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { errorResult, okResult } from "../src/access/protocol";
import { macProof, WorkspaceLink, type LinkState, type WorkspaceLinkOptions } from "../src/local/link";

// services/local/mac.go's side, as far as the app sees it.
let server: Server;
let origin: string;
let links: { body: { id: string; nonce: string }; req: IncomingMessage; res: ServerResponse }[];
let answers: { key: string | undefined; origin: string | undefined; body: Record<string, unknown> }[];
let status: number;
let link: WorkspaceLink | null;

const until = async (what: () => unknown) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(what()).toBeTruthy();
};
const ready = (n: number, over = {}) => say(n, { type: "ready", workspace: "w1", proof: macProof(`code-${n + 1}`, "server", `${links[n]!.body.nonce}:w1`), ...over });
const say = (n: number, frame: unknown) => links[n]!.res.write(`data: ${JSON.stringify(frame)}\n\n`);
const call = (id: string, over = {}) => ({ type: "call", id, agent_id: "a1", agent_name: "Atlas", tool: "local_files_list", args: { path: "~" }, deadline_ms: 60_000, ...over });

beforeEach(async () => {
  links = [];
  answers = [];
  status = 200;
  link = null;
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (c) => (text += c));
    req.on("end", () => {
      const body = JSON.parse(text);
      if (req.url === "/api/mac/answer") {
        answers.push({ key: req.headers.authorization, origin: req.headers.origin, body });
        return res.writeHead(204).end();
      }
      if (status !== 200) return res.writeHead(status, status === 302 ? { Location: "http://127.0.0.1:1/" } : {}).end();
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      links.push({ body, req, res });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  link?.stop();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

function open(over: Partial<WorkspaceLinkOptions> = {}) {
  const states: LinkState[] = [];
  const workspaces: string[] = [];
  const offer = { name: "Test Mac", tools: ["local_files_list"], roots: ["~/Desktop"] };
  let codes = 0;
  link = new WorkspaceLink({
    workspace: async () => ({ origin, code: `code-${++codes}` }),
    offer: () => ({ ...offer }),
    onCall: async (c) => okResult(c.id, [{ type: "text", text: c.tool }]),
    onState: (s) => states.push(s),
    onWorkspace: (id) => workspaces.push(id),
    retry: { first: 20, most: 40 },
    ...over,
  });
  link.start();
  return { states, workspaces, offer, link };
}

it("signs in without sending the code, then answers calls with a key only both know", async () => {
  const { states, workspaces, link } = open();
  await until(() => links.length);
  // Neither the code nor anything about this Mac, to a server that has proved nothing.
  expect(links[0]!.body).toEqual({ id: createHash("sha256").update(createHash("sha256").update("code-1").digest("hex")).digest("hex"), nonce: expect.stringMatching(/^[\w-]{43}$/) });
  expect(link.origin).toBeNull();
  expect(states).toEqual(["connecting"]);
  ready(0);
  await until(() => states.includes("connected"));
  expect(link.origin).toBe(origin);
  expect(workspaces).toEqual(["w1"]);
  await until(() => answers.length);
  const key = `Bearer ${macProof("code-1", "key", links[0]!.body.nonce)}`;
  expect(answers[0]).toEqual({ key, origin, body: { offer: { name: "Test Mac", tools: ["local_files_list"], roots: ["~/Desktop"] } } });
  say(0, call("c1"));
  await until(() => answers.length === 2);
  expect(answers[1]).toEqual({ key, origin, body: { result: { type: "result", id: "c1", ok: true, content: [{ type: "text", text: "local_files_list" }] } } });
  say(0, call("c2", { args: "no" }));
  await until(() => answers.length === 3);
  expect(answers[2]!.body).toMatchObject({ result: { id: "c2", ok: false, error: { code: "invalid" } } });
});

it("runs nothing before the key, and nothing twice", async () => {
  let ran = 0;
  let release = () => {};
  const { states } = open({ onCall: async (c) => (ran++, await new Promise<void>((r) => (release = r)), okResult(c.id, [])) });
  await until(() => links.length);
  say(0, call("c1"));
  await until(() => links.length > 1);
  expect(ran).toBe(0);
  ready(1);
  await until(() => states.includes("connected"));
  say(1, call("c1"));
  say(1, call("c1"));
  await until(() => ran);
  await new Promise((r) => setTimeout(r, 40));
  expect(ran).toBe(1);
  release();
});

it("stops a call when the agent gives up, and all of them when the link goes", async () => {
  const stopped: string[] = [];
  const { states } = open({
    onCall: (c, signal) => new Promise((r) => signal.addEventListener("abort", () => (stopped.push(c.id), r(errorResult(c.id, "timeout", "stopped"))))),
  });
  await until(() => links.length);
  ready(0);
  say(0, call("c1"));
  say(0, call("c2"));
  await until(() => states.includes("connected"));
  say(0, { type: "cancel", id: "c1" });
  await until(() => stopped.length);
  expect(stopped).toEqual(["c1"]);
  links[0]!.res.end();
  await until(() => stopped.length === 2);
  await until(() => links.length === 2); // and it connects again, with a new code
  expect(links[1]!.body.id).not.toBe(links[0]!.body.id);
  expect(states).toEqual(["connecting", "connected", "offline"]);
});

it("tells the workspace when a switch changes, once", async () => {
  const { states, offer, link } = open();
  await until(() => links.length);
  offer.tools = ["local_files_list", "local_terminal_run"]; // while it connects
  ready(0);
  await until(() => states.includes("connected") && answers.length);
  expect(answers[0]!.body).toMatchObject({ offer: { tools: ["local_files_list", "local_terminal_run"] } });
  link.update();
  offer.tools = [];
  link.update();
  await until(() => answers.length === 2);
  expect(answers[1]!.body).toMatchObject({ offer: { tools: [] } });
});

it("waits while there is no workspace, follows no redirect, and stops for good", async () => {
  let there = false;
  let asked = 0;
  const { states, link } = open({ workspace: async () => (asked++, there ? { origin, code: "c" } : null) });
  await until(() => asked > 2);
  expect(states).toEqual(["connecting", "offline"]);
  there = true;
  status = 302;
  link.nudge();
  const before = asked;
  await until(() => asked > before + 1);
  expect(links).toEqual([]);
  link.stop();
  const last = asked;
  await new Promise((r) => setTimeout(r, 120));
  expect(asked).toBeLessThanOrEqual(last + 1);
  expect(states).toEqual(["connecting", "offline"]);
});

it("drops a workspace that went quiet", async () => {
  const { states } = open({ silentMs: 60 });
  await until(() => links.length);
  ready(0);
  await until(() => links.length > 1);
  expect(states.slice(0, 3)).toEqual(["connecting", "connected", "offline"]);
});

it("does nothing for a program that took the workspace's address", async () => {
  let ran = 0;
  const { states, workspaces, link } = open({ onCall: async (c) => (ran++, okResult(c.id, [])) });
  const lies = [{ proof: "0".repeat(64) }, { proof: undefined }, { workspace: "w2" }, { proof: macProof("code-4", "server", "another nonce:w1") }];
  for (const [n, lie] of lies.entries()) {
    await until(() => links.length > n);
    ready(n, lie);
    say(n, call("c1"));
  }
  await until(() => links.length > lies.length);
  expect({ ran, answers, workspaces, origin: link.origin }).toEqual({ ran: 0, answers: [], workspaces: [], origin: null });
  expect(states).not.toContain("connected");
});

it("ends every call the moment it is stopped", async () => {
  let ended = false;
  const { link } = open({ onCall: (c, signal) => new Promise((r) => signal.addEventListener("abort", () => ((ended = true), r(errorResult(c.id, "timeout", "stopped"))))) });
  await until(() => links.length);
  ready(0);
  say(0, call("c1"));
  await until(() => answers.length);
  await new Promise((r) => setTimeout(r, 30));
  link.stop();
  expect(ended).toBe(true);
});

it("works out the same proof as the server (services/local/mac_test.go)", () => {
  expect(macProof("the code", "server", "the nonce:the workspace")).toBe("24fe97d7786a9a0b86230e772c98e36d09bbbde55ba9b4642ba10a3f8e2b45a6");
});
