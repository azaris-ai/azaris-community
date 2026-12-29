import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";

export const pdfActionClass =
  "inline-flex h-9 items-center gap-2 rounded-md border border-border bg-input/30 px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted/40 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

/** Under a PDF preview: open it whole in the browser's own viewer (an
 * embedded PDF shows only its first page on iOS), or save it. Documents and
 * agent outputs share it; each supplies its own download control. */
export function PdfActions({
  openUrl,
  download,
}: {
  openUrl: string;
  download: ReactNode;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <a href={openUrl} target="_blank" rel="noopener noreferrer" className={pdfActionClass}>
        <ExternalLink className="size-4" /> Open
      </a>
      {download}
      <p className="basis-full text-xs text-muted-foreground md:hidden">
        On a phone the preview may show only the first page; Open shows them all.
      </p>
    </div>
  );
}
