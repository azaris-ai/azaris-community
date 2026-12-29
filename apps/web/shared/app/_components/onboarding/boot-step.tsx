"use client";

import { type ReactNode, useEffect, useState } from "react";
import { Check, Loader2, Play } from "lucide-react";

import { StepBody, StepButton, StepError, StepFace, StepNote, StepTitle } from "./step-chrome";

export interface BootStage {
  label: string;
  /** Seconds after the start when it usually begins. */
  at: number;
}

/** The agent starting, and what to do when it doesn't. The page goes on by
 * itself once the agent is up, which the product watches for. */
export function BootStep({
  name,
  face,
  since,
  stages,
  tips,
  title = `${name} is waking up…`,
  sub,
  failure,
  retrying = false,
  onRetry,
  onOtherAi,
  children,
}: {
  name: string;
  face: ReactNode;
  /** When the start began, in ms, so a page loaded halfway goes on from there. */
  since: number;
  stages: BootStage[];
  tips: string[];
  title?: string;
  sub: string;
  /** Why it didn't start. It shows the way to try again. */
  failure?: { sub: string; reason?: string } | null;
  retrying?: boolean;
  onRetry: () => void;
  /** Back to the AI step. */
  onOtherAi?: () => void;
  /** Under the stages. */
  children?: ReactNode;
}) {
  const [elapsed, setElapsed] = useState(() => (Date.now() - since) / 1000);
  // The clock reads the time, so a tab in the background does not fall behind.
  useEffect(() => {
    const tick = () => setElapsed((Date.now() - since) / 1000);
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [since]);

  if (failure && !retrying)
    return (
      <StepBody>
        <StepFace off>{face}</StepFace>
        <StepTitle className="mt-6" title={`Couldn’t start ${name}`} sub={failure.sub} />
        <StepButton onClick={onRetry} className="mt-8">
          <Play />
          Try again
        </StepButton>
        {failure.reason && (
          <div className="mt-4 w-full">
            <StepError>{failure.reason}</StepError>
          </div>
        )}
        {onOtherAi && (
          <StepNote className="mt-4">
            <button type="button" onClick={onOtherAi}>
              Choose another AI
            </button>
          </StepNote>
        )}
      </StepBody>
    );

  return (
    <StepBody>
      <StepFace pulse>{face}</StepFace>
      <StepTitle className="mt-6" title={title} sub={sub} />
      <ul role="status" className="mt-8 w-fit space-y-3 text-left text-[13px]">
        {stages.map(({ label, at }, i) => {
          const done = elapsed >= (stages[i + 1]?.at ?? Infinity);
          const now = !done && elapsed >= at;
          return (
            <li key={label} className="flex items-center gap-2.5">
              {done ? (
                <Check className="size-4 shrink-0 text-primary" />
              ) : now ? (
                <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
              ) : (
                <span className="size-4 shrink-0 rounded-full border border-border" />
              )}
              <span className={done || now ? "text-foreground" : "text-muted-foreground/60"}>{label}</span>
            </li>
          );
        })}
      </ul>
      {children}
      {tips.length > 0 && (
        <p className="mt-7 min-h-10 max-w-sm text-[12.5px] leading-5 text-muted-foreground">
          {tips[Math.floor(Math.max(0, elapsed) / 8) % tips.length]}
        </p>
      )}
    </StepBody>
  );
}
