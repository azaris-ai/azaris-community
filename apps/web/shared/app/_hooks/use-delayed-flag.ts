"use client";

import { useEffect, useRef, useState } from "react";

/** `on`, but only once it has stayed on for `ms`, and then kept for at least
 * `minShownMs` after `on` drops (off at once by default). A loading state
 * keyed off this never flashes for a load that finishes quickly: under a
 * third of a second reads as instant, and a placeholder that appears and
 * vanishes in that window only looks like flicker. The minimum stops the
 * same blink for a load that lands just after the placeholder appeared. */
export function useDelayedFlag(on: boolean, ms: number, minShownMs = 0): boolean {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);

  useEffect(() => {
    if (on) {
      if (shown) return;
      const timer = setTimeout(() => {
        shownAt.current = Date.now();
        setShown(true);
      }, ms);
      return () => clearTimeout(timer);
    }
    if (!shown) return;
    const left = shownAt.current + minShownMs - Date.now();
    if (left <= 0) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(false), left);
    return () => clearTimeout(timer);
  }, [on, shown, ms, minShownMs]);

  return shown && (on || minShownMs > 0);
}
