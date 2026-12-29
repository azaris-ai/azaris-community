// @vitest-environment jsdom
// Escape closes the dialog on top, and only that one. Hosts pass inline
// onOpenChange handlers, so a host re-render (a sidebar poll) hands the
// dialog a new setOpen; that must not move it back to the top of the stack.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Dialog, DialogContent } from "@/app/_components/ui/dialog";

let container: HTMLDivElement;
let root: Root;
let rerenderHost: () => void = () => {};

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

// A host dialog with a card dialog inside it, both with inline handlers,
// plus a counter that re-renders the host without touching either.
function Nested() {
  const [outer, setOuter] = useState(true);
  const [inner, setInner] = useState(true);
  const [, setTick] = useState(0);
  rerenderHost = () => setTick((t) => t + 1);
  return (
    <Dialog open={outer} onOpenChange={(next) => setOuter(next)}>
      <DialogContent>
        <p>outer</p>
        <Dialog open={inner} onOpenChange={(next) => setInner(next)}>
          <DialogContent>
            <p>inner</p>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}

const dialogs = () => [...container.querySelectorAll("[role=dialog]")].map((d) => d.textContent?.trim());

async function press(init: KeyboardEventInit = {}) {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }));
  });
}

describe("Escape and stacked dialogs", () => {
  it("closes the inner dialog first, then the outer", async () => {
    await act(async () => root.render(<Nested />));
    expect(dialogs()).toEqual(["outerinner", "inner"]);
    await press();
    expect(dialogs()).toEqual(["outer"]);
    await press();
    expect(dialogs()).toEqual([]);
  });

  it("still closes the inner one after the host re-rendered", async () => {
    await act(async () => root.render(<Nested />));
    await act(async () => rerenderHost());
    await act(async () => rerenderHost());
    await press();
    expect(dialogs()).toEqual(["outer"]);
  });

  it("ignores Escape that cancels an IME composition", async () => {
    await act(async () => root.render(<Nested />));
    await press({ isComposing: true });
    expect(dialogs()).toEqual(["outerinner", "inner"]);
  });
});
