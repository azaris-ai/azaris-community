import { describe, expect, it } from "vitest";

import { draftChannelLabel } from "./routine-draft";

describe("draftChannelLabel", () => {
  it("names the channel, or this page", () => {
    expect(draftChannelLabel("imessage")).toBe("iMessage");
    expect(draftChannelLabel("")).toBe("Here, on the Routines page");
    expect(draftChannelLabel("azaris")).toBe("Here, on the Routines page");
  });
});
