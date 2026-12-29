// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Clock, Mic } from "lucide-react";

import { Dialog, DialogContent } from "@/app/_components/ui/dialog";
import { SettingsSection } from "./section";
import { useSectionHash } from "./section-rail";
import { SettingsFrame } from "./settings-frame";

let root: Root;
let box: HTMLDivElement;
const mounted = vi.fn();

function Draft() {
  useState(mounted);
  return (
    <SettingsSection title="Voices">
      <input aria-label="Draft" />
    </SettingsSection>
  );
}

function Page() {
  const [section, setSection] = useSectionHash(["clock", "voices"], "clock");
  return (
    <SettingsFrame
      avatar={null}
      name="Atlas"
      suffix=" settings"
      status="Running"
      prefix="t"
      label="Sections"
      section={section}
      onSection={setSection}
      sections={[
        {
          id: "clock",
          label: "Clock",
          icon: Clock,
          blurb: "The time",
          content: (
            <Dialog open>
              <DialogContent>Sure?</DialogContent>
            </Dialog>
          ),
        },
        { id: "voices", label: "Voices", icon: Mic, blurb: "Who speaks", lazy: true, content: <Draft /> },
      ]}
    />
  );
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(null, "", "/settings");
  mounted.mockClear();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

const panel = (id: string) => document.getElementById(`t-panel-${id}`)!;

it("shows one section, names it in the address, and keeps what was typed in it", () => {
  act(() => root.render(<Page />));
  expect(panel("clock").hidden).toBe(false);
  expect(mounted).not.toHaveBeenCalled();

  const tabs = box.querySelector<HTMLElement>("[role=tablist]")!;
  act(() => void tabs.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })));
  expect(window.location.hash).toBe("#voices");
  expect(panel("clock").hidden).toBe(true);
  // The page says the title, so the card doesn't repeat it.
  expect(panel("voices").querySelectorAll("h2")).toHaveLength(1);
  box.querySelector<HTMLInputElement>("[aria-label=Draft]")!.value = "half";

  act(() => void tabs.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
  expect(panel("voices").hidden).toBe(true);
  expect(box.querySelector<HTMLInputElement>("[aria-label=Draft]")!.value).toBe("half");
});

it("opens on the section the address names", () => {
  window.history.replaceState(null, "", "/settings#voices");
  act(() => root.render(<Page />));
  expect(panel("voices").hidden).toBe(false);
});

it("draws a dialog outside the page, which would hold it in some browsers", () => {
  act(() => root.render(<Page />));
  const dialog = document.querySelector("[role=dialog]")!;
  expect(box.contains(dialog)).toBe(false);
  expect(dialog.closest(".tw")).not.toBeNull();
});
