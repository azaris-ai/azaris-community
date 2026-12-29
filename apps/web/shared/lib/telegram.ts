// Telegram-specific validation shared by the onboarding wizard and the
// integrations page's channel card. No "use client" so both client
// components and any future server code can import it.

// BotFather tokens are `<bot id>:<secret>` — 8-10 digits, a colon, then a
// secret of EXACTLY 35 characters (letters, digits, _ or -). Enforcing the
// exact shape catches the classic paste accidents (the whole BotFather
// message, a trailing word, a truncated copy) before they become a
// configured-but-dead channel.
export const TELEGRAM_TOKEN_RE = /^\d{8,10}:[A-Za-z0-9_-]{35}$/;

// telegramTokenProblem returns tailored error copy for a non-matching
// paste, or null when the text is empty or a valid token.
export function telegramTokenProblem(raw: string): string | null {
  const t = raw.trim();
  if (!t || TELEGRAM_TOKEN_RE.test(t)) return null;
  const secret = t.split(":")[1] ?? "";
  if (t.length > 46 || secret.length > 35) {
    return "Too long for a bot token — it looks like extra text came along. Copy just the token from BotFather: digits, a colon, then exactly 35 characters.";
  }
  return "Incomplete bot token — it should be digits, a colon, then exactly 35 characters, like 8123456789:AAF…";
}

// Browser-local marker set when the user clicks "I have Telegram" in the
// connect wizard, so the download pane never asks again on this device. The
// pairing view says it for any device once an agent has a bot
// (user_has_telegram).
export const HAS_TELEGRAM_KEY = "azaris:has-telegram";

// hasTelegramMarked reads the marker. SSR-safe: the server (and a browser
// with storage blocked) reports false, i.e. ask.
export function hasTelegramMarked(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(HAS_TELEGRAM_KEY) === "1";
  } catch {
    return false;
  }
}

export function markHasTelegram(): void {
  try {
    window.localStorage.setItem(HAS_TELEGRAM_KEY, "1");
  } catch {
    // Private mode etc. — they'll be asked once more next time.
  }
}

// The allowlist (TELEGRAM_ALLOWED_USERS) is numeric Telegram user IDs, comma
// separated. The paired owner is always on it; the Telegram card edits only
// the other people, and these helpers keep the owner first and the list
// deduped. Everyone not on the list is ignored, in DMs and groups alike.
const TELEGRAM_USER_ID_RE = /^\d{3,32}$/;

// splitTelegramIds splits a pasted list on commas, whitespace or semicolons.
export function splitTelegramIds(raw: string): string[] {
  return raw.split(/[\s,;]+/).filter(Boolean);
}

// telegramIdsProblem returns error copy for the first entry that isn't a
// numeric user ID (an @username, a phone number), or null when all are.
export function telegramIdsProblem(raw: string): string | null {
  const bad = splitTelegramIds(raw).find((id) => !TELEGRAM_USER_ID_RE.test(id));
  if (!bad) return null;
  return `"${bad}" isn't a Telegram user ID. IDs are numbers only — each person can get theirs by messaging @userinfobot.`;
}

// telegramAllowlist joins the owner and the other people into the stored
// form: owner first, no duplicates. No owner (a bot connected before
// pairing existed) leaves the list as the people given.
export function telegramAllowlist(ownerId: string, others: string[]): string {
  return [...new Set([ownerId, ...others].filter(Boolean))].join(",");
}

// Group chat IDs for the card's "answer every message in these groups" list
// (TELEGRAM_FREE_RESPONSE_CHATS): a minus sign and digits, like
// -5260288274 (a group) or -1001234567890 (a supergroup).
const TELEGRAM_GROUP_ID_RE = /^-\d{5,20}$/;

// telegramGroupIdsProblem returns error copy for the first entry that isn't
// a group chat ID, or null when all are. A bare number is most likely a
// group ID with its minus sign lost, or a person's ID: say which list it
// belongs on.
export function telegramGroupIdsProblem(raw: string): string | null {
  const bad = splitTelegramIds(raw).find((id) => !TELEGRAM_GROUP_ID_RE.test(id));
  if (!bad) return null;
  if (/^\d+$/.test(bad)) {
    return `"${bad}" isn't a group chat ID. Group IDs start with a minus sign, like -1001234567890; a person's ID goes on the people list below.`;
  }
  return `"${bad}" isn't a group chat ID. It's a minus sign and digits, like -1001234567890.`;
}

// telegramGroupList dedupes a pasted list into the stored, comma-joined form.
export function telegramGroupList(raw: string): string {
  return [...new Set(splitTelegramIds(raw))].join(",");
}
