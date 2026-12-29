"use client";

import { useEffect, useState } from "react";

/**
 * The level the waveform and orb pulse to while the agent speaks. Simulated:
 * the audio is played through MediaSource or the PCM player, not analysed,
 * and a real analyser node is not worth a second audio graph for chrome.
 */
export function useSpokenLevel(state: "talking" | "idle"): number {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (state !== "talking") {
      setLevel(0);
      return;
    }
    let raf = 0;
    const tick = () => {
      const t = Date.now() / 1000;
      const v = 0.3 + Math.abs(Math.sin(t * 3) * 0.3 + Math.sin(t * 7) * 0.2 + Math.sin(t * 11) * 0.15);
      setLevel(Math.min(1, v));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state]);
  return level;
}
