"use client";

import { Check, Loader2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import {
  browserTimeZone,
  listTimeZones,
  searchTimeZones,
  zoneDate,
  zoneOffset,
  zoneParts,
  zoneTime,
  type AccountTimeZone,
} from "@/lib/zones";
import { SettingsSection } from "./section";

// Settings → Time zone: the clock the owner's agents run routines on and
// tell times by. The owner either follows their devices, or picks one zone
// that stays put. The product keeps the choice and tells the agents.
//
// The big clock is the point of the page: it shows the time the agents
// will use, for the zone selected here, before and after saving.

type Mode = "devices" | "fixed";

/** The rail's one-word state: the city the agents' clock is on. */
export type TimeZoneSummary = { label: string; missing: boolean } | null;

export function TimeZonePanel({
  load,
  save: store,
  onSummaryChange,
}: {
  /** Read the clock. The same function every time, or it is read again. */
  load: (signal: AbortSignal) => Promise<AccountTimeZone>;
  /** Fix a zone, or "" to follow the owner's devices. Its error is shown. */
  save: (zone: string) => Promise<AccountTimeZone>;
  onSummaryChange?: (s: TimeZoneSummary) => void;
}) {
  const [saved, setSaved] = useState<AccountTimeZone | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<Mode>("devices");
  const [pick, setPick] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const now = useMinuteClock();

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(false);
    void load(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setSaved(data);
        setMode(data.chosen ? "fixed" : "devices");
        setPick(data.chosen);
      },
      () => {
        if (!controller.signal.aborted) setLoadError(true);
      },
    );
    return () => controller.abort();
  }, [load, attempt]);

  useEffect(() => {
    if (!onSummaryChange || !saved) return;
    onSummaryChange(saved.zone ? { label: zoneParts(saved.zone).city, missing: false } : { label: "Not set", missing: true });
  }, [saved, onSummaryChange]);

  // What the agents would use with the choice as it stands on screen.
  const draftZone = mode === "fixed" ? pick : (saved?.captured ?? "");
  const shownZone = draftZone || "UTC";
  const dirty =
    saved !== null && (mode === "fixed" ? pick !== "" && pick !== saved.chosen : saved.chosen !== "");

  async function save() {
    if (!saved || !dirty || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const out = await store(mode === "fixed" ? pick : "");
      setSaved(out);
      setMode(out.chosen ? "fixed" : "devices");
      setPick(out.chosen);
      setNotice({ error: false, text: savedText(out) });
    } catch (err) {
      setNotice({
        error: true,
        text: err instanceof Error && err.message ? err.message : "Your time zone wasn't saved. Check your connection and try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <SettingsSection title="Time zone">
        <p className="text-[13px] text-muted-foreground">Your time zone couldn't be loaded.</p>
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="mt-3 inline-flex h-9 items-center rounded-lg border border-border px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50"
        >
          Try again
        </button>
      </SettingsSection>
    );
  }

  if (!saved) {
    return (
      <SettingsSection title="Time zone">
        <div className="h-[188px] animate-pulse rounded-lg bg-muted/30" aria-label="Loading your time zone" />
      </SettingsSection>
    );
  }

  const { city } = zoneParts(shownZone);
  const browser = browserTimeZone();

  return (
    <SettingsSection title="Time zone">
      {/* The clock the agents will keep, for the choice on screen. */}
      <div>
        <p className="font-semibold leading-none tracking-tight text-foreground tabular-nums text-[48px] sm:text-[64px]">
          {zoneTime(shownZone, now)}
        </p>
        <p className="mt-3 text-[15px] text-foreground">
          {zoneDate(shownZone, now)} in {city}
        </p>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {shownZone} <span className="tabular-nums">({zoneOffset(shownZone, now)})</span>
          {dirty && <span className="ml-2 text-amber-600 dark:text-amber-300">Not saved yet</span>}
        </p>
      </div>
      <p className="mt-4 max-w-prose text-[13px] leading-relaxed text-muted-foreground">
        {draftZone
          ? "Your agents run routines and tell you times on this clock."
          : "We don't know your time zone yet, so your agents use UTC. Choose one below."}
      </p>

      <fieldset className="mt-6 space-y-2">
        <legend className="sr-only">Where your time zone comes from</legend>
        <ModeOption
          checked={mode === "devices"}
          onSelect={() => {
            setMode("devices");
            setNotice(null);
          }}
          title="Follow my devices"
          text={
            saved.captured
              ? `Changes when you open Azaris on a phone or computer set to another zone. Last reported: ${zoneParts(saved.captured).city}.`
              : "Changes when you open Azaris on a phone or computer set to another zone. None has reported one yet."
          }
        />
        <ModeOption
          checked={mode === "fixed"}
          onSelect={() => {
            setMode("fixed");
            setNotice(null);
            if (!pick) setPick(saved.zone || browser || "");
          }}
          title="Always use one zone"
          text="Stays the same wherever you or your devices are."
        >
          {mode === "fixed" && (
            <div className="mt-3 space-y-2">
              <ZonePicker value={pick} onChange={setPick} now={now} />
              {browser && browser !== pick && (
                <button
                  type="button"
                  onClick={() => setPick(browser)}
                  className="text-[13px] text-primary underline-offset-4 hover:underline"
                >
                  Use this browser's zone ({zoneParts(browser).city})
                </button>
              )}
            </div>
          )}
        </ModeOption>
      </fieldset>

      <div className="@container mt-5">
        <div className="flex flex-col-reverse gap-3 @md:flex-row @md:items-center @md:justify-between">
          <p
            role="status"
            className={cn("min-h-5 text-[13px]", notice?.error ? "text-red-400" : "text-muted-foreground")}
          >
            {notice?.text}
          </p>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!dirty || busy}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            Save time zone
          </button>
        </div>
      </div>
    </SettingsSection>
  );
}

