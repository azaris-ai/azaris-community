import { describe, expect, it } from "vitest";
import { parseGoalArgs, parseGoalMarker, stripGoalMarker } from "./goal-marker";

describe("goal args", () => {
  it("reads an optional turn cap", () => {
    expect(parseGoalArgs("40 turns: edit all the clips")).toEqual({ text: "edit all the clips", turns: 40 });
    expect(parseGoalArgs("1 turn finish it")).toEqual({ text: "finish it", turns: 1 });
    expect(parseGoalArgs("500 turns go")).toEqual({ text: "go", turns: 100 });
    expect(parseGoalArgs("5 thumbnails for the launch")).toEqual({ text: "5 thumbnails for the launch", turns: 0 });
    expect(parseGoalArgs("edit the clips")).toEqual({ text: "edit the clips", turns: 0 });
  });
});

describe("goal marker", () => {
  it("reads the marker off the last line", () => {
    expect(parseGoalMarker("Cut 3 is up.\n\nGOAL: continue\n")).toEqual({ marker: "continue", detail: "" });
    expect(parseGoalMarker("Done.\n**GOAL: done**")).toEqual({ marker: "done", detail: "" });
    expect(parseGoalMarker("Stuck.\nGOAL: blocked: I need your Frame.io login.")).toEqual({
      marker: "blocked",
      detail: "I need your Frame.io login",
    });
    expect(parseGoalMarker("GOAL: continue\nmore text")).toBeNull();
    expect(parseGoalMarker("GOAL: continued")).toBeNull();
    expect(parseGoalMarker("Our GOAL: done by Friday")).toBeNull();
  });

  it("strips only a marker line", () => {
    expect(stripGoalMarker("Cut 3 is up.\n\nGOAL: continue\n")).toBe("Cut 3 is up.");
    expect(stripGoalMarker("Set a goal: ship it.")).toBe("Set a goal: ship it.");
    expect(stripGoalMarker("No marker")).toBe("No marker");
    expect(stripGoalMarker("Here.\nGOAL: done\nMEDIA:/opt/data/a.mp4\n")).toBe("Here.\nMEDIA:/opt/data/a.mp4");
    expect(parseGoalMarker("Here.\nMEDIA:/opt/data/a.mp4\nGOAL: continue")?.marker).toBe("continue");
  });
});
