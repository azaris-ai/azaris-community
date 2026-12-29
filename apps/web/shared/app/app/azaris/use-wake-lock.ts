"use client";

import { useEffect } from "react";

// Keeps the screen awake while `active`: a phone set down mid-conversation
// must not dim, lock and end the voice link while the agent is still
// answering. The browser drops a screen wake lock whenever the page is
// hidden, so it is asked for again when the page is shown. Browsers without
// the Screen Wake Lock API, and refusals (battery saver, a permissions
// policy, a page not shown yet), are ignored: the screen then sleeps on its
// usual timer, as it did before.
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let lock: WakeLockSentinel | null = null;
    let requesting = false;
    let done = false;

    const acquire = () => {
      const api = typeof navigator === "undefined" ? undefined : navigator.wakeLock;
      if (done || requesting || (lock && !lock.released) || !api || document.visibilityState !== "visible") return;
      requesting = true;
      let request: Promise<WakeLockSentinel>;
      try {
        request = api.request("screen");
      } catch {
        requesting = false;
        return;
      }
      request.then(
        (sentinel) => {
          requesting = false;
          // Voice went off while the request was out: let go at once.
          if (done) {
            void sentinel.release().catch(() => undefined);
            return;
          }
          lock = sentinel;
        },
        () => {
          requesting = false;
        },
      );
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") acquire();
    };

    acquire();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (lock && !lock.released) void lock.release().catch(() => undefined);
      lock = null;
    };
  }, [active]);
}
