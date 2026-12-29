"use client";

import type { ReactNode } from "react";
import { ArrowRight, Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

// What every step of the first setup stands in: the dark page with its
// header, the title pair and the round button. Each product has its own steps
// and passes how many there are, so nothing here counts on a number.

/** The page around a step: the brand, the dots and the way out. */
export function OnboardingChrome({
  brand,
  step,
  steps,
  onStep,
  canGo,
  action,
  className,
  children,
}: {
  brand: ReactNode;
  /** The step shown, from 0. */
  step: number;
  /** How many there are. 0 shows no dots. */
  steps: number;
  /** Goes back to an earlier step. Without it the dots are only dots. */
  onStep?: (step: number) => void;
  /** Which steps the dots lead to. Without it, every one behind. */
  canGo?: (step: number) => boolean;
  /** At the right: skip, or sign out. */
  action?: ReactNode;
  /** It fills what it stands in and scrolls there. A page of its own that
   * should scroll as a page says so here. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("dark relative flex h-full min-h-full flex-col overflow-x-clip overflow-y-auto bg-[#07090e] text-foreground", className)}>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgb(125_155_215/.045)_1px,transparent_1px),linear-gradient(90deg,rgb(125_155_215/.045)_1px,transparent_1px)] bg-[size:54px_54px] [mask-image:radial-gradient(ellipse_80%_60%_at_50%_0%,#000_30%,transparent_75%)]"
      />
      <header className="relative z-10 grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 px-5 sm:h-16 sm:px-6">
        <div className="min-w-0 justify-self-start">{brand}</div>
        <StepDots step={step} steps={steps} onStep={onStep} canGo={canGo} />
        <div className="flex items-center gap-3 justify-self-end sm:gap-4">{action}</div>
      </header>
      <div className="relative z-10 flex flex-1 flex-col">{children}</div>
    </div>
  );
}

/** One dot for each step. The ones behind lead back when `onStep` is given. */
export function StepDots({
  step,
  steps,
  onStep,
  canGo = (i) => i < step,
}: {
  step: number;
  steps: number;
  onStep?: (step: number) => void;
  canGo?: (step: number) => boolean;
}) {
  if (!steps) return <span />;
  return (
    <div role="group" className="flex items-center gap-2" aria-label={`Step ${step + 1} of ${steps}`}>
      {Array.from({ length: steps }, (_, i) => {
        const dot = cn(
          "block h-1.5 rounded-full transition-all",
          i === step ? "w-6 bg-primary" : i < step ? "w-1.5 bg-primary/50" : "w-1.5 bg-muted-foreground/25",
        );
        return onStep && i !== step && canGo(i) ? (
          // The padding makes it easier to hit without moving the dot.
          <button key={i} type="button" aria-label={`Go ${i < step ? "back " : ""}to step ${i + 1}`} onClick={() => onStep(i)} className="group -m-1.5 cursor-pointer p-1.5">
            <span className={cn(dot, "group-hover:bg-primary/80")} />
          </button>
        ) : (
          <span key={i} className={dot} />
        );
      })}
    </div>
  );
}

/** A step's middle, in the centre of the page while it fits. */
export function StepBody({ wide = false, className, children }: { wide?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className="flex flex-1 justify-center px-5 py-10 sm:px-6">
      <div className={cn("m-auto flex w-full flex-col items-center text-center", wide ? "max-w-xl" : "max-w-md", className)}>
        {children}
      </div>
    </div>
  );
}

export function StepTitle({ title, sub, className }: { title: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cn("text-center", className)}>
      <h1 className="text-[28px] font-bold leading-tight tracking-tight text-foreground [overflow-wrap:anywhere]">{title}</h1>
      {sub && <p className="mx-auto mt-2 max-w-md text-[13.5px] leading-6 text-muted-foreground text-balance">{sub}</p>}
    </div>
  );
}

/** The agent's face, or an icon, with the light under it. */
export function StepFace({ pulse = false, off = false, children }: { pulse?: boolean; off?: boolean; children: ReactNode }) {
  return (
    <div
      aria-hidden
      className={cn(
        "drop-shadow-[0_10px_34px_rgba(59,130,246,0.3)]",
        pulse && "motion-safe:animate-[step-breathe_3s_ease-in-out_infinite]",
        off && "opacity-60 saturate-50",
      )}
    >
      <style>{`@keyframes step-breathe { 50% { transform: scale(1.05); } }`}</style>
      {children}
    </div>
  );
}

/** The blue tile for a step that isn't about the agent's face. */
export function EmblemTile({ children }: { children: ReactNode }) {
  return (
    <div
      aria-hidden
      className="flex h-23 w-23 items-center justify-center rounded-[26px] bg-linear-to-b from-[#60a5fa] to-[#2563eb] text-white shadow-[0_10px_34px_rgba(59,130,246,0.25),inset_0_1px_0_rgba(255,255,255,0.25)]"
    >
      {children}
    </div>
  );
}

/** The step's one way on. */
export function StepButton({
  busy = false,
  disabled = false,
  submit = false,
  onClick,
  className,
  children,
}: {
  busy?: boolean;
  disabled?: boolean;
  submit?: boolean;
  onClick?: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type={submit ? "submit" : "button"}
      onClick={onClick}
      disabled={busy || disabled}
      className={cn(
        "inline-flex h-12 w-full max-w-85 items-center justify-center gap-2 rounded-full bg-linear-to-b from-[#3b82f6] to-[#2563eb] px-8 text-[14.5px] font-semibold text-white shadow-[0_4px_20px_rgba(59,130,246,0.28)] transition-opacity hover:opacity-90 disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
        className,
      )}
    >
      {busy && <Loader2 className="animate-spin" />}
      {children}
    </button>
  );
}

/** A quiet line under the button, with a link in it. */
export function StepNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={cn(
        "text-[12.5px] leading-5 text-muted-foreground [&_button]:font-medium [&_button]:text-foreground [&_button]:underline [&_button]:underline-offset-2 [&_button:hover]:text-primary",
        className,
      )}
    >
      {children}
    </p>
  );
}

export function StepError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="w-full rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-left text-[13px] text-red-600 dark:text-red-300">
      {children}
    </p>
  );
}

/** The way on in a setup window: quiet until something is connected. */
export function SetupFoot({
  step = 0,
  steps = 0,
  connected,
  last = false,
  aside,
  onNext,
  className,
}: {
  step?: number;
  steps?: number;
  connected: boolean;
  /** Nothing follows. */
  last?: boolean;
  /** Beside the button. */
  aside?: ReactNode;
  onNext: () => void;
  className?: string;
}) {
  return (
    <div className={"flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 " + (className ?? "")}>
      <div className="flex min-w-0 items-center gap-4">
        <StepDots step={step} steps={steps} />
        {aside}
      </div>
      {connected ? (
        <button
          type="button"
          onClick={onNext}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
        >
          {last ? "Finish" : "Continue"}
          <ArrowRight className="size-4" />
        </button>
      ) : (
        <button
          type="button"
          onClick={onNext}
          className="inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
        >
          {last ? "Skip and finish" : "Skip for now"}
          <ArrowRight className="size-3.5" />
        </button>
      )}
    </div>
  );
}
