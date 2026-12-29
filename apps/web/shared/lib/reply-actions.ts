// The actions a reply's links stand for: the sentence
// reads as plain words, and one row of buttons sits under the reply, one
// per destination: "Connect Instagram" for a card, "Open browser",
// "Open Review" and the like for a panel. markdown.tsx renders an action
// link's words as text; chat-content draws the row (reply-actions.tsx).

import { appLink, type AppLink, type PanelName } from "@/lib/app-links";

export type ReplyAction = {
  /** Deduplicates: one button per panel and card. */
  key: string;
  href: string;
  panel: PanelName;
  card?: string;
};

// A plain link to one of these tabs is an action too: "your drafts are in
// Review" gets the Open Review button like ?panel=review does.
const TAB_PANELS: Record<string, PanelName> = {
  "/app/review": "review",
  "/app/documents": "documents",
  "/app/cron": "routine",
  "/app/memories": "memories",
  "/app/files": "files",
  "/app/settings/agent": "settings",
};

/** The action a classified link stands for, or null for one that stays a link. */
export function linkAction(link: AppLink | null): ReplyAction | null {
  if (!link) return null;
  if (link.kind === "panel") {
    return { key: `${link.panel}:${link.card ?? ""}`, href: link.href, panel: link.panel, card: link.card };
  }
  const panel = TAB_PANELS[link.href.split(/[?#]/)[0]];
  return panel ? { key: `${panel}:`, href: link.href, panel } : null;
}

const MD_LINK = /\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const BARE_URL = /https?:\/\/[^\s<>()[\]]+/g;

/** A reply's actions in the order its links come, one per destination.
 * Code is left alone, as the renderer leaves it unlinked. */
export function replyActions(text: string, origin: string): ReplyAction[] {
  const prose = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => " ".repeat(m.length)).replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length));
  const found: Array<{ at: number; href: string }> = [];
  for (const m of prose.matchAll(MD_LINK)) found.push({ at: m.index ?? 0, href: m[1] });
  // Bare URLs, outside the markdown links just read (autolinked on screen).
  const rest = prose.replace(MD_LINK, (m) => " ".repeat(m.length));
  for (const m of rest.matchAll(BARE_URL)) found.push({ at: m.index ?? 0, href: m[0].replace(/[.,;:!?'"]+$/, "") });
  found.sort((a, b) => a.at - b.at);
  const seen = new Set<string>();
  const out: ReplyAction[] = [];
  for (const { href } of found) {
    const action = linkAction(appLink(href, origin));
    if (action && !seen.has(action.key)) {
      seen.add(action.key);
      out.push(action);
    }
  }
  return out;
}

const OWN_LINE_LINK = /^[ \t]*(?:\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|<?(https?:\/\/[^\s<>]+?)>?)[ \t]*[.!]?[ \t]*$/;

/** The prose without the lines that hold nothing but an action's link:
 * that line is its button now, and its words would only repeat it. Code
 * fences are left alone. */
export function stripActionLines(text: string, origin: string): string {
  if (!text.includes("http") && !text.includes("/app") && !text.includes("/c/")) return text;
  let fence = false;
  const kept: string[] = [];
  let dropped = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = fence ? null : line.match(OWN_LINE_LINK);
    const href = m ? m[1] ?? m[2] : null;
    if (href && linkAction(appLink(href, origin))) {
      dropped = true;
      continue;
    }
    kept.push(line);
  }
  return dropped ? kept.join("\n").replace(/\n{3,}/g, "\n\n").trim() : text;
}
