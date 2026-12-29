// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWakeLock } from "@/app/app/azaris/use-wake-lock";

let root: Root;
let container: HTMLDivElement;
let visibility: DocumentVisibilityState;

// A screen wake lock the test can refuse, delay and drop the way a browser
// does (it releases the lock by itself whenever the page is hidden).
class FakeLock {
  released = false;
  release = vi.fn(async () => {
    this.released = true;
  });
}
let locks: FakeLock[];
let request: ReturnType<typeof vi.fn>;

function installWakeLock(impl?: () => Promise<FakeLock>) {
  request = vi.fn(
    impl ??
      (async () => {
        const lock = new FakeLock();
        locks.push(lock);
        return lock;
      }),
  );
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  locks = [];
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (navigator as { wakeLock?: unknown }).wakeLock;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Probe({ active }: { active: boolean }) {
  useWakeLock(active);
  return null;
}
const render = (active: boolean) => act(async () => root.render(React.createElement(Probe, { active })));

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

it("holds the screen awake while active and lets go when it is not", async () => {
  installWakeLock();
  await render(false);
  expect(request).not.toHaveBeenCalled();
  await render(true);
  expect(request).toHaveBeenCalledWith("screen");
  expect(locks).toHaveLength(1);
  await render(false);
  expect(locks[0].release).toHaveBeenCalledOnce();
});

it("asks again when the page is shown after the browser dropped the lock", async () => {
  installWakeLock();
  await render(true);
  await act(async () => {
    locks[0].released = true;
    setVisibility("hidden");
  });
  expect(request).toHaveBeenCalledOnce();
  await act(async () => setVisibility("visible"));
  expect(request).toHaveBeenCalledTimes(2);
  expect(locks).toHaveLength(2);
  // A lock still held is not asked for twice.
  await act(async () => setVisibility("visible"));
  expect(request).toHaveBeenCalledTimes(2);
});

it("a lock granted after voice went off is released at once", async () => {
  let grant!: (lock: FakeLock) => void;
  installWakeLock(() => new Promise<FakeLock>((resolve) => (grant = resolve)));
  await render(true);
  await render(false);
  const late = new FakeLock();
  await act(async () => grant(late));
  expect(late.release).toHaveBeenCalledOnce();
});

it("a browser without the API, or one that refuses, changes nothing", async () => {
  await render(true);
  await render(false);

  installWakeLock(async () => {
    throw new DOMException("Battery saver is on", "NotAllowedError");
  });
  await render(true);
  expect(request).toHaveBeenCalledOnce();
  // A refusal is not final: the next time the page is shown it asks again.
  await act(async () => { setVisibility("hidden"); setVisibility("visible"); });
  expect(request).toHaveBeenCalledTimes(2);

  installWakeLock(() => {
    throw new TypeError("wake lock unavailable");
  });
  await render(false);
  await render(true);
  expect(request).toHaveBeenCalledOnce();
});
