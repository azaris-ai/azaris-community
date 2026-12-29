// The Documents tab keeps the untouched upload ("original") next to the text
// the agent reads. What the browser can do with an original depends only on
// its extension: the types the upload input accepts.

export type OriginalKind = "pdf" | "docx" | "markdown" | "text" | "csv";

/** originalKind classifies a stored raw name (slug + extension) by how the
 *  browser can show it, or null for a name that isn't a supported upload. */
export function originalKind(name: string): OriginalKind | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  switch (ext) {
    case "pdf":
      return "pdf";
    case "docx":
      return "docx";
    case "md":
    case "markdown":
      return "markdown";
    case "txt":
      return "text";
    case "csv":
      return "csv";
    default:
      return null;
  }
}

/** originalLabel is the short pill text on a document row. */
export function originalLabel(kind: OriginalKind): string {
  switch (kind) {
    case "pdf":
      return "PDF";
    case "docx":
      return "DOCX";
    case "markdown":
      return "MD";
    case "text":
      return "TXT";
    case "csv":
      return "CSV";
  }
}

