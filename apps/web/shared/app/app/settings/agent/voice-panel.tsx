"use client";

import Link from "next/link";
import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { OverlaysOnBody } from "@/app/_components/ui/overlay-host";
import {
  MAX_SPEAK_WORDS,
  SPEAK_PROGRESS,
  SPEAK_REPLIES,
  SPEAK_THINKING,
  type SpeakChoices,
} from "@/lib/speak-choices";

// How an agent sounds and listens: Agent settings → Voice, and the voice
// settings over a call. The product gives the languages, the voices for the
// language chosen, and what saving does.

export interface VoiceOption {
  value: string;
  label: string;
  disabled?: boolean;
}

const selectClass =
  "mt-1.5 h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-primary/60 disabled:opacity-50 pointer-coarse:text-[16px]";

export function VoicePanel({
  value,
  onChange,
  languages,
  voices,
  sample,
  children,
  busy,
  onSave,
  notice,
  voicesHref,
  newTab,
  onLeave,
}: {
  value: SpeakChoices;
  /** The next choices. A new language comes with the voice it starts on. */
  onChange: (next: Partial<SpeakChoices>) => void;
  languages: VoiceOption[];
  voices: VoiceOption[];
  /** A button beside the voice that plays it. */
  sample?: ReactNode;
  /** More about voice, between the first choices and More options. */
  children?: ReactNode;
  busy: boolean;
  onSave: () => void;
  notice?: { error: boolean; text: string } | null;
  /** Where the owner adds voices of their own. */
  voicesHref: string;
  /** Shown over a call: the link opens a new tab, so the call carries on. */
  newTab?: boolean;
  onLeave?: () => void;
}) {
  const voiceId = useId();
  const select = <Key extends "replies" | "progress" | "thinking">(
    key: Key,
    label: string,
    options: { value: SpeakChoices[Key]; label: string; hint?: string }[],
    hint?: string,
  ) => (
    <Field label={label} hint={hint ?? options.find((o) => o.value === value[key])?.hint}>
      <select
        aria-label={label}
        className={selectClass}
        disabled={busy}
        value={value[key]}
        onChange={(event) => onChange({ [key]: event.target.value } as Partial<SpeakChoices>)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );

  return (
    <div className="@container">
      <div className="space-y-7">
        <VoiceGroup title="Speak">
          <div className="grid gap-4 @md:grid-cols-2">
            <Field label="Language" hint="The language you talk to it in.">
              <select
                aria-label="Speak language"
                className={selectClass}
                disabled={busy}
                value={value.language}
                onChange={(event) => onChange({ language: event.target.value })}
              >
                <Options options={languages} />
              </select>
            </Field>
            <div className="text-[13px] text-muted-foreground">
              <label htmlFor={voiceId}>Voice</label>
              <div className="flex items-end gap-2">
                <select
                  id={voiceId}
                  aria-label="Speech voice"
                  className={selectClass}
                  disabled={busy}
                  value={value.voice}
                  onChange={(event) => onChange({ voice: event.target.value })}
                >
                  <Options options={voices} />
                </select>
                {sample}
              </div>
            </div>
          </div>
          {/* Quick or full is the choice people feel on every call, so it
              sits with the language and the voice, not under More options.
              So does what it says while it works. */}
          <div className="mt-4 grid gap-4 @md:grid-cols-2">
            {select("replies", "Voice replies", SPEAK_REPLIES)}
            {select("progress", "While it works", SPEAK_PROGRESS)}
          </div>
        </VoiceGroup>

        {/* The box above is a container, and a menu in here would keep to it. */}
        {children && <OverlaysOnBody.Provider value>{children}</OverlaysOnBody.Provider>}

        {/* Tuning most people never touch: tucked away so the card reads
            as "pick a language and a voice". */}
        <details className="group rounded-xl border border-border">
          <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[13px] font-medium text-foreground [&::-webkit-details-marker]:hidden">
            More options
            <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-4 border-t border-border px-4 pb-4 pt-4">
            <div className="grid gap-4 @md:grid-cols-2">
              {select("thinking", "Thinking in Speak", SPEAK_THINKING, "More thinking means slower replies.")}
            </div>
            <Field
              label="Words to listen for"
              hint={`Names or jargon it might mishear, one per line (up to ${MAX_SPEAK_WORDS}).`}
            >
              <textarea
                aria-label="Words to listen for"
                rows={3}
                className={`${selectClass} h-auto resize-y py-2 font-mono text-[13px] leading-relaxed`}
                disabled={busy}
                placeholder={"Acme Corp\nLucius\nEBITDA"}
                value={value.words.join("\n")}
                onChange={(event) => onChange({ words: event.target.value ? event.target.value.split("\n") : [] })}
              />
            </Field>
          </div>
        </details>

        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            disabled={busy}
            onClick={onSave}
            className="h-9 rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {busy ? "Saving…" : "Save"}
          </button>
          <Link
            href={voicesHref}
            target={newTab ? "_blank" : undefined}
            onClick={onLeave}
            className="text-[12px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Add your own voices
          </Link>
        </div>
      </div>
      {notice && (
        <p
          role={notice.error ? "alert" : "status"}
          className={`mt-4 text-sm ${notice.error ? "text-destructive" : "text-muted-foreground"}`}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}

function Options({ options }: { options: VoiceOption[] }) {
  return options.map((option) => (
    <option key={option.value} value={option.value} disabled={option.disabled}>
      {option.label}
    </option>
  ));
}

export function VoiceGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-3 text-[13px] font-semibold text-foreground">{title}</h3>
      {children}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block text-[13px] text-muted-foreground">
      {label}
      {children}
      {hint && <span className="mt-1.5 block text-[12px] text-muted-foreground/80">{hint}</span>}
    </label>
  );
}
