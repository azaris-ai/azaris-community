// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Telegram's "You need Telegram" step: the phone
// itself gets the store link, since it can't scan its own screen; an iPad,
// a touch screen but not a phone, keeps the QR for the owner's phone.

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: async () => ({ status: "pending", user_has_telegram: false, deep_link: "https://t.me/example_bot?start=x" }),
}));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  track: () => {},
}));

const { TelegramConnect } = await import("@/app/app/integrations/telegram-connect");

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

let root: Root;
let container: HTMLDivElement;

beforeAll(() => Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }));
beforeEach(() => {
  window.localStorage.clear();
  // Both are touch screens: the pointer can't tell them apart.
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("coarse"), media: query, addEventListener() {}, removeEventListener() {} }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderOn(userAgent: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  await act(async () => root.render(<TelegramConnect agentId="a1" agentName="Atlas" onPaired={() => {}} />));
  await act(async () => {});
}
const getTelegram = () =>
  [...container.querySelectorAll("a")].find((a) => a.textContent?.includes("Get Telegram"));
const qr = () => container.querySelector('[aria-label="QR code linking to the Telegram download page"]');

describe("You need Telegram", () => {
  it("gives a phone the store link in place of the QR", async () => {
    await renderOn(IPHONE);
    expect(container.textContent).toContain("You need Telegram");
    expect(getTelegram()?.getAttribute("href")).toBe("https://telegram.org/dl");
    expect(qr()).toBeNull();
  });

  it("keeps the QR on an iPad", async () => {
    await renderOn(IPAD);
    expect(container.textContent).toContain("You need Telegram");
    expect(qr()).not.toBeNull();
    expect(getTelegram()).toBeUndefined();
  });
});
