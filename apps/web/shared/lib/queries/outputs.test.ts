import { describe, expect, it } from "vitest";

import { formatBytes, outputKind, outputLabel, outputPreviewable } from "./outputs";

describe("outputKind", () => {
  it("classifies by extension, case-insensitively", () => {
    expect(outputKind("chart.PNG")).toBe("image");
    expect(outputKind("q3-summary.pdf")).toBe("pdf");
    expect(outputKind("notes.md")).toBe("text");
    expect(outputKind("data.csv")).toBe("text");
    expect(outputKind("book.xlsx")).toBe("sheet");
    expect(outputKind("deck.pptx")).toBe("slides");
    expect(outputKind("letter.docx")).toBe("doc");
    expect(outputKind("call.m4a")).toBe("audio");
    expect(outputKind("demo.webm")).toBe("video");
    expect(outputKind("export.MOV")).toBe("video");
    expect(outputKind("bundle.zip")).toBe("archive");
    expect(outputKind("mystery")).toBe("file");
  });
  it("images, PDFs, text, sound, video, spreadsheets and Word files open in the viewer", () => {
    expect(outputPreviewable("image")).toBe(true);
    expect(outputPreviewable("pdf")).toBe(true);
    expect(outputPreviewable("text")).toBe(true);
    expect(outputPreviewable("video")).toBe(true);
    expect(outputPreviewable("audio")).toBe(true);
    expect(outputPreviewable("doc")).toBe(true);
    expect(outputPreviewable("sheet")).toBe(true);
    expect(outputPreviewable("slides")).toBe(false);
    expect(outputPreviewable("archive")).toBe(false);
  });
  it("labels by extension", () => {
    expect(outputLabel("a.pdf")).toBe("PDF");
    expect(outputLabel("noext")).toBe("FILE");
  });
});

describe("formatBytes", () => {
  it("picks a unit and trims precision", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2_048)).toBe("2.0 KB");
    expect(formatBytes(240 * 1024)).toBe("240 KB");
    expect(formatBytes(1.25 * 1024 * 1024)).toBe("1.3 MB");
    expect(formatBytes(24 * 1024 * 1024)).toBe("24 MB");
    expect(formatBytes(-1)).toBe("");
  });
});

describe("outputPreviewable", () => {
  it("previews small text but downloads text past the viewer's limit", () => {
    expect(outputPreviewable("text", 1024)).toBe(true);
    expect(outputPreviewable("text", 6 * 1024 * 1024)).toBe(false);
    expect(outputPreviewable("text")).toBe(true);
    expect(outputPreviewable("pdf", 900 * 1024 * 1024)).toBe(true);
    expect(outputPreviewable("video", 900 * 1024 * 1024)).toBe(true);
  });
  it("reads spreadsheets and Word files in the page up to 10 MB", () => {
    expect(outputPreviewable("sheet", 10 * 1024 * 1024)).toBe(true);
    expect(outputPreviewable("sheet", 10 * 1024 * 1024 + 1)).toBe(false);
    expect(outputPreviewable("doc", 300 * 1024)).toBe(true);
    expect(outputPreviewable("doc", 25 * 1024 * 1024)).toBe(false);
  });
});
