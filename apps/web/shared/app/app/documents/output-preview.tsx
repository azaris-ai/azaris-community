"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Archive,
  Download,
  File,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Music,
  Presentation,
  Video,
} from "lucide-react";
import { Markdown } from "@/app/_components/markdown";
import { track, AnalyticsEvent } from "@/lib/analytics";
import {
  formatBytes,
  outputKind,
  outputLabel,
  outputLink,
  outputPreviewable,
  type OutputKind,
} from "@/lib/queries/outputs";
import { decodeText } from "@/lib/decode-text";
import { docToHtml, readSheets, type SheetPreview } from "@/lib/office-preview";
import type { AgentOutput } from "@/lib/types";
import { cn } from "@/lib/utils";
import { PdfActions, pdfActionClass } from "./pdf-actions";
import { FinderDialog } from "./finder-dialog";

// A file the agent handed over, opened in the app before anything saves:
// from Documents' "From <agent>" list and from the chip in the chat reply
// (a click previews the file). Every state carries the same Download, the API's same-origin
// attachment link.

export const OUTPUT_ICONS: Record<OutputKind, typeof FileText> = {
  image: ImageIcon,
  pdf: FileText,
  text: FileText,
  doc: FileText,
  sheet: FileSpreadsheet,
  slides: Presentation,
  audio: Music,
  video: Video,
  archive: Archive,
  file: File,
};

const focus =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset";

// What to open a file with once it's saved, for the kinds the browser
// can't show.
const OPEN_WITH: Partial<Record<OutputKind, string>> = {
  doc: "Download it to open it in Word or Pages.",
  sheet: "Download it to open it in Excel or Numbers.",
  slides: "Download it to open it in PowerPoint or Keynote.",
  archive: "Download it to unzip it.",
};

// A browser that decodes video through the OS can lack even plain H.264:
// Opera on Windows failed on an 8-bit yuv420p, faststart MP4, the
// most portable kind there is. Chrome brings its own decoder; Edge, like
// Opera, leans on Windows, so it isn't the suggestion.
const VIDEO_UNPLAYABLE =
  "This video can't play in your browser. Download it to play it, or open it in Chrome.";

type PreviewState =
  | { type: "loading" }
  | { type: "image" }
  | { type: "pdf"; url: string }
  | { type: "video"; url: string }
  | { type: "audio"; url: string }
  | { type: "text"; content: string }
  | { type: "sheet"; sheets: SheetPreview[] }
  | { type: "doc"; html: string }
  | { type: "download"; message: string };

function downloadMessage(kind: OutputKind): string {
  if (kind === "text") return "It's too big to show here. Download it to open it.";
  if (kind === "sheet" || kind === "doc") return `It's too big to show here. ${OPEN_WITH[kind]}`;
  return `This file can't be shown here. ${OPEN_WITH[kind] ?? "Download it to open it."}`;
}

// A spreadsheet or Word file that wouldn't read (damaged, password-protected,
// an old .xls renamed): the same card as one too big, with its own reason.
function unreadableMessage(kind: OutputKind): string {
  return `This file couldn't be shown here. ${OPEN_WITH[kind] ?? "Download it to open it."}`;
}

