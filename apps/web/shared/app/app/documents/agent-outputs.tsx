"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  Eye,
  Loader2,
  MessageSquare,
  Paperclip,
  Star,
  Trash2,
} from "lucide-react";
import { agentMediaUrl } from "@/app/_components/agent-media";
import { formatWhen } from "@/app/app/files/shared";
import { apiErrorMessage } from "@/lib/agent-files";
import { agentFilesCome } from "@/lib/edition";
import {
  deleteOutput,
  formatBytes,
  outputKind,
  outputLabel,
  outputPreviewable,
  setOutputFinal,
} from "@/lib/queries/outputs";
import { queryKeys } from "@/lib/query-keys";
import type { AgentOutput } from "@/lib/types";
import { cn } from "@/lib/utils";
import { OUTPUT_ICONS, OutputPreview } from "./output-preview";

// Where a file came from: Documents' left rail lists "Made by <agent>"
// (every file the agent handed over), "Attached in chat" (what the owner sent
// the agent) and "Final" (agent-made files the owner starred). Each opens as
// a list in place of the library grid. The title-row button is a shortcut to
// the agent's files.

export interface ChatUpload {
  /** Where the agent has it, for the media route. */
  path: string;
  /** The name as it was attached. */
  name: string;
  size: number;
  uploadedAt: Date | null;
  /** Its own address, when it has one that serves any kind of file. */
  url?: string;
}

const focus =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset";
const iconButton = `inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35 ${focus}`;

/** The title-row shortcut: opens the "Made by <agent>" view. */
export function AgentFilesButton({
  agentName,
  count,
  onShow,
}: {
  agentName: string;
  count: number;
  onShow: () => void;
}) {
  // Nothing until the agent has handed something over.
  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={onShow}
      title={`Files ${agentName} handed you ${agentFilesCome}. They stay even when ${agentName} is off.`}
      className={cn(
        "inline-flex h-8 min-w-0 shrink items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        focus,
      )}
    >
      <Paperclip className="size-3.5 shrink-0" />
      <span className="max-w-[9rem] truncate">From {agentName}</span>
      <span className="shrink-0 text-muted-foreground/70">· {count}</span>
    </button>
  );
}

