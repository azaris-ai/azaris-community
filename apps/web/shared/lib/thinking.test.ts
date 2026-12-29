import { describe, expect, it } from "vitest";

import { splitThought, thoughtMarkdown } from "./thinking";

describe("thoughtMarkdown", () => {
  it("puts a glued headline on its own paragraph", () => {
    expect(thoughtMarkdown("**Inspecting payment link**I've confirmed the invoice.")).toBe(
      "**Inspecting payment link**\n\nI've confirmed the invoice.",
    );
    expect(thoughtMarkdown("Checking the amount first.**Preparing the draft**Now the draft.")).toBe(
      "Checking the amount first.\n\n**Preparing the draft**\n\nNow the draft.",
    );
  });
  it("leaves inline bold and already-separated headlines alone", () => {
    const inline = "It charges **$5,000 today plus two more**, totaling **$15,000**.";
    expect(thoughtMarkdown(inline)).toBe(inline);
    const separated = "**Planning**\n\nBody text.";
    expect(thoughtMarkdown(separated)).toBe(separated);
  });
});

describe("splitThought", () => {
  it("makes the headline the title and the rest the body", () => {
    expect(splitThought("**Adding eight items**\n\nI'll move the old demo emails to Trash.")).toEqual({
      title: "Adding eight items",
      body: "I'll move the old demo emails to Trash.",
    });
    // Glued parts still split, and later headlines stay in the body.
    expect(splitThought("**Planning**Body one.**Inspecting the link**Body two.")).toEqual({
      title: "Planning",
      body: "Body one.\n\n**Inspecting the link**\n\nBody two.",
    });
  });
  it("puts an untitled thought on the title row with nothing to fold", () => {
    expect(splitThought("I found the exact 20 self-sent samples.\nChecking the label tool.")).toEqual({
      title: "I found the exact 20 self-sent samples. Checking the label tool.",
      body: "",
    });
    expect(splitThought("")).toEqual({ title: "", body: "" });
  });
});
