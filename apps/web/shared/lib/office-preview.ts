// Spreadsheets and Word files an agent hands over, read in the browser for
// the preview. Both libraries load only when such a file opens, so
// the chat bundle (which imports the preview) doesn't carry them.
//
// Nothing here ever becomes markup on the app origin: a sheet comes back
// as plain cell text for a React table, and a Word file as an HTML document
// meant only for an <iframe sandbox="" srcdoc> (opaque origin, no scripts,
// and a CSP that loads nothing from outside).

import type { CellObject, WorkBook } from "xlsx";

export const SHEET_MAX_ROWS = 1000;
export const SHEET_MAX_COLS = 50;

export type SheetCell = {
  text: string;
  /** A formula with no saved result: the file was written by code that
   * doesn't calculate (openpyxl), so the text is the formula itself. */
  formula?: boolean;
  numeric?: boolean;
};

export type SheetPreview = {
  name: string;
  /** Column letters for the shown columns, from the sheet's first used one. */
  columns: string[];
  /** Sheet row numbers for the shown rows. */
  rowNumbers: number[];
  rows: SheetCell[][];
  totalRows: number;
  totalCols: number;
};

function cellOf(cell: CellObject | undefined): SheetCell {
  if (!cell) return { text: "" };
  if (cell.f && (cell.t === "z" || cell.v === undefined || cell.v === null)) {
    return { text: `=${cell.f}`, formula: true };
  }
  if (cell.t === "z") return { text: "" };
  const text = cell.w ?? (cell.v === undefined || cell.v === null ? "" : String(cell.v));
  return { text, numeric: cell.t === "n" || cell.t === "d" };
}

/** The visible sheets of a workbook, each capped at the first
 * SHEET_MAX_ROWS × SHEET_MAX_COLS, as the text Excel would show. */
export async function readSheets(buf: ArrayBuffer): Promise<SheetPreview[]> {
  const XLSX = await import("xlsx");
  // sheetStubs keeps a formula cell that has no saved value (otherwise
  // dropped as empty), so the table can show the formula instead.
  const wb: WorkBook = XLSX.read(new Uint8Array(buf), {
    type: "array",
    dense: true,
    cellFormula: true,
    sheetStubs: true,
  });
  const hidden = new Set(
    (wb.Workbook?.Sheets ?? []).filter((s) => s.Hidden && s.name).map((s) => s.name as string),
  );
  return wb.SheetNames.filter((name) => !hidden.has(name)).map((name) => {
    const ws = wb.Sheets[name];
    const ref = ws?.["!ref"];
    if (!ws || !ref) return { name, columns: [], rowNumbers: [], rows: [], totalRows: 0, totalCols: 0 };
    const range = XLSX.utils.decode_range(ref);
    const totalRows = range.e.r - range.s.r + 1;
    const totalCols = range.e.c - range.s.c + 1;
    const nRows = Math.min(totalRows, SHEET_MAX_ROWS);
    const nCols = Math.min(totalCols, SHEET_MAX_COLS);
    const data = (ws["!data"] ?? []) as (CellObject | undefined)[][];
    const columns = Array.from({ length: nCols }, (_, i) => XLSX.utils.encode_col(range.s.c + i));
    const rowNumbers = Array.from({ length: nRows }, (_, i) => range.s.r + i + 1);
    const rows = rowNumbers.map((_, i) => {
      const row = data[range.s.r + i];
      return Array.from({ length: nCols }, (_, j) => cellOf(row?.[range.s.c + j]));
    });
    return { name, columns, rowNumbers, rows, totalRows, totalCols };
  });
}

const DOC_STYLE = `
:root { color-scheme: light; }
body { margin: 0; padding: 32px 40px; background: #fff; color: #1f2328;
  font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { max-width: 760px; margin: 0 auto; }
h1, h2, h3, h4 { line-height: 1.3; margin: 1.4em 0 0.5em; }
p { margin: 0 0 0.8em; }
table { border-collapse: collapse; margin: 1em 0; }
td, th { border: 1px solid #d0d7de; padding: 4px 8px; vertical-align: top; }
td p, th p { margin: 0; }
img { max-width: 100%; height: auto; }
a { color: #0969da; }
`;

/** A Word file as a whole HTML document for a sandboxed srcdoc frame, or
 * null when it has nothing to show. */
export async function docToHtml(buf: ArrayBuffer): Promise<string | null> {
  const mammoth = await import("mammoth");
  // The browser build reads `arrayBuffer`; the Node one (tests) reads
  // `buffer`, which takes the same bytes.
  const input = { arrayBuffer: buf, buffer: buf } as unknown as { arrayBuffer: ArrayBuffer };
  const { value } = await mammoth.convertToHtml(input);
  if (!value.trim()) return null;
  // Images come inline as data: URLs; nothing else may load. Links open
  // nowhere (the frame may not open windows) rather than navigating the
  // preview away.
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">` +
    `<base target="_blank"><style>${DOC_STYLE}</style></head><body><main>${value}</main></body></html>`
  );
}
