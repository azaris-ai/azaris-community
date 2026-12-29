// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { Menu, MenuItem } from "./menu";
import { OverlaysOnBody } from "./overlay-host";

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

function Keys({ onAdd }: { onAdd: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} onClick={() => setOpen(!open)}>
        Add a key
      </button>
      <Menu open={open} onOpenChange={setOpen} anchorRef={anchor}>
        {["Claude", "xAI", "OpenRouter"].map((key) => (
          <MenuItem
            key={key}
            onSelect={() => {
              setOpen(false);
              onAdd(key);
            }}
          >
            {key}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

const focused = () => document.activeElement?.textContent;
const press = (key: string) =>
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
function open() {
  const trigger = box.querySelector("button")!;
  act(() => {
    trigger.focus();
    trigger.click();
  });
}

it("can be used from the keyboard where menus are drawn on the body", () => {
  const added: string[] = [];
  act(() =>
    root.render(
      <OverlaysOnBody.Provider value>
        <Keys onAdd={(key) => added.push(key)} />
      </OverlaysOnBody.Provider>,
    ),
  );
  open();
  expect(focused()).toBe("Claude");
  press("ArrowDown");
  expect(focused()).toBe("xAI");
  press("End");
  expect(focused()).toBe("OpenRouter");
  press("ArrowDown");
  expect(focused()).toBe("Claude");
  press("ArrowUp");
  expect(focused()).toBe("OpenRouter");
  act(() => (document.activeElement as HTMLElement).click());
  expect(added).toEqual(["OpenRouter"]);
  // Not on the trigger, which may be behind a dialog by now.
  expect(document.activeElement).toBe(document.body);

  for (const key of ["Escape", "Tab"]) {
    open();
    press(key);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(focused()).toBe("Add a key");
  }
});

it("leaves the focus alone where the menu follows its trigger", () => {
  act(() => root.render(<Keys onAdd={() => {}} />));
  open();
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(focused()).toBe("Add a key");
});
