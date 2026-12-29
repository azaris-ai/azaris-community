// @vitest-environment jsdom
// With keyboard shortcuts on, a dialog holds keyboard focus while it is up:
// focus moves in, Tab goes round inside, and closing hands it back (the
// composer after the ⌘K palette).
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Dialog, DialogContent } from "@/app/_components/ui/dialog";

const flags = vi.hoisted(() => ({ shortcuts: true }));
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isFeatureEnabled: (flag: Parameters<typeof actual.isFeatureEnabled>[0]) =>
      flag === "keyboardShortcuts" ? flags.shortcuts : actual.isFeatureEnabled(flag),
  };
});

let container: HTMLDivElement;
let root: Root;
let setOpen: (open: boolean) => void = () => {};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  flags.shortcuts = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function Host() {
  const [open, set] = useState(false);
  setOpen = set;
  return (
    <>
      <textarea aria-label="composer" />
      <Dialog open={open} onOpenChange={set}>
        <DialogContent>
          <button type="button">first</button>
          <button type="button">last</button>
        </DialogContent>
      </Dialog>
    </>
  );
}

const byText = (t: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === t)!;
const composer = () => container.querySelector("textarea")!;

async function tab(shiftKey = false) {
  const ev = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(ev);
  });
  return ev.defaultPrevented;
}

it("moves focus in, keeps Tab inside, and gives focus back on close", async () => {
  await act(async () => root.render(<Host />));
  composer().focus();
  await act(async () => setOpen(true));
  expect(document.activeElement?.getAttribute("role")).toBe("dialog");

  byText("last").focus();
  expect(await tab()).toBe(true);
  expect(document.activeElement).toBe(byText("first"));
  expect(await tab(true)).toBe(true);
  expect(document.activeElement).toBe(byText("last"));
  // In the middle, Tab is the browser's own.
  byText("first").focus();
  expect(await tab()).toBe(false);

  await act(async () => setOpen(false));
  expect(document.activeElement).toBe(composer());
});

it("with shortcuts off, leaves focus alone", async () => {
  flags.shortcuts = false;
  await act(async () => root.render(<Host />));
  composer().focus();
  await act(async () => setOpen(true));
  expect(document.activeElement).toBe(composer());
});
