// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setEnabled } from "../../src/app/preferences";
import { AzarisSurface } from "@/app/app/azaris/azaris-surface";
import {
  PhoneCockpit,
  phoneDrawerHeight,
  phoneOrbLayout,
  sessionTail,
} from "@/app/app/azaris/phone-cockpit";
import {
  DESKTOP_COCKPIT_MIN_WIDTH,
  isSpeakPath,
  speakCockpitLayout,
  useSpeakCockpitLayout,
} from "@/app/app/azaris/use-immersive-speak";
import { VoiceBar } from "@/app/app/azaris/voice-bar";
import { SPEAK_BLUE, speakPalette } from "@/lib/speak-palette";

let root: Root;
let container: HTMLDivElement;
let storage: Map<string, string>;

function setWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
}

// The cockpit animates even at rest: the waveform sets state every animation
// frame and the clock every 100 ms. An async act() returns only once React's queue is empty, so
// against real clocks it raced them: under CPU load (a full parallel vitest
// run) each flush outlasted the next tick and the queue never emptied. The clocks
// are faked, so nothing ticks unless a test advances it; setImmediate stays
// real, since act() waits on it.
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  storage = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  });
  setWidth(1440);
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

let layout: ReturnType<typeof useSpeakCockpitLayout>;
function Probe() {
  layout = useSpeakCockpitLayout();
  return null;
}

function renderSurface(onExit?: () => void, bar?: React.ReactNode) {
  return act(async () =>
    root.render(
      React.createElement(AzarisSurface, {
        agentName: "Azaris",
        state: "idle" as const,
        audioLevel: 0,
        readouts: [{ label: "PATH", value: "FAST" }, { label: "LAST REPLY", value: "3.8S" }],
        onExit,
        bar,
        children: React.createElement("div", { "data-testid": "conversation" }, "the transcript"),
      }),
    ),
  );
}

