// PDF → text with pdf.js (legacy build, runs in Node without a DOM). Every page,
// "--- page N ---" separators, stops once the byte budget is spent.

import { ToolError } from "../access/protocol";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let loading: Promise<PdfJs> | null = null;

function loadPdfJs(): Promise<PdfJs> {
  loading ??= (async () => {
    // Run the "worker" on the main thread: in Node pdf.js uses a fake worker,
    // and handing it the handler avoids a runtime import of pdf.worker.mjs
    // from disk (it's bundled instead).
    const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return import("pdfjs-dist/legacy/build/pdf.mjs");
  })();
  return loading;
}

export interface PdfText {
  text: string;
  pages: number;
  /** Pages actually extracted (fewer than `pages` when the budget ran out). */
  pagesRead: number;
  truncated: boolean;
}

interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
}

export async function extractPdfText(data: Uint8Array, maxBytes: number, signal?: AbortSignal): Promise<PdfText> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  const onAbort = () => void task.destroy();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name === "PasswordException") throw new ToolError("invalid", "This PDF is password-protected.");
      if (signal?.aborted) throw new ToolError("timeout", "Reading the PDF was cancelled.");
      throw new ToolError("invalid", `Couldn't read this PDF (${(err as Error)?.message ?? "invalid file"}).`);
    }
    const parts: string[] = [];
    let bytes = 0;
    let pagesRead = 0;
    let truncated = false;
    for (let n = 1; n <= doc.numPages; n++) {
      if (signal?.aborted) throw new ToolError("timeout", "Reading the PDF was cancelled.");
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let pageText = "";
      for (const item of content.items as TextItemLike[]) {
        if (typeof item.str === "string") pageText += item.str;
        if (item.hasEOL) pageText += "\n";
      }
      page.cleanup();
      const chunk = `--- page ${n} ---\n${pageText.trim()}\n`;
      parts.push(chunk);
      pagesRead = n;
      bytes += Buffer.byteLength(chunk);
      if (bytes >= maxBytes && n < doc.numPages) {
        truncated = true;
        break;
      }
    }
    return { text: parts.join("\n"), pages: doc.numPages, pagesRead, truncated };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await task.destroy().catch(() => undefined);
  }
}
