"use client";

import { useState } from "react";
import { ExternalLink, KeyRound, Loader2, Lock } from "lucide-react";

import { cn } from "@/lib/utils";
import { secretPromise, sendSecretAnswer } from "@/lib/secret-answer";
import type { SecretRequest, SecretRequestStatus } from "@/lib/secret-requests";

const SETTLED: Record<Exclude<SecretRequestStatus, "pending" | "provided">, string> = {
  declined: "You said no. Your agent will carry on without it.",
  expired: "This request timed out.",
  cancelled: "Your agent stopped waiting for this.",
};

/**
 * The agent asked for a password or key (REQUEST_SECRET). The box is a
 * password field the browser won't remember or spell-check, and session
 * replay never records (ph-no-capture). The value lives in this component
 * only while it's typed: it's cleared the moment Save is pressed, sent in
 * its own request (never as a chat message), and nothing keeps a draft.
 */
export function SecretRequestCard({ agentId, request }: { agentId?: string; request: SecretRequest }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<"save" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What this tab's answer settled, ahead of the run's own frame.
  const [local, setLocal] = useState<SecretRequestStatus | null>(null);
  const status = request.status !== "pending" ? request.status : local ?? "pending";
  const pending = status === "pending";

  async function answer(kind: "save" | "decline") {
    if (!agentId || busy) return;
    let body: { value: string } | { decline: true };
    if (kind === "save") {
      const typed = value.trim();
      if (!typed) {
        setError("Type or paste it first.");
        return;
      }
      body = { value: typed };
      setValue("");
    } else {
      body = { decline: true };
      setValue("");
    }
    setBusy(kind);
    setError(null);
    const result = await sendSecretAnswer(agentId, request.requestId, body);
    setBusy(null);
    if (result.ok) {
      setLocal(result.status);
      return;
    }
    if (result.status) setLocal(result.status);
    setError(result.error);
  }

  return (
    <div
      className={cn(
        "ph-no-capture flex flex-col gap-2 rounded-xl border px-3.5 py-3 text-[13px]",
        pending ? "border-primary/40 bg-primary/5" : "border-border bg-muted/20",
      )}
      role="group"
      aria-label="Your agent is asking for a password or key"
      data-needs-you={pending || undefined}
      data-secret-request={request.requestId}
    >
      <div className="flex items-center gap-2 font-medium">
        {pending ? (
          <KeyRound className="size-4 shrink-0 text-primary" aria-hidden />
        ) : (
          <Lock className="size-4 shrink-0 text-muted-foreground/70" aria-hidden />
        )}
        <span className="min-w-0 truncate">{request.label}</span>
      </div>
      {request.reason && <p className="whitespace-pre-wrap text-muted-foreground">{request.reason}</p>}
      {pending ? (
        <>
          <form
            className="flex flex-wrap gap-1.5"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              void answer("save");
            }}
          >
            <input
              type="password"
              name={`azaris-secret-${request.requestId}`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={request.placeholder || "Paste it here"}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              data-form-type="other"
              disabled={!!busy || !agentId}
              aria-label={request.label}
              className="ph-no-capture min-w-0 flex-1 rounded-lg border border-border bg-background/80 px-3 py-1.5 font-mono text-[13px] outline-none focus:border-primary/40"
            />
            <button
              type="submit"
              disabled={!!busy || !agentId || value.trim().length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-[13px] font-medium text-primary hover:bg-primary/15 disabled:opacity-40"
            >
              {busy === "save" && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
              Save
            </button>
            <button
              type="button"
              disabled={!!busy || !agentId}
              onClick={() => void answer("decline")}
              className="rounded-lg border border-border px-3 py-1.5 text-[13px] font-medium hover:bg-muted/40 disabled:opacity-40"
            >
              Decline
            </button>
          </form>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground/80">
            {request.url && (
              <a
                href={request.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <ExternalLink className="size-3.5" aria-hidden />
                Open {hostOf(request.url)}
              </a>
            )}
            <span>{secretPromise(request.forScripts, false)}</span>
          </div>
        </>
      ) : (
        <p className="text-muted-foreground/80">
          {status === "provided" ? secretPromise(request.forScripts, true) : SETTLED[status]}
        </p>
      )}
      {error && <p className="text-red-400">{error}</p>}
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "link";
  }
}
