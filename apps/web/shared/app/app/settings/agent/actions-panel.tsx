"use client";

import type { ReactNode } from "react";
import { Loader2, Play, RotateCcw, Square } from "lucide-react";

import { cn } from "@/lib/utils";

export type AgentAction = "start" | "stop" | "restart";

/** Start, or Restart and Stop, in the header of Agent settings. What each
 * does and whether it is allowed is the product's. */
export function ActionsPanel({
  live,
  pending,
  busy,
  canStart,
  canRestart = true,
  onAction,
  note,
  onConnectProvider,
  error,
}: {
  live: boolean;
  /** The one just pressed. */
  pending: AgentAction | null;
  /** On its way up or down. */
  busy: boolean;
  canStart: boolean;
  canRestart?: boolean;
  onAction: (action: AgentAction) => void;
  /** In place of Start, for someone who can't. */
  note?: ReactNode;
  /** Set where Start waits for an AI model: opens where one is connected. */
  onConnectProvider?: () => void;
  error?: string | null;
}) {
  const spin = <Loader2 className="size-3.5 animate-spin" />;
  return (
    <div className="flex flex-col items-start gap-2 @xl:items-end">
      <div className="flex items-center gap-2">
        {live ? (
          <>
            <ActionButton
              label="Restart"
              title="Stop and start this agent"
              disabled={busy || !canRestart}
              icon={pending === "restart" ? spin : <RotateCcw className="size-3.5" />}
              onClick={() => onAction("restart")}
            />
            <ActionButton
              label="Stop"
              title="Stop this agent without deleting anything"
              disabled={busy}
              icon={pending === "stop" ? spin : <Square className="size-3.5" />}
              onClick={() => onAction("stop")}
            />
          </>
        ) : note ? null : (
          <ActionButton
            label="Start"
            primary
            disabled={busy || !canStart}
            icon={busy ? spin : <Play className="size-3.5" />}
            onClick={() => onAction("start")}
          />
        )}
      </div>
      {live ? null : note ? (
        <p className="text-[12px] text-muted-foreground">{note}</p>
      ) : onConnectProvider ? (
        <button
          type="button"
          onClick={onConnectProvider}
          className="text-[12px] text-amber-600 hover:underline dark:text-amber-300"
        >
          Connect an AI model to start it
        </button>
      ) : null}
      {error && (
        <p role="alert" className="max-w-xs text-[12px] text-red-500 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

function ActionButton({
  label,
  title,
  icon,
  disabled,
  primary,
  onClick,
}: {
  label: string;
  title?: string;
  icon: ReactNode;
  disabled?: boolean;
  primary?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        primary ? "bg-primary text-primary-foreground hover:bg-primary/90" : "border border-border text-foreground hover:bg-muted/50",
      )}
    >
      {icon}
      {label}
    </button>
  );
}
