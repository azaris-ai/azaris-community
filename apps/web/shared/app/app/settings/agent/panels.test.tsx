// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SpeakChoices } from "@/lib/speak-choices";
import { AppAccessRow } from "./apps-panel";
import { ProfilePanel, type ProfileAgent, type ProfileChange } from "./profile-panel";
import { VoicePanel } from "./voice-panel";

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

async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (name: string) => [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
const click = (el: HTMLElement) => act(async () => el.click());

it("lets a second word to listen for be typed on a line of its own", async () => {
  function Voice() {
    const [value, setValue] = useState<SpeakChoices>({
      language: "en",
      voice: "",
      replies: "quick",
      progress: "brief",
      thinking: "auto",
      words: ["Acme"],
    });
    return (
      <VoicePanel
        value={value}
        onChange={(next) => setValue({ ...value, ...next })}
        languages={[]}
        voices={[]}
        busy={false}
        onSave={() => {}}
        voicesHref="/settings#voices"
      />
    );
  }
  act(() => root.render(<Voice />));
  const words = box.querySelector("textarea")!;
  await type(words, "Acme\n");
  expect(words.value).toBe("Acme\n");
});

const fern: ProfileAgent = { id: "fern", name: "Fern", label: "Research", color: "green" };

it("saves only what is new, and has nothing to save until something is", async () => {
  const saved: ProfileChange[] = [];
  const save = async (change: ProfileChange) => void saved.push(change);
  act(() => root.render(<ProfilePanel agent={fern} isMain={false} onSave={save} onClearJob={async () => {}} />));
  expect(button("Save").disabled).toBe(true);
  // An emoji that was not chosen yet is no new look.
  await click(button("Emoji"));
  expect(button("Save").disabled).toBe(true);

  await type(box.querySelector("input:not([type=file])")!, " Maple ");
  await click(button("Save"));
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ name: "Maple", label: "Research", changed: { name: true, look: false }, avatar: { mode: "bot", color: "green" } });
});

it("asks the product about a new name first", async () => {
  const save = vi.fn(async () => {});
  const guard = {
    checking: false,
    check: vi.fn(async () => false),
    reset: () => {},
    notice: (_: string, anyway: () => void) => (
      <button type="button" onClick={anyway}>
        Use it anyway
      </button>
    ),
  };
  act(() => root.render(<ProfilePanel agent={fern} isMain guard={guard} onSave={save} onClearJob={async () => {}} />));
  await type(box.querySelector("input:not([type=file])")!, "Maple");
  await click(button("Save"));
  expect(guard.check).toHaveBeenCalledWith("Maple");
  expect(save).not.toHaveBeenCalled();
  await click(button("Use it anyway"));
  expect(save).toHaveBeenCalledOnce();
});

it("says an app was switched only once it was", async () => {
  const row = (ok: boolean, error = "") => (
    <ul>
      <AppAccessRow icon={null} name="GitHub" agentName="Fern" on error={error} onChange={async () => ok} />
    </ul>
  );
  act(() => root.render(row(false, "Try again.")));
  await click(box.querySelector<HTMLElement>("[role=switch]")!);
  expect(box.querySelector("[role=alert]")?.textContent).toBe("Try again.");
  act(() => root.render(row(true)));
  await click(box.querySelector<HTMLElement>("[role=switch]")!);
  expect(box.querySelector("[role=status]")?.textContent).toBe("Switched off for Fern.");
});

it("keeps a picture chosen while another one is being saved", async () => {
  URL.createObjectURL = () => "blob:picture";
  URL.revokeObjectURL = () => {};
  const saved: ProfileChange[] = [];
  let finish = () => {};
  const save = (change: ProfileChange) => {
    saved.push(change);
    return new Promise<void>((done) => void (finish = done));
  };
  act(() => root.render(<ProfilePanel agent={fern} isMain={false} onSave={save} onClearJob={async () => {}} />));
  await click(button("Image"));
  const choose = async (name: string) => {
    const field = box.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(field, "files", { configurable: true, value: [new File(["x"], name, { type: "image/png" })] });
    await act(async () => void field.dispatchEvent(new Event("change", { bubbles: true })));
  };
  await choose("first.png");
  await click(button("Save"));
  expect(saved[0].avatar.file?.name).toBe("first.png");
  await choose("second.png");
  await act(async () => finish());
  await click(button("Save"));
  expect(saved[1].avatar.file?.name).toBe("second.png");
});

it("keeps the avatar tab somebody opened when other news about the agent comes in", async () => {
  const show = (agent: ProfileAgent) =>
    act(() => root.render(<ProfilePanel agent={agent} isMain={false} onSave={async () => {}} onClearJob={async () => {}} />));
  const tabs = () => [...box.querySelectorAll('[aria-pressed="true"],[aria-checked="true"],[aria-selected="true"]')].map((t) => t.textContent);
  show(fern);
  const bot = tabs();
  await click(button("Emoji"));
  const emoji = tabs();
  expect(emoji).not.toEqual(bot);
  show({ ...fern });
  expect(tabs()).toEqual(emoji);
});
