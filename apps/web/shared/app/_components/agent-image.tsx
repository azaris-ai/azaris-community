"use client";

import { useEffect, useState } from "react";
import { ExternalLink, ImageOff } from "lucide-react";

import { agentMediaUrl } from "@/app/_components/agent-media"
import { fileName } from "@/lib/file-name";

// One image the agent produced, fetched from its machine through the platform.
//
// Failure is expected often enough to design for: the file lives on the agent
// machine, so a stopped agent has nothing to serve, and older screenshots may
// have been cleaned up. A broken <img> icon tells the customer nothing, so we
// say what happened and still show the path.
//
// Not every failure is final, though: the platform answers 503 when the
// machine is busy (a chat with several images loading at once),
// and an <img> can't see the status. So a load error retries a couple of
// times, spaced out, before the "couldn't load" card.
const RETRY_DELAYS_MS = [2_000, 5_000];
export function AgentImage({
  agentId,
  filePath,
}: {
  agentId: string;
  filePath: string;
}) {
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const failed = attempt > RETRY_DELAYS_MS.length;
  const base = agentMediaUrl(agentId, filePath);
  // A fresh query string per retry: the browser must not answer the retry
  // from its record of the failed load.
  const src = attempt > 0 ? `${base}&retry=${attempt}` : base;

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      setWaiting(false);
      setAttempt((n) => n + 1);
    }, RETRY_DELAYS_MS[attempt] ?? 0);
    return () => clearTimeout(timer);
  }, [waiting, attempt]);

  const onError = () => {
    if (attempt < RETRY_DELAYS_MS.length) {
      setWaiting(true);
    } else {
      setAttempt(RETRY_DELAYS_MS.length + 1);
    }
  };
  const name = fileName(filePath);

  if (failed) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/15 px-3 py-2 text-[12.5px] text-muted-foreground">
        <ImageOff className="size-4 shrink-0 opacity-70" />
        <span className="min-w-0 flex-1 truncate">
          Couldn&apos;t load <span className="font-mono text-[12px]">{name}</span> — the
          agent may have stopped since it was created.
        </span>
      </div>
    );
  }

  return (
    <figure className="my-1.5">
      <a href={base} target="_blank" rel="noreferrer noopener" className="group block">
        {/* Not next/image: these are dynamic, auth-scoped bytes from a
            customer's own machine, not build-time assets the optimizer can
            handle. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={src}
          src={src}
          alt={name}
          onError={onError}
          loading="lazy"
          className={`${waiting ? "invisible " : ""}max-h-[420px] w-auto max-w-full rounded-xl border border-border bg-muted/20 object-contain transition-opacity group-hover:opacity-95`}
        />
      </a>
      <figcaption className="mt-1 flex items-center gap-1.5 text-[11.5px] text-muted-foreground/60">
        <span className="truncate font-mono">{name}</span>
        <a
          href={base}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex shrink-0 items-center gap-1 text-primary hover:underline"
        >
          full size <ExternalLink className="size-3" />
        </a>
      </figcaption>
    </figure>
  );
}
