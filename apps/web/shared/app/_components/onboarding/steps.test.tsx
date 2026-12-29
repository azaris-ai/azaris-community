// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { AiStep, type AiKey } from "./ai-step";
import { NameStep } from "./name-step";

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

const button = (name: string) => [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
const click = (el: HTMLElement) => act(async () => el.click());

it("shows a failed key only under the company it was for", async () => {
  const key = (id: string, name: string): AiKey => ({ id, name, mark: null, placeholder: "", hint: null });
  const started: string[] = [];
  let answer: (wrong: string | null) => void = () => {};
  act(() =>
    root.render(
      <AiStep
        name="Fern"
        face={null}
        plans={[{ id: "chatgpt", name: "ChatGPT", line: "", mark: null }]}
        keys={[key("anthropic", "Claude"), key("xai", "xAI")]}
        onPlan={() => {}}
        onKey={() => new Promise((done) => void (answer = done))}
        onKeyStart={(id) => started.push(id)}
      />,
    ),
  );
  await click(button("Use an API key"));
  const field = box.querySelector("input")!;
  act(() => field.focus());
  expect(started).toEqual(["anthropic"]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "sk-ant-x");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("Connect"));
  // Nothing else can be chosen until the answer is in.
  expect(button("xAI").disabled).toBe(true);
  expect(button("Sign in to it instead").disabled).toBe(true);
  await act(async () => answer("Anthropic refused this key."));
  expect(box.textContent).toContain("Anthropic refused this key.");
  act(() => button("xAI").focus());
  await click(button("xAI"));
  expect(box.textContent).not.toContain("Anthropic refused this key.");
  expect(started).toEqual(["anthropic", "xai"]);
});

it("says when somebody brings an agent over, and when they change their mind", async () => {
  const said: boolean[] = [];
  act(() =>
    root.render(
      <NameStep initialName="Fern" face={() => null} onCreate={() => {}} importLine="Have one?" onImporting={(yes) => said.push(yes)} />,
    ),
  );
  await click(button("Bring it over"));
  await click(button("Start fresh instead"));
  expect(said).toEqual([true, false]);
});

it("leaves a plan's error behind with the plans", async () => {
  act(() =>
    root.render(
      <AiStep
        name="Fern"
        face={null}
        plans={[{ id: "chatgpt", name: "ChatGPT", line: "", mark: null }]}
        keys={[{ id: "xai", name: "xAI", mark: null, placeholder: "", hint: null }]}
        error="ChatGPT said no."
        onPlan={() => {}}
        onKey={async () => null}
      />,
    ),
  );
  expect(box.textContent).toContain("ChatGPT said no.");
  await click(button("Use an API key"));
  expect(box.textContent).not.toContain("ChatGPT said no.");
});
