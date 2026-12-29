// macOS permissions the local tools need, as the owner meets them: what a
// refusal means (permissionForDenial), what to tell them (permissionCopy),
// and how often an agent's refusal may ask them again (shouldOffer). The
// window and dialogs that use this live in permissionGuide.ts.
import type { MacPermissionKind } from "../shared/ipc";

export interface PermissionCopy {
  /** The guide window's title. */
  title: string;
  /** What to do in the list that opens. */
  body: string;
  /** The System Settings list holds apps you can drag in (Full Disk Access, Screen Recording, Accessibility). */
  draggable: boolean;
  /** Sentence for the "set it up?" dialog after an agent was refused: "<agent> tried to …". */
  attempted: string;
  /** What it lets agents do, one line for the guide. */
  why: string;
  /** The guide's steps, in order. */
  steps: string[];
  /** macOS applies it only after the app restarts (Screen Recording, Full Disk Access). */
  restart: boolean;
}

const list = (app: string, name: string) =>
  `In System Settings → Privacy & Security → ${name}, turn on ${app}. If it isn't in the list, drag the icon below into it.`;
const automation = (app: string, appName: string) =>
  `Click OK in the macOS prompt. If there's none, go to System Settings → Privacy & Security → Automation → ${app} and turn on ${appName}.`;
const prompt = (app: string, name: string) => `Click Allow in the macOS prompt. If there's none, go to System Settings → Privacy & Security → ${name} and turn on ${app}.`;

const listSteps = (app: string, name: string) => [`System Settings is open at Privacy & Security → ${name}.`, `Turn on ${app}.`];
const promptSteps = (app: string, name: string) => ["Click Allow in the macOS prompt.", `No prompt? In System Settings → Privacy & Security → ${name}, turn on ${app}.`];
const automationSteps = (app: string, appName: string) => ["Click OK in the macOS prompt.", `No prompt? In System Settings → Privacy & Security → Automation → ${app}, turn on ${appName}.`];

/** `app`: the name System Settings lists this copy under, which is its .app's. */
export const permissionCopy = (app: string): Record<MacPermissionKind, PermissionCopy> => ({
  fullDiskAccess: {
    title: "Turn on Full Disk Access",
    body: list(app, "Full Disk Access"),
    draggable: true,
    attempted: "read your messages",
    why: "Lets your agents read your Messages history.",
    steps: listSteps(app, "Full Disk Access"),
    restart: true,
  },
  screenRecording: {
    title: "Turn on Screen Recording",
    body: list(app, "Screen & System Audio Recording"),
    draggable: true,
    attempted: "look at your screen",
    why: "Lets your agents take screenshots of your screen.",
    steps: listSteps(app, "Screen & System Audio Recording"),
    restart: true,
  },
  accessibility: {
    title: "Turn on Accessibility",
    body: list(app, "Accessibility"),
    draggable: true,
    attempted: "click or type on your screen",
    why: "Lets your agents click and type for you. Each click still asks you first.",
    steps: listSteps(app, "Accessibility"),
    restart: false,
  },
  calendar: { title: "Allow Calendar", body: prompt(app, "Calendars"), draggable: false, attempted: "read your calendar", why: "Lets your agents see your events and add ones you approve.", steps: promptSteps(app, "Calendars"), restart: false },
  reminders: { title: "Allow Reminders", body: prompt(app, "Reminders"), draggable: false, attempted: "read your reminders", why: "Lets your agents see your reminders and add ones you approve.", steps: promptSteps(app, "Reminders"), restart: false },
  contacts: { title: "Allow Contacts", body: prompt(app, "Contacts"), draggable: false, attempted: "look up your contacts", why: "Lets your agents look up people's emails and numbers.", steps: promptSteps(app, "Contacts"), restart: false },
  mail: { title: "Allow Mail", body: automation(app, "Mail"), draggable: false, attempted: "use Mail", why: "Lets your agents read and draft email, and send it when you approve.", steps: automationSteps(app, "Mail"), restart: false },
  notes: { title: "Allow Notes", body: automation(app, "Notes"), draggable: false, attempted: "use Notes", why: "Lets your agents find, read and create notes.", steps: automationSteps(app, "Notes"), restart: false },
  messages: { title: "Allow Messages", body: automation(app, "Messages"), draggable: false, attempted: "send a text", why: "Lets your agents send texts you approve.", steps: automationSteps(app, "Messages"), restart: false },
});

/**
 * The permission behind a tool's "denied" refusal, from the executors' and
 * the helper's own wording; null for anything else (the owner said no, a
 * path outside the shared folders, …).
 */
export function permissionForDenial(message: string): MacPermissionKind | null {
  if (/^Full Disk Access is off for Azaris\b/.test(message)) return "fullDiskAccess";
  if (/^Screen Recording is off for Azaris\b/.test(message)) return "screenRecording";
  if (/^Accessibility is off for Azaris\b/.test(message)) return "accessibility";
  const m = /^Azaris isn't allowed to (?:read|use|control) (the calendar|reminders|Contacts|Mail|Notes|Messages)\b/.exec(message);
  if (!m) return null;
  const what = m[1]!;
  return what === "the calendar" ? "calendar" : (what.toLowerCase() as MacPermissionKind);
}

/** An agent's refusals ask the owner at most once per permission per window. */
export const OFFER_EVERY_MS = 10 * 60_000;

export function shouldOffer(kind: MacPermissionKind, lastOffered: ReadonlyMap<MacPermissionKind, number>, now: number): boolean {
  const last = lastOffered.get(kind);
  return last === undefined || now - last >= OFFER_EVERY_MS;
}
