"use client";

import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Markdown } from "@/app/_components/markdown";
import type { FinderFile } from "@/lib/document-finder";
import { originalKind } from "@/lib/document-original";
import {
  loadReferenceDocument,
  type ReferenceDocumentPreview,
} from "@/lib/document-viewer";
import { cn } from "@/lib/utils";
import { FinderDialog } from "./finder-dialog";
import { PdfActions, pdfActionClass as actionClass } from "./pdf-actions";

export function DocumentPreview({
  agentId,
  file,
  onClose,
}: {
  agentId: string;
  file: FinderFile;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<ReferenceDocumentPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isPdf = file.original ? originalKind(file.original) === "pdf" : false;
  // The original as an attachment: a plain link, so it saves on every browser
  // (a phone included) with nothing to block.
  const downloadHref = file.download;
  const save = downloadHref && (
    <a href={downloadHref} download={file.name} className={cn(actionClass, "mt-3")}>
      <Download className="size-4" /> Download
    </a>
  );

  useEffect(() => {
    let cancelled = false;
    void loadReferenceDocument(agentId, file)
      .then((result) => {
        if (!cancelled) setPreview(result);
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setError(
            error instanceof Error
              ? error.message
              : "Couldn't open the document. Try again.",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, file]);

  return (
    <FinderDialog
      open
      title={file.name}
      onClose={onClose}
      className="max-w-5xl max-h-[90dvh]"
    >
      {error ? (
        <>
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
          >
            {error}
          </p>
          {save}
        </>
      ) : preview === null ? (
        <div
          role="status"
          className="flex h-[72dvh] items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <Loader2 className="size-4 animate-spin" /> Loading document…
        </div>
      ) : preview.type === "text" ? (
        <>
          {originalKind(file.name) === "markdown" ? (
            <div className="h-[68dvh] overflow-auto rounded-lg border border-border p-4 text-sm">
              <Markdown>{preview.content}</Markdown>
            </div>
          ) : (
            <pre className="h-[68dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border p-4 text-sm leading-6 text-foreground">
              {preview.content}
            </pre>
          )}
          {save}
        </>
      ) : preview.embeddable ? (
        <>
          <iframe
            src={preview.url}
            title={file.name}
            className={
              isPdf
                ? "block h-[64dvh] w-full rounded-lg border border-border bg-white md:h-[68dvh]"
                : "block h-[72dvh] w-full rounded-lg border border-border bg-white"
            }
          />
          {isPdf && (
            <PdfActions
              openUrl={preview.url}
              download={
                <a href={downloadHref ?? preview.url} download={file.name} className={actionClass}>
                  <Download className="size-4" /> Download
                </a>
              }
            />
          )}
        </>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
            <p>
              {preview.text
                ? "The text of this Word document. Download it to open it in Word or Pages."
                : "Download this file to open it in Word or Pages."}
            </p>
            <a
              href={downloadHref ?? preview.url}
              download={file.name}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Download className="size-4" /> Download file
            </a>
          </div>
          {preview.text && (
            <div className="h-[64dvh] overflow-auto rounded-lg border border-border p-4 text-sm">
              <Markdown>{preview.text}</Markdown>
            </div>
          )}
        </div>
      )}
    </FinderDialog>
  );
}