/** What a save did, in the owner's words. */
export function savedText(out: AccountTimeZone): string {
  const where = out.zone ? `${zoneParts(out.zone).city} time` : "UTC";
  const a = out.agents;
  if (!a) return "Saved.";
  if (a.updating === 0 && a.stopped === 0) return `Saved. New agents will use ${where}.`;
  const parts: string[] = [];
  if (a.updating > 0) parts.push(`${a.updating === 1 ? "Your agent switches" : "Your agents switch"} to ${where} now.`);
  if (a.stopped > 0) parts.push(`${a.stopped === 1 ? "A stopped agent switches" : "Stopped agents switch"} when ${a.stopped === 1 ? "it starts" : "they start"}.`);
  return `Saved. ${parts.join(" ")}`;
}

function ModeOption({
  checked,
  onSelect,
  title,
  text,
  children,
}: {
  checked: boolean;
  onSelect: () => void;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        "rounded-lg border p-3.5 transition-colors",
        checked ? "border-primary/50 bg-primary/[0.04]" : "border-border hover:bg-muted/30",
      )}
    >
      <label htmlFor={id} className="flex cursor-pointer items-start gap-3">
        <input
          id={id}
          type="radio"
          name="time-zone-mode"
          checked={checked}
          onChange={onSelect}
          className="mt-0.5 size-4 shrink-0 accent-primary"
        />
        <span className="min-w-0">
          <span className="block text-[14px] font-medium text-foreground">{title}</span>
          <span className="mt-0.5 block text-[13px] leading-relaxed text-muted-foreground">{text}</span>
        </span>
      </label>
      {children && <div className="pl-7">{children}</div>}
    </div>
  );
}

/** A searchable list of every zone: city, region, the time there, offset. */
function ZonePicker({ value, onChange, now }: { value: string; onChange: (zone: string) => void; now: Date }) {
  const all = useMemo(() => listTimeZones(), []);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const results = useMemo(() => searchTimeZones(query, all, now), [query, all, now]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  function choose(zone: string) {
    onChange(zone);
    setQuery("");
    setOpen(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((i) => Math.min(Math.max(i + step, 0), Math.max(results.length - 1, 0)));
    } else if (event.key === "Enter" && open && results[active]) {
      event.preventDefault();
      choose(results[active]);
    } else if (event.key === "Escape") {
      setOpen(false);
      setQuery("");
    }
  }

  const current = value ? zoneParts(value) : null;
  return (
    <div className="relative">
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
        aria-label="Time zone"
        value={open ? query : current ? `${current.city}${current.region ? `, ${current.region}` : ""}` : ""}
        placeholder="Search a city, like Stockholm, or an offset, like GMT+1"
        onFocus={() => {
          setOpen(true);
          setQuery("");
        }}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[14px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary/60 pointer-coarse:text-[16px]"
      />
      {open && (
        <ul
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label="Time zones"
          className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-border bg-popover py-1 shadow-lg"
        >
          {results.length === 0 && (
            <li className="px-3 py-2.5 text-[13px] text-muted-foreground">
              No time zone matches “{query}”. Try the nearest large city.
            </li>
          )}
          {results.map((zone, i) => {
            const { city, region } = zoneParts(zone);
            return (
              <li
                key={zone}
                id={`${listId}-${i}`}
                data-index={i}
                role="option"
                aria-selected={zone === value}
                // mousedown, not click: the input's blur would close the list first.
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(zone);
                }}
                onMouseMove={() => setActive(i)}
                className={cn(
                  "flex cursor-pointer items-center gap-3 px-3 py-2 text-[13px]",
                  i === active ? "bg-muted/60" : "",
                )}
              >
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-foreground">{city}</span>
                  {region && <span className="ml-2 text-muted-foreground">{region}</span>}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{zoneTime(zone, now)}</span>
                <span className="w-16 shrink-0 text-right tabular-nums text-muted-foreground/70">{zoneOffset(zone, now)}</span>
                <Check className={cn("size-3.5 shrink-0 text-primary", zone === value ? "opacity-100" : "opacity-0")} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Now, refreshed at each new minute. */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const d = new Date();
      setNow(d);
      timer = setTimeout(tick, 60_000 - (d.getSeconds() * 1000 + d.getMilliseconds()) + 50);
    };
    timer = setTimeout(tick, 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return now;
}
