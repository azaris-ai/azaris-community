"use client";

import { useSyncExternalStore } from "react";

// Speak is the cockpit, and the cockpit is the whole screen: the frame drops
// its agent list, header and tabs for it, and the HUD's own EXIT (or Esc) is
// the way back to Chat, the same conversation one address over. What the
// window decides is which cockpit: the desktop stage needs width before its
// rails and orb read as anything but clutter, so a narrower window gets the
// phone's portrait cockpit (phone-cockpit.tsx).

/** At and above this width Speak is the desktop cockpit; below it, the phone's. */
export const DESKTOP_COCKPIT_MIN_WIDTH = 1024;

export type SpeakCockpitLayout = "desktop" | "phone";

export function speakCockpitLayout(width: number): SpeakCockpitLayout {
  return width >= DESKTOP_COCKPIT_MIN_WIDTH ? "desktop" : "phone";
}

/** The Speak route — the one page that takes the screen over. */
export const SPEAK_PATH = "/app/azaris";

export function isSpeakPath(pathname: string | null | undefined): boolean {
  return pathname === SPEAK_PATH || pathname?.startsWith(`${SPEAK_PATH}/`) === true;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

/** Which cockpit the window has room for, following resizes and rotation.
 * A client-side mount reads the width before its first paint, so a phone
 * never flashes the desktop stage. Null on the server and while hydrating,
 * which can't know the width: neither cockpit is drawn until it is. */
export function useSpeakCockpitLayout(): SpeakCockpitLayout | null {
  return useSyncExternalStore(
    subscribe,
    () => speakCockpitLayout(window.innerWidth),
    () => null,
  );
}
