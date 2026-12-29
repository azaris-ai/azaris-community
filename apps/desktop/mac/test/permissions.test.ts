import { describe, expect, it } from "vitest";
import { ACCESSIBILITY_OFF, SCREEN_RECORDING_OFF } from "../src/executors/screen";
import { jxaError } from "../src/executors/jxa";
import { OFFER_EVERY_MS, permissionCopy, permissionForDenial, shouldOffer } from "../src/access/permissions";

// The name in System Settings is the .app's, whichever build this is.
const PERMISSION_COPY = permissionCopy("Azaris Preview");

describe("permissionForDenial", () => {
  it("knows every permission refusal the tools and the helper give", () => {
    expect(permissionForDenial("Full Disk Access is off for Azaris, so it can't read Messages. Ask the owner…")).toBe("fullDiskAccess");
    expect(permissionForDenial(SCREEN_RECORDING_OFF)).toBe("screenRecording");
    expect(permissionForDenial(ACCESSIBILITY_OFF)).toBe("accessibility");
    expect(permissionForDenial("Azaris isn't allowed to read the calendar. Ask the owner…")).toBe("calendar");
    expect(permissionForDenial("Azaris isn't allowed to read reminders. Ask the owner…")).toBe("reminders");
    expect(permissionForDenial("Azaris isn't allowed to read Contacts. Ask the owner…")).toBe("contacts");
    expect(permissionForDenial(jxaError("Not authorized to send Apple events to Mail. (-1743)", "Mail").message)).toBe("mail");
    expect(permissionForDenial(jxaError("(-1743)", "Notes").message)).toBe("notes");
    expect(permissionForDenial("Azaris isn't allowed to control Messages. Ask the owner…")).toBe("messages");
  });

  it("ignores refusals that aren't about macOS permissions", () => {
    for (const m of ["The owner declined on their Mac.", "~/Library is outside the folders you allowed.", "That's Azaris's own window; agents can't click or type in it."]) {
      expect(permissionForDenial(m), m).toBeNull();
    }
  });

  it("has copy for every permission; the Privacy lists you can drag into are marked", () => {
    for (const [kind, c] of Object.entries(PERMISSION_COPY)) {
      expect(c.title, kind).not.toBe("");
      expect(c.body, kind).toMatch(/Azaris Preview/);
    }
    expect(Object.entries(PERMISSION_COPY).filter(([, c]) => c.draggable).map(([k]) => k).sort()).toEqual(["accessibility", "fullDiskAccess", "screenRecording"]);
  });

  it("gives the guide a why, numbered steps, and a restart only where macOS needs one", () => {
    for (const [kind, c] of Object.entries(PERMISSION_COPY)) {
      expect(c.why, kind).toMatch(/^Lets your agents /);
      expect(c.steps.length, kind).toBeGreaterThanOrEqual(2);
      expect(c.steps.join(" "), kind).toMatch(/Azaris Preview/i);
    }
    expect(Object.entries(PERMISSION_COPY).filter(([, c]) => c.restart).map(([k]) => k).sort()).toEqual(["fullDiskAccess", "screenRecording"]);
  });
});

describe("shouldOffer", () => {
  it("asks once per permission per window", () => {
    const last = new Map([["fullDiskAccess" as const, 1000]]);
    expect(shouldOffer("fullDiskAccess", last, 1000 + OFFER_EVERY_MS - 1)).toBe(false);
    expect(shouldOffer("fullDiskAccess", last, 1000 + OFFER_EVERY_MS)).toBe(true);
    expect(shouldOffer("messages", last, 1001)).toBe(true);
  });
});
