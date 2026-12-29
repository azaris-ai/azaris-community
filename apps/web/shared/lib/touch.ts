/** An iPhone, or an Android phone rather than a tablet. */
export function isPhoneBrowser(userAgent: string | undefined | null): boolean {
  return /iPhone|iPod|Android.+Mobile/i.test(userAgent ?? "");
}

/**
 * A phone, where the keyboard's return key starts a new line and the chat
 * sends from its button, a send puts the keyboard away, and holding a
 * message opens its menu. Tablets and desks keep Enter-to-send, the caret
 * and the browser's own selection. Decided from the user agent
 * (isPhoneBrowser), not the pointer or the width: an iPad's pointer is
 * coarse too and often has a keyboard attached, and a phone turned
 * sideways is wider than any width rule would allow. Read at the moment
 * it matters; false where there is no navigator (a server render).
 */
export function phoneBrowser(): boolean {
  return typeof navigator !== "undefined" && isPhoneBrowser(navigator.userAgent);
}
