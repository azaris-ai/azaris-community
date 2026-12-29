// What the web app's bridge (preload/webPreload.ts) may change without asking.
// The Cloud window is the remote web app; a bug or an injected script there
// must not be able to quietly widen what agents can do on this Mac. Narrowing
// (turn something off, pause, remove a folder) goes straight through; widening
// asks in a native macOS dialog the page can't draw or click.

import type { SettingsPatch } from "../shared/ipc";
import { visibleLine } from "../access/visibleText";

export interface MacSwitches {
  readFiles: boolean;
  changeFiles: boolean;
  chrome: boolean;
  agentChrome: boolean;
  everydayChrome: boolean;
  screen: boolean;
  macApps: boolean;
  messages: boolean;
  code: boolean;
  terminal: boolean;
  remoteApprovals: boolean;
  askFirst: boolean;
  paused: boolean;
}

export interface Widening {
  message: string;
  detail: string;
}

const TO_PROVIDER = "What they read goes to the AI provider you chose.";

/** Never folded into one question with others: what each means can't be a bullet. */
const ASKED_ALONE: readonly (keyof SettingsPatch)[] = ["remoteApprovals", "askFirst", "everydayChrome", "paused"];

/** The confirmations a patch needs, one dialog each; none when it only narrows (or changes nothing that matters). */
export function wideningsOf(patch: SettingsPatch, now: MacSwitches, local = false): Widening[] {
  const of = (ks: (keyof SettingsPatch)[]) => ks.map((k) => wideningFor({ [k]: patch[k] }, now, local)).filter((w): w is Widening => w !== null);
  const keys = Object.keys(patch) as (keyof SettingsPatch)[];
  // Several switches at once (the hosting wizard's "Let your agents use this
  // Mac" step) are asked about together.
  const each = of(keys.filter((k) => !ASKED_ALONE.includes(k)));
  // Turned on together, Agent Chrome is how they use Chrome: one question.
  if (patch.chrome === true && !now.chrome && patch.agentChrome === true && !now.agentChrome && each.length === 2) {
    each.splice(0, 2, wideningFor({ chrome: true, agentChrome: true }, now, local)!);
  }
  const alone = of(keys.filter((k) => ASKED_ALONE.includes(k)));
  if (each.length <= 1) return [...each, ...alone];
  const what = each.map(
    (w) =>
      "• " +
      w.message
        .replace(/^Let your agents /, "")
        .replace(/^Turn on /, "turn on ")
        .replace(/\?$/, ""),
  );
  return [{ message: "Let your agents use this Mac?", detail: `They'll be able to:\n${what.join("\n")}` }, ...alone];
}

/** An agent's name as a dialog shows it: the page chose it, so it's short, with its id beside it. */
export function agentLabel(name: unknown, id: string): { name: string; id: string } {
  const n = typeof name === "string" ? visibleLine(name).text.trim() : "";
  return { name: n ? `“${n.length > 40 ? n.slice(0, 39) + "…" : n}”` : "this agent", id: visibleLine(id).text.slice(0, 64) };
}

function wideningFor(patch: SettingsPatch, now: MacSwitches, local: boolean): Widening | null {
  const w = wideningWhenAsking(patch, now, local);
  if (!w) return null;
  const { message, detail, asks, after } = w;
  // With asking off, what the text says about being asked isn't so.
  return { message, detail: [detail, asks && (now.askFirst ? asks : NOT_ASKED), after].filter(Boolean).join(" ") };
}

const NOT_ASKED = "“Ask before agents act” is off, so none of it asks you first.";

