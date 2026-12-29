"use client";

import { useSyncExternalStore } from "react";

// The viewer's Reduce Motion setting (macOS and iOS Reduce Motion, Windows
// "Show animations in Windows" off, Android "Remove animations"), live: a
// change while the page is open reaches every reader at once. False where
// there is no matchMedia (the server render, jsdom), so the first paint is
// the animated one and a reduce-motion viewer's settles on hydration.

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function mediaQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(REDUCED_MOTION_QUERY);
}

export function prefersReducedMotion(): boolean {
  return mediaQuery()?.matches === true;
}

export function subscribeReducedMotion(onChange: () => void): () => void {
  const list = mediaQuery();
  if (!list) return () => undefined;
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);
}