function pressEscape(target: EventTarget = window) {
  return act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

it("the desktop cockpit from 1024 px, the phone's below it", () => {
  expect(DESKTOP_COCKPIT_MIN_WIDTH).toBe(1024);
  expect(speakCockpitLayout(1440)).toBe("desktop");
  expect(speakCockpitLayout(1024)).toBe("desktop");
  expect(speakCockpitLayout(1023)).toBe("phone");
  expect(speakCockpitLayout(820)).toBe("phone");
  expect(speakCockpitLayout(390)).toBe("phone");
});

it("a narrow window gets the phone cockpit, and widening brings the desktop stage back", async () => {
  setWidth(DESKTOP_COCKPIT_MIN_WIDTH - 1);
  await act(async () => root.render(React.createElement(Probe)));
  expect(layout).toBe("phone");
  await act(async () => {
    setWidth(DESKTOP_COCKPIT_MIN_WIDTH + 200);
    window.dispatchEvent(new Event("resize"));
  });
  expect(layout).toBe("desktop");
  await act(async () => {
    setWidth(390);
    window.dispatchEvent(new Event("resize"));
  });
  expect(layout).toBe("phone");
});

it("the phone's orb takes nearly the screen's width, and gives way to the drawer", () => {
  // An iPhone's band with the drawer closed: the ring runs nearly edge to
  // edge, with the readouts over it and the waveform under it.
  expect(phoneOrbLayout(390, 640)).toEqual({ mode: "full", ring: 382 });
  // A short band: the height decides, leaving room for the furniture.
  expect(phoneOrbLayout(390, 450)).toEqual({ mode: "full", ring: 336 });
  // Never past the desktop's largest ring.
  expect(phoneOrbLayout(1000, 1200).ring).toBe(640);
  // The drawer open: too short for the readouts, the ring stands alone.
  expect(phoneOrbLayout(390, 230)).toEqual({ mode: "alone", ring: 206 });
  // The drawer over a raised keyboard: nothing.
  expect(phoneOrbLayout(390, 100)).toEqual({ mode: "none", ring: 0 });
});

it("the phone's open drawer leaves the orb a band, or takes it all over a keyboard", () => {
  expect(phoneDrawerHeight(760)).toBe(532);
  expect(phoneDrawerHeight(400)).toBe(394);
});

it("the phone shows only the session code's last group", () => {
  expect(sessionTail("")).toBe("NEW");
  expect(sessionTail("abcd-1234-7e4a-99f2-01cd")).toBe("01CD");
});

it("only the Speak route takes the screen over", () => {
  // The frame hides its agent list, header and tabs on exactly this path;
  // Chat and every other tab keep the ordinary chrome.
  expect(isSpeakPath("/app/azaris")).toBe(true);
  expect(isSpeakPath("/app/azaris/")).toBe(true);
  expect(isSpeakPath("/app/chat/abc")).toBe(false);
  expect(isSpeakPath("/app/azaris-mode")).toBe(false);
  expect(isSpeakPath(null)).toBe(false);
});

it("the cockpit wraps the real conversation and reports the session", async () => {
  await renderSurface();
  // The conversation is inside the HUD, not replaced by it.
  expect(container.querySelector('[data-testid="conversation"]')?.textContent).toBe("the transcript");
  // The chat components inherit HUD colours through the scope.
  expect(container.querySelector(".azaris-scope")).not.toBeNull();
  expect(container.textContent).toContain("AZARIS");
  // The left rail reports the call's own facts.
  expect(container.textContent).toContain("LAST REPLY");
  expect(container.textContent).toContain("3.8S");
  // No plain-layout toggle inside Speak: the way out is Chat, and only a
  // caller that offers it gets the control.
  expect(container.querySelector('button[aria-label="Back to Chat"]')).toBeNull();
});

// The readings the design came with: numbers and claims nothing measured.
const INVENTED = /SIPHONING|VOICE PRINT|BIOMETRIC|OBJECTIVE|SECURE|ONLINE|VITALS|NEURAL|THERMAL|THROUGHPUT|TELEMETRY|DIAGNOSTICS|PROX|TRK|kHz|[TR]X ·|LINK · \d|PACKET|NODES/;

it("neither cockpit shows a reading nobody took", async () => {
  await renderSurface();
  expect(container.textContent).toContain("STANDBY");
  expect(container.textContent).not.toMatch(INVENTED);
  mockBox(390, 700);
  await renderPhone({ voiceStatus: "listening" });
  expect(container.querySelector('[data-testid="phone-readouts"]')).not.toBeNull();
  expect(container.textContent).not.toMatch(INVENTED);
});

it("the console is a drawer: closed by default, the strip always up, the toggle pins it open", async () => {
  await renderSurface(undefined, React.createElement("div", { "data-testid": "bar" }, "voice link"));
  // The voice link strip is always visible; the conversation is mounted
  // (scroll position, attachments and cards survive) but closed.
  expect(container.querySelector('[data-testid="bar"]')).not.toBeNull();
  expect(container.querySelector('[data-console-open]')?.getAttribute("data-console-open")).toBe("false");
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Show the conversation"]');
  expect(toggle?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => toggle?.click());
  expect(container.querySelector('[data-console-open]')?.getAttribute("data-console-open")).toBe("true");
  const hide = container.querySelector<HTMLButtonElement>('button[aria-label="Hide the conversation"]');
  expect(hide?.getAttribute("aria-expanded")).toBe("true");
  await act(async () => hide?.click());
  expect(container.querySelector('[data-console-open]')?.getAttribute("data-console-open")).toBe("false");
});

it("EXIT and Esc leave the cockpit for Chat", async () => {
  const onExit = vi.fn();
  await renderSurface(onExit);
  const exit = container.querySelector<HTMLButtonElement>('button[aria-label="Back to Chat"]');
  expect(exit).not.toBeNull();
  expect(exit?.textContent).toContain("Exit");
  await act(async () => exit?.click());
  expect(onExit).toHaveBeenCalledTimes(1);

  await pressEscape();
  expect(onExit).toHaveBeenCalledTimes(2);
});

it("Esc defers to a text field, a menu or a dialog that is using it", async () => {
  const onExit = vi.fn();
  await renderSurface(onExit);

  // Typing in the composer: Esc closes its command menu, not the cockpit.
  const textarea = document.createElement("textarea");
  container.append(textarea);
  await pressEscape(textarea);
  expect(onExit).not.toHaveBeenCalled();
  textarea.remove();

  // An open menu unwinds on Esc by itself; the cockpit stays.
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  document.body.append(menu);
  await pressEscape();
  expect(onExit).not.toHaveBeenCalled();
  menu.remove();

  // A dialog likewise.
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  await pressEscape();
  expect(onExit).not.toHaveBeenCalled();
  dialog.remove();

  // A handler that already claimed the key (preventDefault) wins too.
  await act(async () => {
    const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    ev.preventDefault();
    window.dispatchEvent(ev);
  });
  expect(onExit).not.toHaveBeenCalled();

  // With nothing else listening, Esc leaves.
  await pressEscape();
  expect(onExit).toHaveBeenCalledTimes(1);
});

it("ships the keyframes every HUD animation names", async () => {
  // Without them the rings and the badge pulse freeze in place with no error
  // anywhere.
  // vitest runs from apps/web.
  const css = await readFile("shared/app/app/azaris/azaris.css", "utf8");
  for (const name of ["azaris-rotate", "azaris-pulse"]) {
    expect(css).toContain(`@keyframes ${name}`);
  }
});

// jsdom lays nothing out: the stage measures as a phone's, and the strip
// (the element holding the voice link) as the stacked strip's height.
function mockBox(width: number, height: number, strip = 112) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const h = this.firstElementChild?.getAttribute("data-testid") === "bar" ? strip : height;
    return { width, height: h, top: 0, left: 0, right: width, bottom: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
}

function renderPhone(props: { onOrbTap?: () => void; onExit?: () => void; voiceStatus?: "off" | "listening" } = {}) {
  return act(async () =>
    root.render(
      React.createElement(PhoneCockpit, {
        agentName: "Azaris",
        state: "idle" as const,
        audioLevel: 0,
        readouts: [
          { label: "PATH", value: "FAST" },
          { label: "INPUT", value: "DEEPGRAM" },
          { label: "WAIT", value: "1.2S" },
          { label: "TURNS", value: "4" },
          { label: "LAST REPLY", value: "3.8S" },
        ],
        sessionId: "abcd-1234-7e4a-99f2-01cd",
        ...props,
        bar: React.createElement("div", { "data-testid": "bar" }, "voice link"),
        children: React.createElement("div", { "data-testid": "conversation" }, "the transcript"),
      }),
    ),
  );
}

it("the phone cockpit: header, readouts under it, the orb, and the strip", async () => {
  mockBox(390, 700);
  const onOrbTap = vi.fn();
  const onExit = vi.fn();
  await renderPhone({ onOrbTap, onExit, voiceStatus: "listening" });
  expect(container.querySelector(".azaris-scope[data-phone-cockpit]")).not.toBeNull();
  expect(container.textContent).toContain("AZARIS");
  expect(container.textContent).toContain("SPEAK · THIS CONVERSATION, OUT LOUD");
  // The badge is the voice link's own status.
  expect(container.textContent).toContain("LISTENING");
  // The readouts band: the real facts, and the session's last group.
  const band = container.querySelector('[data-testid="phone-readouts"]')?.textContent ?? "";
  for (const fact of ["PATH · FAST", "INPUT · DEEPGRAM", "WAIT · 1.2S", "TURNS · 4", "LAST REPLY · 3.8S", "SESSION · 01CD"]) {
    expect(band).toContain(fact);
  }
  expect(container.querySelector('[data-testid="bar"]')).not.toBeNull();
  // A tap on the orb toggles the voice link.
  const orb = container.querySelector<HTMLElement>('[data-testid="phone-orb"]');
  expect(orb).not.toBeNull();
  await act(async () => orb?.click());
  expect(onOrbTap).toHaveBeenCalledTimes(1);
  // EXIT, without the Esc hint, and Esc too.
  const exit = container.querySelector<HTMLButtonElement>('button[aria-label="Back to Chat"]');
  expect(exit?.textContent).toBe("Exit");
  await act(async () => exit?.click());
  await pressEscape();
  expect(onExit).toHaveBeenCalledTimes(2);
});

it("the phone's drawer opens from its toggle alone, and shrinks the orb instead of covering it", async () => {
  mockBox(390, 700);
  await renderPhone();
  const cockpit = container.querySelector("[data-console-open]");
  expect(cockpit?.getAttribute("data-console-open")).toBe("false");
  const orbSize = () => container.querySelector<HTMLElement>('[data-testid="phone-orb"]')?.style.width;
  const closed = orbSize();
  expect(closed).toBeTruthy();
  // No hover-to-open on a phone: the console ignores the pointer.
  await act(async () => {
    cockpit?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  });
  expect(cockpit?.getAttribute("data-console-open")).toBe("false");
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Show the conversation"]')?.click());
  expect(cockpit?.getAttribute("data-console-open")).toBe("true");
  expect(container.querySelector('[data-testid="conversation"]')).not.toBeNull();
  // The orb is still there, smaller, and the readouts gave up their room.
  expect(parseInt(orbSize() ?? "0")).toBeLessThan(parseInt(closed ?? "0"));
  expect(container.querySelector('[data-testid="phone-readouts"]')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Hide the conversation"]')?.click());
  expect(cockpit?.getAttribute("data-console-open")).toBe("false");
  expect(orbSize()).toBe(closed);
});

async function renderCompactBar(status: "off" | "listening", interim = "") {
  const calls = { start: vi.fn(), stop: vi.fn(), finish: vi.fn() };
  await act(async () =>
    root.render(
      React.createElement(VoiceBar, {
        supported: true,
        status,
        interim,
        userText: "",
        error: null,
        onStart: calls.start,
        onStop: calls.stop,
        onFinishSpeaking: calls.finish,
        turnWaitMs: 1200,
        orb: false,
        compact: true,
      }),
    ),
  );
  return calls;
}

it("the phone's voice link: Start alone at rest, Finished speaking then Stop while listening", async () => {
  const idle = await renderCompactBar("off");
  let buttons = [...container.querySelectorAll("button")].map((b) => b.textContent);
  expect(buttons).toEqual(["Start"]);
  // Nothing said at rest: the orb keeps the room.
  expect(container.textContent).not.toContain("Press Start and speak");
  container.querySelector<HTMLButtonElement>('button[aria-label="Start voice"]')?.click();
  expect(idle.start).toHaveBeenCalledTimes(1);

  const listening = await renderCompactBar("listening", "turn on the lights");
  buttons = [...container.querySelectorAll("button")].map((b) => b.textContent);
  expect(buttons).toEqual(["Finished speaking", "Stop"]);
  expect(container.textContent).toContain("turn on the lights");
  const [finish, stop] = container.querySelectorAll("button");
  finish.click();
  stop.click();
  expect(listening.finish).toHaveBeenCalledTimes(1);
  expect(listening.stop).toHaveBeenCalledTimes(1);
});

it("connecting, every voice link layout keeps Stop, invites no speech and shows no old words", async () => {
  const layouts = [
    { orb: true, compact: false },
    { orb: false, compact: false },
    { orb: false, compact: true },
  ];
  for (const layout of layouts) {
    const stop = vi.fn();
    await act(async () =>
      root.render(
        React.createElement(VoiceBar, {
          supported: true,
          status: "connecting",
          interim: "",
          // The last turn's words, still set when a link reconnects.
          userText: "what's on my calendar",
          error: null,
          onStart: vi.fn(),
          onStop: stop,
          onFinishSpeaking: vi.fn(),
          turnWaitMs: 1200,
          ...layout,
        }),
      ),
    );
    const text = container.textContent ?? "";
    expect(text).toMatch(/connecting/i);
    expect(text).not.toMatch(/listening|processing|thinking/i);
    expect(text).not.toContain("Say something");
    expect(text).not.toContain("Replies 1.2s after you pause");
    expect(text).not.toContain("what's on my calendar");
    const buttons = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).toEqual(["Stop"]);
    container.querySelector<HTMLButtonElement>('button[aria-label="Stop voice"]')?.click();
    expect(stop).toHaveBeenCalledTimes(1);
  }
});

// ─── Agent colours ───

it("Speak's blue stays exactly as it was for blue agents and unknown colours", () => {
  for (const raw of [undefined, "", "blue", "letter:blue", "not-a-colour"]) {
    expect(speakPalette(raw)).toBe(SPEAK_BLUE);
  }
  expect(SPEAK_BLUE).toEqual({
    orb: { core: "#aee6ff", mid: "#4cc3ff", deep: "#00a8ff", accent: "#ffffff", amber: "#ffb347" },
    hex: "#4cc3ff",
    rgb: "76 195 255",
    ice: "#aee6ff",
    iceRgb: "174 230 255",
    alert: "#ffb347",
    alertRgb: "255 179 71",
    alertHot: "#ffd59a",
  });
});

it("amber stays the attention colour, except on warm agents where it would vanish", () => {
  for (const id of ["purple", "teal", "red", "black", "white"]) {
    expect(speakPalette(id).alert, id).toBe("#ffb347");
    expect(speakPalette(id).orb.amber, id).toBe("#ffb347");
  }
  for (const id of ["amber", "orange", "yellow"]) {
    expect(speakPalette(id), id).toMatchObject({ alert: "#4cc3ff", alertRgb: "76 195 255", alertHot: "#aee6ff" });
    expect(speakPalette(id).orb.amber, id).toBe("#4cc3ff");
  }
});

it("a tinted agent's palette comes from its avatar pair, and is one object per colour", () => {
  const teal = speakPalette("teal");
  expect(teal.hex).toBe("#2dd4bf");
  expect(teal.rgb).toBe("45 212 191");
  expect(teal.orb).toMatchObject({ mid: "#2dd4bf", deep: "#0d9488", core: teal.ice, amber: "#ffb347" });
  // Halfway to white.
  expect(teal.ice).toBe("#96eadf");
  // The letter face is the same colour; the orb never restarts on a re-render.
  expect(speakPalette("letter:teal")).toBe(teal);
  // Black would be a hole on Speak's black: it's silver.
  expect(speakPalette("black").hex).toBe("#cbd5e1");
});

function renderTinted(component: "desktop" | "phone", color: string) {
  return act(async () =>
    root.render(
      React.createElement(component === "desktop" ? AzarisSurface : PhoneCockpit, {
        agentName: "Edith",
        color,
        state: "idle" as const,
        audioLevel: 0,
        readouts: [],
        children: React.createElement("div", null, "the transcript"),
      }),
    ),
  );
}

function hudVar(name: string): string {
  return container.querySelector<HTMLElement>(".azaris-scope")?.style.getPropertyValue(name) ?? "";
}

it("the cockpits stay blue for a coloured agent until Agent colours is turned on", async () => {
  mockBox(1440, 900);
  await renderTinted("desktop", "purple");
  expect(hudVar("--hud")).toBe("#4cc3ff");
  expect(hudVar("--hud-rgb")).toBe("76 195 255");

  // Turned on in Settings (another tab, or this one): the open cockpit follows.
  await act(async () => void setEnabled("agent-colors", true));
  expect(hudVar("--hud")).toBe("#c084fc");
  expect(hudVar("--hud-rgb")).toBe("192 132 252");

  // A blue agent is Speak's blue either way.
  await renderTinted("desktop", "");
  expect(hudVar("--hud")).toBe("#4cc3ff");

  await act(async () => void setEnabled("agent-colors", false));
  await renderTinted("desktop", "purple");
  expect(hudVar("--hud")).toBe("#4cc3ff");
});

it("the phone cockpit wears the agent's colour too", async () => {
  mockBox(390, 700);
  setEnabled("agent-colors", true);
  await renderTinted("phone", "yellow");
  expect(hudVar("--hud")).toBe("#facc15");
  // EXIT, Stop and the ring swap to blue so they stand out from the yellow.
  expect(hudVar("--hud-alert")).toBe("#4cc3ff");
  expect(hudVar("--hud-ice")).toBe(speakPalette("yellow").ice);
});

it("no live HUD file or the scope's theme hard-codes the blue any more", async () => {
  // Every frame colour reads --hud/--hud-rgb, so one tinted root recolours
  // the lot; a stray literal would stay blue on a purple agent.
  for (const file of ["azaris-hud.tsx", "azaris-surface.tsx", "phone-cockpit.tsx", "voice-bar.tsx"]) {
    const src = await readFile(`shared/app/app/azaris/${file}`, "utf8");
    expect(src, file).not.toMatch(/rgba\(\s*76,\s*195,\s*255|rgba\(\s*174,\s*230,\s*255|rgba\(\s*255,\s*179,\s*71|"#4cc3ff"|"#aee6ff"|"#ffb347"|"#ffd59a"/);
    // SVG paint attributes don't resolve var() everywhere: paint goes via style.
    expect(src, file).not.toMatch(/\s(?:stroke|fill|stopColor)=\{(?:HUD_|color\})/);
  }
  const css = await readFile("shared/app/app/azaris/azaris.css", "utf8");
  const scope = css.slice(css.indexOf(".azaris-scope {"), css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .azaris-scope"));
  expect(scope).toContain("--hud-rgb: 76 195 255;");
  expect(scope).not.toMatch(/rgba\(76, 195, 255|#4cc3ff;\s*\n\s*--primary-foreground/);
});