// Images stream inline through the API; PDFs embed a short-lived bucket URL
// (a PDF must never render on the app origin), and videos play from one
// (the bucket answers the range requests a player needs; the API's file
// route doesn't); text is fetched and shown as text, a Markdown file
// rendered the way chat renders a reply (the same component, so no HTML in
// it ever runs). A spreadsheet becomes a table of its cell text and a Word
// file a sandboxed frame, both read in the page. Everything else
// shows what the file is and offers the download.
export function OutputPreview({
  output,
  onClose,
}: {
  output: AgentOutput;
  onClose: () => void;
}) {
  const kind = outputKind(output.filename);
  // A file the browser can't show opens straight on its card, with no
  // loading frame first.
  const [state, setState] = useState<PreviewState>(() =>
    outputPreviewable(kind, output.size)
      ? { type: "loading" }
      : { type: "download", message: downloadMessage(kind) },
  );

  useEffect(() => {
    if (!outputPreviewable(kind, output.size)) return;
    let cancelled = false;
    const load = async () => {
      try {
        if (kind === "image") {
          setState({ type: "image" });
          return;
        }
        if (kind === "pdf" || kind === "video" || kind === "audio") {
          const url = await outputLink(output);
          if (!cancelled) setState({ type: kind, url });
          return;
        }
        const res = await fetch(output.url, { credentials: "include", cache: "no-store" });
        if (!res.ok) throw new Error("Couldn't open the file. Try again.");
        if (kind === "sheet" || kind === "doc") {
          const buf = await res.arrayBuffer();
          let next: PreviewState;
          try {
            if (kind === "sheet") {
              const sheets = await readSheets(buf);
              next = sheets.length
                ? { type: "sheet", sheets }
                : { type: "download", message: unreadableMessage(kind) };
            } else {
              const html = await docToHtml(buf);
              next = html ? { type: "doc", html } : { type: "download", message: unreadableMessage(kind) };
            }
          } catch {
            next = { type: "download", message: unreadableMessage(kind) };
          }
          if (!cancelled) setState(next);
          return;
        }
        const content = decodeText(await res.arrayBuffer());
        if (!cancelled) setState({ type: "text", content });
      } catch (err) {
        if (!cancelled)
          setState({
            type: "download",
            message: err instanceof Error ? err.message : "Couldn't open the file. Try again.",
          });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [output, kind]);

  const download = (
    <a href={output.download_url} download={output.filename} className={pdfActionClass}>
      <Download className="size-4" /> Download
    </a>
  );

  return (
    <FinderDialog
      open
      title={output.filename}
      onClose={onClose}
      className={state.type === "download" ? "max-w-md" : "max-w-5xl max-h-[90dvh]"}
    >
      {state.type === "loading" ? (
        <div
          role="status"
          className="flex h-[72dvh] items-center justify-center gap-2 text-[13px] text-muted-foreground"
        >
          <Loader2 className="size-4 animate-spin" /> Loading file…
        </div>
      ) : state.type === "image" ? (
        <>
          <div className="flex max-h-[68dvh] items-center justify-center overflow-auto">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={output.url}
              alt={output.filename}
              className="max-h-[68dvh] max-w-full rounded-lg object-contain"
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">{download}</div>
        </>
      ) : state.type === "pdf" ? (
        <>
          <iframe
            src={state.url}
            title={output.filename}
            className="block h-[64dvh] w-full rounded-lg border border-border bg-white md:h-[68dvh]"
          />
          <PdfActions openUrl={state.url} download={download} />
        </>
      ) : state.type === "video" ? (
        <>
          <OutputVideo
            output={output}
            url={state.url}
            onUnplayable={() => setState({ type: "download", message: VIDEO_UNPLAYABLE })}
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">{download}</div>
        </>
      ) : state.type === "audio" ? (
        <>
          <audio src={state.url} controls autoPlay aria-label={output.filename} className="my-4 w-full" />
          <div className="mt-3 flex flex-wrap items-center gap-2">{download}</div>
        </>
      ) : state.type === "text" ? (
        <>
          {output.filename.toLowerCase().endsWith(".md") ? (
            <div className="h-[64dvh] overflow-auto rounded-lg border border-border p-4 md:h-[68dvh]">
              <Markdown>{state.content}</Markdown>
            </div>
          ) : (
            <pre className="h-[64dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border p-4 text-[13px] leading-6 text-foreground md:h-[68dvh]">
              {state.content}
            </pre>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">{download}</div>
        </>
      ) : state.type === "sheet" ? (
        <SheetView sheets={state.sheets} download={download} />
      ) : state.type === "doc" ? (
        <>
          {/* sandbox="" : an opaque origin with no scripts, so nothing in the
              file runs or reaches the app; the document's own CSP loads
              nothing from outside. */}
          <iframe
            sandbox=""
            srcDoc={state.html}
            title={output.filename}
            className="block h-[64dvh] w-full rounded-lg border border-border bg-white md:h-[68dvh]"
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {download}
            <span className="text-[12px] text-muted-foreground">
              A preview of the text. Download it for the full layout.
            </span>
          </div>
        </>
      ) : (
        <FileCard output={output} kind={kind} message={state.message} />
      )}
    </FinderDialog>
  );
}

/** A workbook's visible sheets as tables of their cell text, one tab per
 * sheet. A formula the file holds no result for shows as the formula,
 * muted. */
function SheetView({ sheets, download }: { sheets: SheetPreview[]; download: ReactNode }) {
  const [active, setActive] = useState(0);
  const sheet = sheets[Math.min(active, sheets.length - 1)];
  const cut = [
    sheet.totalRows > sheet.rows.length &&
      `${sheet.rows.length.toLocaleString()} of ${sheet.totalRows.toLocaleString()} rows`,
    sheet.totalCols > sheet.columns.length && `${sheet.columns.length} of ${sheet.totalCols} columns`,
  ].filter(Boolean);
  return (
    <>
      {sheets.length > 1 && (
        <div role="tablist" aria-label="Sheets" className="mb-2 flex gap-1 overflow-x-auto">
          {sheets.map((s, i) => (
            <button
              key={`${i}-${s.name}`}
              type="button"
              role="tab"
              aria-selected={i === active}
              onClick={() => setActive(i)}
              className={cn(
                "shrink-0 rounded-md px-3 py-1 text-[12px] font-medium",
                i === active
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                focus,
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="h-[60dvh] overflow-auto rounded-lg border border-border md:h-[64dvh]">
        {sheet.rows.length === 0 ? (
          <p className="p-4 text-[13px] text-muted-foreground">This sheet is empty.</p>
        ) : (
          <table className="border-separate border-spacing-0 text-[12px] tabular-nums">
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-20 border-b border-r border-border bg-muted px-2 py-1" />
                {sheet.columns.map((col) => (
                  <th
                    key={col}
                    scope="col"
                    className="sticky top-0 z-10 min-w-16 border-b border-r border-border bg-muted px-2 py-1 font-medium text-muted-foreground"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row, r) => (
                <tr key={sheet.rowNumbers[r]}>
                  <th
                    scope="row"
                    className="sticky left-0 z-10 border-b border-r border-border bg-muted px-2 py-1 text-right font-medium text-muted-foreground"
                  >
                    {sheet.rowNumbers[r]}
                  </th>
                  {row.map((cell, c) => (
                    <td
                      key={c}
                      title={cell.text.length > 40 ? cell.text : undefined}
                      className={cn(
                        "max-w-80 truncate whitespace-nowrap border-b border-r border-border px-2 py-1",
                        cell.numeric && "text-right",
                        cell.formula ? "font-mono text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {cell.text}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {download}
        <span className="text-[12px] text-muted-foreground">
          {cut.length
            ? `Showing the first ${cut.join(" and ")}. Download it to see everything.`
            : "Values only. Download it for formatting and charts."}
        </span>
      </div>
    </>
  );
}

/** A video playing from its bucket link. The link lasts 15 minutes and the
 * browser keeps fetching ranges as it plays and seeks, so a video that has
 * loaded and then errors gets a fresh link and carries on from the same
 * spot. One that errors before it ever loads (a codec this browser lacks,
 * often an iPhone .mov outside Safari) can't play here, and the browser's
 * reason is reported so the next one names its own cause. */
function OutputVideo({
  output,
  url,
  onUnplayable,
}: {
  output: AgentOutput;
  url: string;
  onUnplayable: () => void;
}) {
  const [src, setSrc] = useState(url);
  const ref = useRef<HTMLVideoElement>(null);
  const loaded = useRef(false);
  const resume = useRef<{ time: number; playing: boolean } | null>(null);

  const onLoadedMetadata = () => {
    loaded.current = true;
    const video = ref.current;
    const saved = resume.current;
    resume.current = null;
    if (!video || !saved) return;
    video.currentTime = saved.time;
    // A new src autoplays; hold it if it was paused.
    if (saved.playing) void video.play().catch(() => {});
    else video.pause();
  };

  const onError = async () => {
    const video = ref.current;
    if (!video || !loaded.current) {
      track(AnalyticsEvent.OutputVideoUnplayable, {
        output_id: output.id,
        ext: outputLabel(output.filename).toLowerCase(),
        content_type: output.content_type,
        size: output.size,
        code: video?.error?.code ?? null,
        message: video?.error?.message?.slice(0, 200) || null,
      });
      onUnplayable();
      return;
    }
    loaded.current = false;
    resume.current = { time: video.currentTime, playing: !video.paused };
    try {
      setSrc(await outputLink(output));
    } catch {
      onUnplayable();
    }
  };

  return (
    <video
      ref={ref}
      src={src}
      controls
      autoPlay
      playsInline
      aria-label={output.filename}
      onLoadedMetadata={onLoadedMetadata}
      onError={() => void onError()}
      className="block max-h-[68dvh] w-full rounded-lg bg-black"
    />
  );
}

/** A file the browser can't show: what it is, why, and the download. */
function FileCard({
  output,
  kind,
  message,
}: {
  output: AgentOutput;
  kind: OutputKind;
  message: string;
}) {
  const Icon = OUTPUT_ICONS[kind];
  return (
    <div className="space-y-4 py-2 text-[13px]">
      <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/20 p-4">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
          <Icon className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{output.filename}</p>
          <p className="text-[12px] text-muted-foreground">
            {outputLabel(output.filename)}
            {output.size > 0 && ` · ${formatBytes(output.size)}`}
          </p>
        </div>
      </div>
      <p className="text-muted-foreground">{message}</p>
      <a
        href={output.download_url}
        download={output.filename}
        className={cn(
          "inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90",
          focus,
        )}
      >
        <Download className="size-4" /> Download file
      </a>
    </div>
  );
}
