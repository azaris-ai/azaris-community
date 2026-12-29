// Approval text for browser writes: the site origin, the element's
// role + accessible name, and the typed text (masked for password fields).
// "Always" is scoped to (agent, "browser", origin) and never offered when
// typing into a password field, or for a key pressed in one.

import { hostOf, type DescribeResult } from "../shared/browser";
import { ToolError } from "../access/protocol";
import type { ToolApprovalOutcome, ToolApprovalRequest } from "../access/toolContext";

export const PASSWORD_MASK = "••••";
const NAME_CAP = 80;
/** The most one call may type, in bytes: all of it is shown to the owner first, and their phone gets no more than 20,000. */
export const MAX_TYPE = 19_900;

function clip(s: string, cap: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > cap ? one.slice(0, cap - 1) + "…" : one;
}

const ROLE_LABELS: Record<string, string> = {
  button: "Button",
  link: "Link",
  textbox: "Text field",
  searchbox: "Search field",
  combobox: "Dropdown",
  PopUpButton: "Dropdown",
  checkbox: "Checkbox",
  radio: "Radio button",
  menuitem: "Menu item",
  menuitemcheckbox: "Menu item",
  menuitemradio: "Menu item",
  tab: "Tab",
  option: "Option",
  slider: "Slider",
  switch: "Switch",
  spinbutton: "Number field",
  treeitem: "Tree item",
};

export function roleLabel(role: string): string {
  if (!role) return "Element";
  return ROLE_LABELS[role] ?? role.charAt(0).toUpperCase() + role.slice(1);
}

/** `<role> “<name>”`, or `<role>` when unnamed. */
export function elementLabel(info: Pick<DescribeResult, "role" | "name" | "isPassword">): string {
  const label = info.isPassword ? "Password field" : roleLabel(info.role);
  const name = clip(info.name, NAME_CAP);
  return name ? `${label} “${name}”` : label;
}

export function buildApproval(tool: string, info: Omit<DescribeResult, "pin">, args: Record<string, unknown>): ToolApprovalRequest {
  const origin = info.origin;
  const always = { class: "browser" as const, scope: origin, label: `on ${hostOf(origin)}` };
  switch (tool) {
    case "local_browser_click":
      return { action: "Click on a web page", summary: `${origin} — ${elementLabel(info)}`, always };
    case "local_browser_type": {
      const text = typeof args.text === "string" ? args.text : "";
      const submit = args.submit === true;
      const shown = info.isPassword ? PASSWORD_MASK : text;
      const req: ToolApprovalRequest = {
        action: submit ? "Type and submit on a web page" : "Type on a web page",
        summary: `${origin} — ${elementLabel(info)}`,
        detail: submit ? `${shown}\n(then press Enter)` : shown,
      };
      // Password fields always ask.
      if (!info.isPassword) req.always = always;
      return req;
    }
    case "local_browser_press": {
      const key = typeof args.key === "string" ? args.key : "";
      const where = info.role || info.name ? ` in ${elementLabel(info)}` : "";
      // One character of a password at a time is still typing it.
      const shown = info.isPassword && [...key.trim()].length === 1 ? PASSWORD_MASK : clip(key, 40);
      const req: ToolApprovalRequest = { action: `Press ${shown} on a web page`, summary: `${origin} — key “${shown}”${where}` };
      if (!info.isPassword) req.always = always;
      return req;
    }
    case "local_browser_select": {
      const value = typeof args.value === "string" ? args.value : "";
      return { action: "Choose an option on a web page", summary: `${origin} — ${elementLabel(info)}`, detail: `Choose “${value}”`, always };
    }
    default:
      throw new ToolError("internal", `No approval text for ${tool}.`);
  }
}

/**
 * Opening or reading a page on this Mac or its network. "Always" for clicks
 * there covers it, but isn't offered here: it would let clicks through too.
 */
export function buildLocalPageApproval(origin: string, reading: boolean): ToolApprovalRequest {
  return {
    action: reading ? "Read a page on your network" : "Open a page on your network",
    summary: origin,
    detail: "This page is on this Mac or your home or office network, not the internet. The agent will be able to read it.",
    always: { class: "browser", scope: origin, label: `on ${hostOf(origin)}`, offer: false },
  };
}

const VERBS: Record<string, string> = {
  local_browser_click: "a click",
  local_browser_type: "typing",
  local_browser_press: "a key press",
  local_browser_select: "choosing an option",
};

/** Throws the refusal for anything but "allow". */
export function enforceOutcome(outcome: ToolApprovalOutcome, tool: string, origin: string): void {
  if (outcome === "allow") return;
  if (outcome === "timeout") throw new ToolError("timeout", "The owner didn't answer the approval on their Mac within 2 minutes.");
  throw new ToolError("denied", `The owner declined ${VERBS[tool] ?? tool} on ${origin || "this page"}.`);
}
