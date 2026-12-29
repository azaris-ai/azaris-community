// pdfjs-dist ships no types for the worker entry; pdfText.ts only hands it to pdf.js.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
