import { queryOptions } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import type { AgentOutput } from "@/lib/types";

// Files the agent handed the customer. They appear once a reply that shared
// a file has finished (the platform copies it off the machine then), so the
// list is polled while the tab is open.

export const OUTPUTS_POLL_MS = 15_000;

export function outputsOptions(agentId: string) {
  return queryOptions({
    queryKey: queryKeys.outputs(agentId),
    queryFn: async () => {
      const res = await api<{ outputs: AgentOutput[] }>(
        `/api/agents/${encodeURIComponent(agentId)}/outputs`,
      );
      return res.outputs ?? [];
    },
    staleTime: 10_000,
    refetchInterval: OUTPUTS_POLL_MS,
  });
}

export async function deleteOutput(agentId: string, outputId: string): Promise<void> {
  await api(
    `/api/agents/${encodeURIComponent(agentId)}/outputs/${encodeURIComponent(outputId)}`,
    { method: "DELETE" },
  );
}

/** Star (or unstar) a kept file as the finished deliverable. */
export async function setOutputFinal(
  agentId: string,
  outputId: string,
  final: boolean,
): Promise<AgentOutput> {
  return api<AgentOutput>(
    `/api/agents/${encodeURIComponent(agentId)}/outputs/${encodeURIComponent(outputId)}`,
    { method: "PATCH", body: JSON.stringify({ final }) },
  );
}

export async function outputLink(output: AgentOutput): Promise<string> {
  const { url } = await api<{ url: string }>(output.link_url);
  return url;
}

export type OutputKind =
  | "image"
  | "pdf"
  | "text"
  | "sheet"
  | "slides"
  | "doc"
  | "audio"
  | "video"
  | "archive"
  | "file";

/** How the browser can show a handed-over file, by extension. */
export function outputKind(filename: string): OutputKind {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  switch (ext) {
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "avif":
      return "image";
    case "pdf":
      return "pdf";
    case "txt":
    case "md":
    case "csv":
    case "json":
    case "log":
    case "yaml":
    case "yml":
    case "ini":
    case "py":
    case "js":
    case "ts":
    case "css":
      return "text";
    case "xlsx":
      return "sheet";
    case "pptx":
      return "slides";
    case "docx":
      return "doc";
    case "mp3":
    case "wav":
    case "m4a":
    case "ogg":
    case "oga":
    case "flac":
      return "audio";
    case "mp4":
    case "webm":
    case "mov":
      return "video";
    case "zip":
      return "archive";
    default:
      return "file";
  }
}

/** The short pill text on a row. */
export function outputLabel(filename: string): string {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return ext ? ext.toUpperCase() : "FILE";
}

// The text viewer reads the whole file into the page; past this it's a
// download (a kept output can now be up to 5 GB).
export const TEXT_PREVIEW_MAX = 5 * 1024 * 1024;

// A spreadsheet or Word file is fetched into the page and read there. The
// API streams up to 25 MB from the app origin and redirects past that to a
// bucket that won't serve a cross-origin read, so the cap sits well under.
export const OFFICE_PREVIEW_MAX = 10 * 1024 * 1024;

/** Whether the in-app viewer can show the file (else it downloads). A video
 * of any size plays: the browser streams it from the bucket in ranges. A
 * spreadsheet or Word file is read in the page, up to OFFICE_PREVIEW_MAX. */
export function outputPreviewable(kind: OutputKind, size?: number): boolean {
  if (kind === "text") return !(size !== undefined && size > TEXT_PREVIEW_MAX);
  if (kind === "sheet" || kind === "doc") return !(size !== undefined && size > OFFICE_PREVIEW_MAX);
  return kind === "image" || kind === "pdf" || kind === "video" || kind === "audio";
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  const kb = size / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
