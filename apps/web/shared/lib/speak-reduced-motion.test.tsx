// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePrefersReducedMotion } from "@/app/_hooks/use-prefers-reduced-motion";
import { stillWaveform } from "@/app/app/azaris/azaris-hud";
import { AzarisOrb, orbStillPose, type AzarisState } from "@/app/app/azaris/azaris-orb";
import { AzarisSurface } from "@/app/app/azaris/azaris-surface";

let root: Root;
let container: HTMLDivElement;

// A matchMedia whose Reduce Motion answer the test flips, firing "change"
// the way the browser does when the setting changes under an open page.
function stubReducedMotion(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    get matches() {
      return media === "(prefers-reduced-motion: reduce)" && matches;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: boolean) => {
    matches = next;
    for (const listener of listeners) listener();
  };
}

// jsdom has no 2D canvas: a context that records what the orb draws.
function stubCanvas() {
  const calls: { name: string; args: unknown[] }[] = [];
  const target: Record<string | symbol, unknown> = {};
  const ctx = new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      return (...args: unknown[]) => {
        calls.push({ name: String(prop), args });
        return prop === "createRadialGradient" ? { addColorStop() {} } : undefined;
      };
    },
    set(t, prop, value) {
      t[prop] = value;
      return true;
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  return calls;
}

beforeEach(() => {
  // As in speak-cockpit.test.tsx: nothing ticks unless a test advances it.
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

let reduced: boolean;
function Probe() {
  reduced = usePrefersReducedMotion();
  return null;
}

it("follows the Reduce Motion setting, including a change while the page is open", async () => {
  const setReduced = stubReducedMotion(true);
  await act(async () => root.render(React.createElement(Probe)));
  expect(reduced).toBe(true);
  await act(async () => setReduced(false));
  expect(reduced).toBe(false);
  await act(async () => setReduced(true));
  expect(reduced).toBe(true);
});

it("reads as motion allowed where there is no matchMedia", async () => {
  vi.stubGlobal("matchMedia", undefined);
  await act(async () => root.render(React.createElement(Probe)));
  expect(reduced).toBe(false);
});

it("each orb state holds a pose of its own when nothing moves", () => {
  const idle = orbStillPose("idle");
  const thinking = orbStillPose("thinking");
  const talking = orbStillPose("talking");
  // Idle is the bare sphere; the agent at work lights a core, brightest and
  // fullest while it talks.
  expect(idle.coreBoost).toBe(0);
  expect(thinking.coreBoost).toBeGreaterThan(idle.coreBoost);
  expect(talking.coreBoost).toBeGreaterThan(thinking.coreBoost);
  expect(talking.scale).toBeGreaterThan(thinking.scale);
  expect(thinking.scale).toBeGreaterThan(idle.scale);
});

it("the still waveform is a fixed shape that still tells the states apart", () => {
  const mean = (state: AzarisState) => stillWaveform(state).reduce((a, b) => a + b, 0) / 40;
  expect(stillWaveform("talking")).toEqual(stillWaveform("talking"));
  expect(stillWaveform("idle")).toHaveLength(40);
  expect(mean("idle")).toBeLessThan(mean("thinking"));
  expect(mean("thinking")).toBeLessThan(mean("talking"));
});

it("under Reduce Motion the orb draws once per state and never animates", async () => {
  stubReducedMotion(true);
  const calls = stubCanvas();
  const frames = vi.spyOn(window, "requestAnimationFrame");
  const orb = (state: AzarisState) =>
    act(async () => root.render(React.createElement(AzarisOrb, { state, size: 200, particleCount: 40 })));
  const paints = () => calls.filter((c) => c.name === "clearRect").length;
  // The talking pose adds the core: a second radial gradient from the centre.
  const coreDrawn = (from: number) => calls.slice(from).some((c) => c.name === "createRadialGradient" && c.args[2] === 0);

  await orb("idle");
  const idlePaints = paints();
  expect(idlePaints).toBeGreaterThan(0);
  expect(coreDrawn(0)).toBe(false);

  let mark = calls.length;
  await orb("talking");
  expect(paints()).toBeGreaterThan(idlePaints);
  expect(coreDrawn(mark)).toBe(true);

  // Time passing changes nothing on a still orb.
  mark = calls.length;
  await act(async () => vi.advanceTimersByTime(2000));
  expect(calls.length).toBe(mark);
  expect(frames).not.toHaveBeenCalled();
});

it("with motion allowed the orb runs its animation loop", async () => {
  stubReducedMotion(false);
  stubCanvas();
  const frames = vi.spyOn(window, "requestAnimationFrame");
  await act(async () => root.render(React.createElement(AzarisOrb, { state: "idle", size: 200, particleCount: 40 })));
  expect(frames).toHaveBeenCalled();
});

function renderSurface(state: AzarisState = "idle") {
  return act(async () =>
    root.render(
      React.createElement(AzarisSurface, {
        agentName: "Azaris",
        state,
        audioLevel: 0,
        readouts: [],
        children: React.createElement("div", null, "the transcript"),
      }),
    ),
  );
}

// Every inline animation and transition the HUD pieces set.
function motionStyles(): string[] {
  const found: string[] = [];
  for (const el of container.querySelectorAll<HTMLElement | SVGElement>("*")) {
    const { animation, transition } = el.style;
    if (animation) found.push(animation);
    if (transition) found.push(transition);
  }
  return found;
}

it("with motion allowed the HUD's rings and badge animate", async () => {
  stubReducedMotion(false);
  stubCanvas();
  await renderSurface("talking");
  const styles = motionStyles().join(" | ");
  for (const name of ["azaris-rotate", "azaris-pulse"]) {
    expect(styles).toContain(name);
  }
});

it("under Reduce Motion the HUD holds still but its clock keeps ticking", async () => {
  stubReducedMotion(true);
  stubCanvas();
  const frames = vi.spyOn(window, "requestAnimationFrame");
  await renderSurface();
  // No keyframe animation left on any piece.
  expect(motionStyles().filter((s) => /azaris-/.test(s))).toEqual([]);

  // The clock still ticks.
  const time = () => /\d\d:\d\d:\d\d/.exec(container.textContent ?? "")?.[0];
  const before = time();
  expect(before).toBeTruthy();
  vi.setSystemTime(Date.now() + 5000);
  await act(async () => vi.advanceTimersByTime(400));
  expect(time()).not.toBe(before);

  // ...and nothing on the idle stage asks for animation frames: not the
  // orb, not the waveform.
  expect(frames).not.toHaveBeenCalled();
});