/** The agent's kept files, all of them or only the ones starred final. */
export function AgentOutputsPane({
  agentId,
  agentName,
  outputs,
  loading,
  loadError,
  finalOnly,
}: {
  agentId: string;
  agentName: string;
  outputs: AgentOutput[];
  loading: boolean;
  loadError: string | null;
  finalOnly: boolean;
}) {
  const queryClient = useQueryClient();
  const key = queryKeys.outputs(agentId);
  const [viewing, setViewing] = useState<AgentOutput | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: (output: AgentOutput) => deleteOutput(agentId, output.id),
    onMutate: async (output) => {
      setError(null);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<AgentOutput[]>(key);
      queryClient.setQueryData<AgentOutput[]>(key, (list) =>
        (list ?? []).filter((o) => o.id !== output.id),
      );
      return { previous };
    },
    onError: (err, _output, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
      setError(apiErrorMessage(err, "Couldn't delete the file."));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  const star = useMutation({
    mutationFn: ({ output, final }: { output: AgentOutput; final: boolean }) =>
      setOutputFinal(agentId, output.id, final),
    onMutate: async ({ output, final }) => {
      setError(null);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<AgentOutput[]>(key);
      queryClient.setQueryData<AgentOutput[]>(key, (list) =>
        (list ?? []).map((o) =>
          o.id === output.id
            ? { ...o, final_at: final ? (o.final_at ?? new Date().toISOString()) : null }
            : o,
        ),
      );
      return { previous };
    },
    onError: (err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
      setError(apiErrorMessage(err, "Couldn't update the file."));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  const shown = finalOnly ? outputs.filter((o) => o.final_at) : outputs;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <p className="border-b border-border px-4 py-2.5 text-[12px] leading-relaxed text-muted-foreground">
        {finalOnly
          ? `Files you starred as final in Made by ${agentName}.`
          : `Files ${agentName} hands you ${agentFilesCome}. They stay here even when ${agentName} is off. Star the finished ones to find them under Final.`}
      </p>
      {(error || loadError) && (
        <p role="alert" className="px-4 pt-2 text-[12px] text-destructive">
          {error || loadError}
        </p>
      )}
      {loading && outputs.length === 0 ? (
        <div className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading files…
        </div>
      ) : shown.length === 0 ? (
        <PaneEmpty
          icon={finalOnly ? Star : Paperclip}
          title={finalOnly ? "Nothing marked final yet" : `Nothing from ${agentName} yet`}
          body={
            finalOnly
              ? `Open Made by ${agentName} and star a file to keep it here.`
              : `When ${agentName} sends you a file in chat, it's kept here.`
          }
        />
      ) : (
        <ul className="divide-y divide-border/60">
          {shown.map((output) => (
            <OutputRow
              key={output.id}
              output={output}
              confirming={confirming === output.id}
              deleting={remove.isPending && remove.variables?.id === output.id}
              onOpen={() => setViewing(output)}
              onStar={() => star.mutate({ output, final: !output.final_at })}
              onAskDelete={() => setConfirming(output.id)}
              onCancelDelete={() => setConfirming(null)}
              onDelete={() => {
                setConfirming(null);
                remove.mutate(output);
              }}
            />
          ))}
        </ul>
      )}
      {viewing && (
        <OutputPreview key={viewing.id} output={viewing} onClose={() => setViewing(null)} />
      )}
    </div>
  );
}

/** Files the owner attached in chat. */
export function ChatUploadsPane({
  agentId,
  agentName,
  uploads,
  loading,
  unavailable,
}: {
  agentId: string;
  agentName: string;
  uploads: ChatUpload[];
  loading: boolean;
  unavailable: string | null;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <p className="border-b border-border px-4 py-2.5 text-[12px] leading-relaxed text-muted-foreground">
        Files you attached in chat with {agentName}. They belong to the conversation they
        were sent in; to keep one as reference for {agentName}, upload it to Reference
        Documents.
      </p>
      {loading && uploads.length === 0 ? (
        <div className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading files…
        </div>
      ) : unavailable ? (
        <p
          role="status"
          className="mx-auto max-w-md px-6 py-12 text-center text-sm leading-6 text-muted-foreground"
        >
          {unavailable}
        </p>
      ) : uploads.length === 0 ? (
        <PaneEmpty
          icon={MessageSquare}
          title="No attachments yet"
          body={`Files you attach in chat with ${agentName} will be listed here.`}
        />
      ) : (
        <ul className="divide-y divide-border/60">
          {uploads.map((upload) => (
            <ChatUploadRow key={upload.path} agentId={agentId} upload={upload} />
          ))}
        </ul>
      )}
    </div>
  );
}

function PaneEmpty({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof Star;
  title: string;
  body: string;
}) {
  return (
    <div className="flex min-h-64 flex-col items-center justify-center px-6 py-10 text-center">
      <Icon className="mb-3 size-8 text-muted-foreground/60" strokeWidth={1.3} />
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">{body}</p>
    </div>
  );
}

// The extensions the media route serves; anything else is listed but can't be fetched from here.
const SERVABLE = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "pdf", "csv", "txt", "md", "json",
  "docx", "xlsx", "pptx", "zip", "mp3", "ogg", "wav", "m4a", "mp4", "webm", "mov",
]);

function ChatUploadRow({ agentId, upload }: { agentId: string; upload: ChatUpload }) {
  const Icon = OUTPUT_ICONS[outputKind(upload.name)];
  const ext = upload.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  const href = upload.url ?? (SERVABLE.has(ext) ? agentMediaUrl(agentId, upload.path) : null);
  const nameClass =
    "block max-w-full truncate text-left text-[13px] font-medium text-foreground " +
    (href ? "hover:underline underline-offset-2 " : "") +
    focus;
  return (
    <li className="group flex items-center gap-3 px-4 py-2">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        {href ? (
          <a href={href} download={upload.name} className={nameClass}>
            {upload.name}
          </a>
        ) : (
          <span className={nameClass}>{upload.name}</span>
        )}
        <p className="flex flex-wrap gap-x-2 text-[12px] text-muted-foreground/70">
          <span>{outputLabel(upload.name)}</span>
          {upload.size > 0 && <span>{formatBytes(upload.size)}</span>}
          {upload.uploadedAt && <span>{formatWhen(upload.uploadedAt.toISOString())}</span>}
        </p>
      </div>
      {href && (
        <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <a title="Download" href={href} download={upload.name} className={iconButton}>
            <Download className="size-3.5" />
          </a>
        </div>
      )}
    </li>
  );
}

function OutputRow({
  output,
  confirming,
  deleting,
  onOpen,
  onStar,
  onAskDelete,
  onCancelDelete,
  onDelete,
}: {
  output: AgentOutput;
  confirming: boolean;
  deleting: boolean;
  onOpen: () => void;
  onStar: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}) {
  const kind = outputKind(output.filename);
  const Icon = OUTPUT_ICONS[kind];
  const previewable = outputPreviewable(kind, output.size);
  const final = Boolean(output.final_at);
  const nameClass =
    "block max-w-full truncate text-left text-[13px] font-medium text-foreground hover:underline underline-offset-2 " +
    focus;
  return (
    <li className="group flex items-center gap-3 px-4 py-2">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        {previewable ? (
          <button type="button" onClick={onOpen} className={nameClass}>
            {output.filename}
          </button>
        ) : (
          <a href={output.download_url} download={output.filename} className={nameClass}>
            {output.filename}
          </a>
        )}
        <p className="flex flex-wrap gap-x-2 text-[12px] text-muted-foreground/70">
          <span>{outputLabel(output.filename)}</span>
          {output.size > 0 && <span>{formatBytes(output.size)}</span>}
          <span>{formatWhen(output.created_at)}</span>
          {output.channel === "imessage" && <span>sent over iMessage</span>}
        </p>
      </div>
      {confirming ? (
        <span className="flex shrink-0 items-center gap-1 text-[12px]">
          <span className="text-muted-foreground">Delete this file?</span>
          <button
            type="button"
            onClick={onDelete}
            className={cn(
              "rounded-md px-1.5 py-0.5 font-medium text-destructive transition-colors hover:bg-destructive/10",
              focus,
            )}
          >
            Delete
          </button>
          <button
            type="button"
            onClick={onCancelDelete}
            className={cn(
              "rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted",
              focus,
            )}
          >
            Keep
          </button>
        </span>
      ) : (
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title={final ? "Final — click to unmark" : "Mark as final"}
            aria-label={final ? `Unmark ${output.filename} as final` : `Mark ${output.filename} as final`}
            aria-pressed={final}
            onClick={onStar}
            className={cn(iconButton, final && "text-amber-500 hover:text-amber-500")}
          >
            <Star className={cn("size-3.5", final && "fill-current")} />
          </button>
          <div className="flex items-center gap-0.5 opacity-60 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            {previewable && (
              <button type="button" title="Open" onClick={onOpen} className={iconButton}>
                <Eye className="size-3.5" />
              </button>
            )}
            <a
              title="Download"
              href={output.download_url}
              download={output.filename}
              className={iconButton}
            >
              <Download className="size-3.5" />
            </a>
            <button
              type="button"
              title="Delete"
              onClick={onAskDelete}
              disabled={deleting}
              className={iconButton}
            >
              {deleting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Trash2 className="size-3.5" />
              )}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