/** `asks`: what still asks the owner. `after`: whatever follows that. */
function wideningWhenAsking(patch: SettingsPatch, now: MacSwitches, local: boolean): (Widening & { asks?: string; after?: string }) | null {
  if (patch.askFirst === false && now.askFirst) {
    return {
      message: "Let your agents act on this Mac without asking?",
      detail:
        "Nothing will ask you first: Terminal commands, clicks and typing, changing files, and sending email and texts as you. An agent can be misled by something it reads, like a web page or an email. Your other switches still decide what they can use, and Activity shows what they did.",
    };
  }
  if (patch.changeFiles === true && !now.changeFiles) {
    return { message: "Let your agents change files on this Mac?", detail: "They can save, move and trash files in your shared folders.", asks: "You still approve each change here." };
  }
  if (patch.readFiles === true && !now.readFiles) {
    return { message: "Let your agents read files on this Mac?", detail: "They can list, read and search files in your shared folders without asking." + (local ? ` ${TO_PROVIDER}` : "") };
  }
  if (patch.chrome === true && !now.chrome) {
    const which = patch.agentChrome === true ? "They get a separate Chrome window that starts with a copy of your logins." : "They can browse with your signed-in Chrome.";
    const asks = local ? "Clicks and typing ask you first." : "Clicks and typing ask you first, except from agents that run on this Mac.";
    return { message: "Let your agents use Chrome on this Mac?", detail: which, asks, ...(local ? { after: TO_PROVIDER } : {}) };
  }
  if (patch.screen === true && !now.screen) {
    return {
      message: "Let your agents see and control your screen?",
      detail: "They can take screenshots of your screen without asking, click, type and open apps.",
      asks: "Every click, keystroke and app they open asks you here first.",
    };
  }
  if (patch.macApps === true && !now.macApps) {
    return {
      message: "Let your agents use Mail, Calendar, Contacts, Notes and Reminders?",
      detail: "They can read your email, calendar, contacts, notes and reminders without asking, draft and send email, and add events, reminders and notes.",
      asks: "Drafting, sending and adding ask you here first.",
    };
  }
  if (patch.messages === true && !now.messages) {
    return {
      message: "Let your agents read and send your text messages?",
      detail:
        `Your agents can read your iMessage and SMS conversations without asking, and what they read goes to ${local ? "the AI provider you chose" : "the cloud"} to answer you. ` +
        "Texts are other people's words: an agent could be misled by one.",
      asks: "Every message sent asks you here first and shows exactly who gets it.",
    };
  }
  if (patch.code === true && !now.code) {
    return {
      message: "Let your agents use Claude Code on this Mac?",
      detail:
        "Your agents can start your own Claude Code in a shared folder to write and change code there, on your Claude account. It edits files in that folder by itself.",
      asks: "Starting it asks you, and so does each command it wants to run unless you choose Always allow for that command.",
    };
  }
  if (patch.terminal === true && !now.terminal) {
    return {
      message: "Let your agents run commands in Terminal on this Mac?",
      detail:
        "They can run commands in your shell, as you: whatever you can run, a command can." +
        (local ? "" : " On the Local plan, the Terminal tab in Azaris also opens your shell on this Mac."),
      asks: "Each command asks you here first and shows it whole.",
    };
  }
  if (patch.remoteApprovals === true && !now.remoteApprovals) {
    return {
      message: "Approve your agents' actions from your phone and browser?",
      detail: "Requests to change files, click, type or send also show in the agent's chat, and an answer there counts as yours. Anyone signed in to your Azaris account could approve.",
    };
  }
  if (patch.everydayChrome === true && !now.everydayChrome) {
    return {
      message: "Let the agents on this Mac browse in your own Chrome?",
      detail:
        "They work in the Azaris tab group of the Chrome you use, signed in as you, and act there without asking first. Chrome shows its debugging bar while they do. Turn it off any time to go back to Agent Chrome.",
    };
  }
  if (patch.agentChrome === true && !now.agentChrome) {
    return { message: "Turn on Agent Chrome?", detail: "A separate Chrome window for your agents, starting with a copy of your logins." };
  }
  if (patch.paused === false && now.paused) {
    return { message: "Resume your agents on this Mac?", detail: "They can use this Mac again with the access you've set." };
  }
  return null;
}

/** The only patch keys the web may send. */
export function cleanPatch(raw: unknown, accepts?: readonly (keyof SettingsPatch)[]): SettingsPatch | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: SettingsPatch = {};
  for (const k of ["readFiles", "changeFiles", "chrome", "agentChrome", "everydayChrome", "screen", "macApps", "messages", "code", "terminal", "remoteApprovals", "askFirst", "paused", "launchAtLogin"] as const) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "boolean" && (!accepts || accepts.includes(k))) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : null;
}
