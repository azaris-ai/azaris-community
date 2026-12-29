// Local console: chat with the agents on
// this Mac through azarisd. Everything the agent says is rendered as text
// (textContent only, never HTML), so a reply can't script this window.
import type { ApprovalChoice, ConsoleAgent, ConsoleEvent } from "../shared/ipc";

const transcript = document.getElementById("transcript")!;
const statusEl = document.getElementById("status")!;
const nameEl = document.getElementById("agent-name")!;
const pick = document.getElementById("agent-pick") as HTMLSelectElement;
const form = document.getElementById("composer") as HTMLFormElement;
const input = document.getElementById("input") as HTMLTextAreaElement;
const sendBtn = document.getElementById("send") as HTMLButtonElement;
const stopBtn = document.getElementById("stop") as HTMLButtonElement;

let agents: ConsoleAgent[] = [];
let agentId = "";
// One Hermes session per console window per agent, so the agent keeps the
// conversation's context across turns.
const sessions = new Map<string, string>();
let current: { chatId: string; runId: string | null; text: HTMLElement | null; body: HTMLElement } | null = null;

function randomId(prefix: string): string {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return prefix + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function scrollDown(): void {
  transcript.scrollTop = transcript.scrollHeight;
}

function setBusy(busy: boolean): void {
  sendBtn.disabled = busy || !agentId;
  input.disabled = busy || !agentId;
  stopBtn.classList.toggle("hidden", !busy);
}

function field(data: unknown, key: string): unknown {
  return data && typeof data === "object" ? (data as Record<string, unknown>)[key] : undefined;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function approvalCard(forAgent: string, runId: string, data: unknown): HTMLElement {
  const card = el("div", "card");
  card.append(el("div", "card-title", "Your agent wants to run this"));
  const cmd = str(field(data, "command")) || str(field(data, "description"));
  if (cmd) card.append(el("pre", "card-detail", cmd));
  const row = el("div", "row left");
  const choices = Array.isArray(field(data, "choices")) ? (field(data, "choices") as unknown[]).filter((c): c is string => typeof c === "string") : ["once", "deny"];
  const labels: Record<string, string> = { once: "Allow once", session: "Allow for this chat", always: "Always allow", deny: "Deny" };
  for (const c of choices) {
    if (!(c in labels)) continue;
    const b = el("button", c === "deny" ? "danger" : c === "once" ? "primary" : "", labels[c]) as HTMLButtonElement;
    b.type = "button";
    b.onclick = () => {
      for (const x of row.querySelectorAll("button")) (x as HTMLButtonElement).disabled = true;
      window.azaris.console.approve(forAgent, runId, c as ApprovalChoice).catch(() => {
        card.append(el("p", "bad small", "Couldn't send your answer. Try again."));
        for (const x of row.querySelectorAll("button")) (x as HTMLButtonElement).disabled = false;
      });
    };
    row.append(b);
  }
  card.append(row);
  return card;
}

function onEvent(e: ConsoleEvent): void {
  if (!current || e.chatId !== current.chatId) return;
  const turn = current;
  if (e.type === "run") {
    turn.runId = e.runId;
    return;
  }
  if (e.type === "error") {
    turn.body.append(el("p", "bad", e.message));
    finish();
    return;
  }
  if (e.type === "end") {
    finish();
    return;
  }
  const data = e.data;
  switch (e.event) {
    case "message.delta": {
      if (!turn.text) {
        turn.text = el("div", "agent-text", "");
        turn.body.append(turn.text);
      }
      turn.text.textContent += str(field(data, "delta"));
      break;
    }
    case "tool.started":
      turn.body.append(el("div", "tool muted small", `Using ${str(field(data, "tool")) || "a tool"}…`));
      turn.text = null;
      break;
    case "approval.request":
      if (turn.runId && str(field(data, "kind")) !== "clarify") turn.body.append(approvalCard(agentId, turn.runId, data));
      else if (str(field(data, "kind")) === "clarify") turn.body.append(el("p", "muted small", `Your agent asked: ${str(field(data, "question"))} (answer it from the web app for now)`));
      break;
    case "run.completed": {
      const out = str(field(data, "output"));
      if (!turn.text && out) turn.body.append(el("div", "agent-text", out));
      break;
    }
    case "run.failed":
    case "run.cancelled":
    case "run.interrupted": {
      const err = field(data, "error");
      turn.body.append(el("p", "bad", typeof err === "string" && err ? err : e.event === "run.failed" ? "The run failed." : "Stopped."));
      break;
    }
  }
  scrollDown();
}

function finish(): void {
  current = null;
  setBusy(false);
  input.focus();
}

async function send(): Promise<void> {
  const text = input.value.trim();
  if (!text || !agentId || current) return;
  input.value = "";
  const turn = el("section", "turn");
  turn.append(el("div", "you", text));
  const body = el("div", "agent");
  turn.append(body);
  transcript.append(turn);
  scrollDown();
  if (!sessions.has(agentId)) sessions.set(agentId, randomId("console-"));
  current = { chatId: randomId("c"), runId: null, text: null, body };
  setBusy(true);
  await window.azaris.console.send(current.chatId, agentId, text, sessions.get(agentId)!);
}

form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  void send();
});
input.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey) {
    ev.preventDefault();
    void send();
  }
});
stopBtn.addEventListener("click", () => {
  if (current?.runId) void window.azaris.console.stop(agentId, current.runId).catch(() => undefined);
});
pick.addEventListener("change", () => selectAgent(pick.value));

function selectAgent(id: string): void {
  agentId = id;
  const a = agents.find((x) => x.id === id);
  nameEl.textContent = a ? a.name : "Agents on this Mac";
  setBusy(false);
}

window.azaris.console.onEvent(onEvent);

async function load(): Promise<void> {
  const st = await window.azaris.console.status();
  if (!st || !st.reachable) {
    statusEl.textContent = st?.message ?? "The Azaris daemon isn't running on this Mac.";
    statusEl.className = "bad small";
    return;
  }
  if (st.role !== "console") {
    statusEl.textContent = "Only an administrator of this Mac can chat with its agents.";
    statusEl.className = "bad small";
    return;
  }
  statusEl.textContent = st.agent === "healthy" ? "Running on this Mac" : st.agent === "starting" ? "Starting…" : "No agent installed yet";
  statusEl.className = st.agent === "healthy" ? "ok small" : "muted small";
  try {
    agents = await window.azaris.console.agents();
  } catch {
    agents = [];
  }
  pick.replaceChildren(...agents.map((a) => Object.assign(document.createElement("option"), { value: a.id, textContent: a.name })));
  pick.classList.toggle("hidden", agents.length < 2);
  if (agents[0]) selectAgent(agents[0].id);
}

void load();
