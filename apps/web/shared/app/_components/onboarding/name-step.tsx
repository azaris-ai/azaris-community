"use client";

import { type FormEvent, type ReactNode, useState } from "react";
import { ArrowRight } from "lucide-react";

import { cn } from "@/lib/utils";
import { StepBody, StepButton, StepError, StepFace, StepNote, StepTitle } from "./step-chrome";

export interface NameStepColor {
  id: string;
  name: string;
  /** Any CSS color or gradient. */
  swatch: string;
}

/** The first step: what the first agent is called, and its color. */
export function NameStep({
  initialName,
  initialColor,
  colors = [],
  face,
  notice,
  saving = false,
  error,
  onCreate,
  importLine,
  onImporting,
  children,
}: {
  /** What it is called until somebody types. */
  initialName: string;
  initialColor?: string;
  colors?: NameStepColor[];
  /** The agent's face, 92 px, in the color chosen. */
  face: (color?: string) => ReactNode;
  /** Between the title and the name. */
  notice?: ReactNode;
  saving?: boolean;
  error?: string | null;
  onCreate: (name: string, options: { color?: string; importing: boolean }) => void;
  /** The question before "Bring it over". Without it there is no import. */
  importLine?: string;
  /** They chose to bring an agent over, or not to after all. */
  onImporting?: (importing: boolean) => void;
  /** Under everything else. */
  children?: ReactNode;
}) {
  const [typed, setName] = useState<string>();
  const name = typed ?? initialName;
  const [color = initialColor, setColor] = useState<string>();
  const [importing, setImporting] = useState(false);
  const [missing, setMissing] = useState(false);
  const wanted = name.trim();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setMissing(!wanted);
    if (wanted) onCreate(wanted, { color, importing });
  }

  return (
    <StepBody>
      <StepFace>{face(color)}</StepFace>
      <StepTitle className="mt-6" title="Name your agent" sub="It’s the one you’ll talk to most. You can add more agents later." />
      {notice}
      <form onSubmit={submit} className="mt-8 flex w-full flex-col items-center gap-4">
        <div className="relative w-full text-[16px] font-medium">
          <input
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setMissing(false);
            }}
            disabled={saving}
            maxLength={60}
            autoComplete="off"
            spellCheck={false}
            aria-label="Agent name"
            className="peer h-12 w-full rounded-xl border border-border bg-card/60 px-4 text-center text-foreground caret-primary outline-none transition-colors focus:border-primary/60 disabled:opacity-50"
          />
          {/* A caret after the name shows that it can be changed, without
              focusing the field and raising a phone's keyboard. */}
          <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden px-4 peer-focus:hidden peer-disabled:hidden">
            <span className="relative whitespace-pre text-transparent">
              {name}
              <span className="absolute left-full top-1/2 ml-0.5 h-5 w-0.5 -translate-y-1/2 rounded-full bg-primary motion-safe:animate-[name-caret_1.1s_step-end_infinite]" />
              <style>{`@keyframes name-caret { 50% { opacity: 0; } }`}</style>
            </span>
          </div>
        </div>

        {colors.length > 0 && (
          <div role="radiogroup" aria-label="Color" className="flex flex-wrap items-center justify-center gap-1">
            {colors.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={c.id === color}
                aria-label={c.name}
                title={c.name}
                disabled={saving}
                onClick={() => setColor(c.id)}
                className={cn(
                  "flex size-8 items-center justify-center rounded-full border-2 transition-colors",
                  c.id === color ? "border-foreground/80" : "border-transparent hover:border-foreground/25",
                )}
              >
                <span className="size-5 rounded-full" style={{ background: c.swatch }} />
              </button>
            ))}
          </div>
        )}

        {(missing || error) && <StepError>{missing ? "Your agent needs a name." : error}</StepError>}

        <StepButton submit busy={saving} className="mt-2">
          <span className="truncate">{saving ? "Creating…" : `Create ${wanted || "your agent"}`}</span>
          {!saving && <ArrowRight />}
        </StepButton>

        {importLine && (
          <StepNote>
            {importing ? "Next you’ll bring over an agent you already have. " : `${importLine} `}
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setImporting(!importing);
                onImporting?.(!importing);
              }}
            >
              {importing ? "Start fresh instead" : "Bring it over"}
            </button>
          </StepNote>
        )}
        {children}
      </form>
    </StepBody>
  );
}
