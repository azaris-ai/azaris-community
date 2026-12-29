import { describe, expect, it } from "vitest";
import {
  originalKind,
  originalLabel,
} from "./document-original";

describe("originalKind", () => {
  it("classifies the supported upload types", () => {
    expect(originalKind("report.pdf")).toBe("pdf");
    expect(originalKind("ads/brief.docx")).toBe("docx");
    expect(originalKind("notes.md")).toBe("markdown");
    expect(originalKind("notes.markdown")).toBe("markdown");
    expect(originalKind("a/b/readme.txt")).toBe("text");
    expect(originalKind("venmo/2020/venmo-statement-2020-09.csv")).toBe("csv");
  });

  it("is case-insensitive on the extension and null for anything else", () => {
    expect(originalKind("REPORT.PDF")).toBe("pdf");
    expect(originalKind("photo.png")).toBeNull();
    expect(originalKind("noext")).toBeNull();
  });
});

describe("originalLabel", () => {
  it("labels every kind", () => {
    expect(originalLabel("pdf")).toBe("PDF");
    expect(originalLabel("docx")).toBe("DOCX");
    expect(originalLabel("markdown")).toBe("MD");
    expect(originalLabel("text")).toBe("TXT");
    expect(originalLabel("csv")).toBe("CSV");
  });
});
