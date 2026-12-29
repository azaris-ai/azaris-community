"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AlertCircle, Calendar, CheckCircle2, ChevronDown, Code, FolderOpen, Globe, Loader2, MessageSquare, Monitor, Plus, SquareTerminal, X } from "lucide-react";

import { macApp, terminalTabNote } from "@/lib/edition";
import { CHROME_EXTENSION_URL, type MacActivityRow, type MacBridge, type MacPatch, type MacPermissionKind, type MacView } from "@/lib/mac-view";
import { cn } from "@/lib/utils";

// Settings → Your computer, inside the desktop app: this Mac's own controls
// (lib/mac-view.ts), kept on the Mac. Written for owners who aren't technical:
// one row per everyday thing an agent can do, in plain words, with macOS
// permissions mentioned only when one is missing. Approvals and the app's
// housekeeping sit quietly below. Turning anything on is confirmed by the app
// in a native dialog, so a click here can be refused there.

const DECISION: Record<string, string> = { asked: "you allowed it", "allowed-by-rule": "always allowed", "not-asked": "asking is off", declined: "you said no", timeout: "no answer" };

/** Off for now: no server offers local_code_*. */
const SHOW_CLAUDE_CODE = false;

export function statusText(v: MacView): string {
  if (!v.paired) return v.status === "Paused" ? "Paused, and not connected to your account." : "Not connected to your account yet.";
  if (v.paused) return "Paused. Your agents can't use this Mac until you resume.";
  switch (v.status) {
    case "Connected":
      return "Connected. Your agents can use it while it's awake.";
    case "Offline":
      return "Reconnecting…";
    default:
      return v.status;
  }
}

export function MacStatusLine({ view }: { view: MacView }) {
  const on = view.paired && !view.paused && view.status === "Connected";
  return (
    <span className="flex items-center gap-2">
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", on ? "bg-emerald-500" : view.paused ? "bg-amber-500" : "bg-muted-foreground/40")} />
      {statusText(view)}
    </span>
  );
}

export const secondary =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50";

const textLink = "text-[13px] font-medium text-primary hover:underline disabled:opacity-50";

export function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn(
        "relative h-6 w-11 shrink-0 rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-40",
        on ? "border-primary/60 bg-primary" : "border-border bg-muted/60 hover:bg-muted",
      )}
    >
      <span className={cn("absolute top-0.5 size-4.5 rounded-full bg-background shadow transition-[left]", on ? "left-[calc(100%-1.25rem)]" : "left-0.5")} />
    </button>
  );
}

/** A group's heading: sentence case, the group's question in plain words. */
export function SectionTitle({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="pt-8 pb-2">
      <h3 className="text-[15px] font-semibold text-foreground">{children}</h3>
      {hint && <p className="mt-0.5 text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** One thing agents can do: icon, name, one plain line, its switch, and what belongs to it underneath. */
function Capability({
  icon,
  label,
  hint,
  on,
  disabled,
  onChange,
  children,
}: {
  icon: ReactNode;
  label: string;
  hint: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex gap-4 py-4">
      <span aria-hidden className={cn("mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl", on ? "bg-primary/10 text-primary" : "bg-muted/60 text-muted-foreground")}>
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[14px] font-medium text-foreground">{label}</p>
            <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{hint}</p>
          </div>
          <Switch label={label} on={on} disabled={disabled} onChange={onChange} />
        </div>
        {children && <div className="mt-3 space-y-3">{children}</div>}
      </div>
    </div>
  );
}

/** A plain setting on one line (approvals, the app). */
function SettingLine({ label, hint, on, disabled, onChange }: { label: string; hint?: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3.5">
      <div className="min-w-0">
        <p className="text-[14px] text-foreground">{label}</p>
        {hint && <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{hint}</p>}
      </div>
      <Switch label={label} on={on} disabled={disabled} onChange={onChange} />
    </div>
  );
}

/** A switch that's on but missing a macOS permission: one line and one button. */
function NeedsPermission({ text, onSetUp, disabled, note }: { text: string; onSetUp: () => void; disabled: boolean; note?: string }) {
  return (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-[13px] text-foreground">
          <AlertCircle className="size-4 shrink-0 text-amber-500" aria-hidden />
          {text}
        </p>
        <button type="button" disabled={disabled} onClick={onSetUp} className={secondary}>
          Set up
        </button>
      </div>
      {note && <p className="mt-2 pl-6 text-[12px] leading-5 text-muted-foreground">{note}</p>}
    </div>
  );
}

/** Content that opens on demand. */
function Disclosure({ label, children, onOpen }: { label: string; children: ReactNode; onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="py-3.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        className="flex w-full items-center justify-between gap-3 text-left text-[14px] text-foreground"
      >
        {label}
        <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="mt-3">{children}</div>}
    </div>
  );
}

const APP_NAMES: Record<string, string> = { mail: "Mail", calendar: "Calendar", contacts: "Contacts", notes: "Notes", reminders: "Reminders" };

function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** This Mac's view from the app, and the calls that change it. No bridge
 * (a browser): no view, and the calls do nothing. */
export function useMacView(bridge: MacBridge | null) {
  const [view, setView] = useState<MacView | null>(null);
  // The app has answered the first read (with a view or without one).
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.mac
      .get()
      .then((v) => live && v && setView(v))
      .catch(() => {})
      .finally(() => live && setLoaded(true));
    // An old app hands back no unsubscribe: its listener lives as long as the
    // page, and `live` keeps it quiet.
    const off = bridge.mac.onChange((v) => live && setView(v));
    return () => {
      live = false;
      if (typeof off === "function") off();
    };
  }, [bridge]);
  async function run(fn: () => Promise<MacView | null>) {
    setBusy(true);
    try {
      const v = await fn();
      if (v) setView(v);
    } finally {
      setBusy(false);
    }
  }
  return {
    view,
    loaded,
    busy,
    run,
    update: (patch: MacPatch) => run(async () => (bridge ? bridge.mac.update(patch) : null)),
    openPermission: (kind: MacPermissionKind) => {
      const open = bridge?.mac.openPermission;
      if (open) void run(() => open(kind));
    },
  };
}

export type MacControls = ReturnType<typeof useMacView>;

/** First run: until this Mac is connected and an agent may use it. */
export function GettingStarted({ paired, onConnect }: { paired: boolean; agentsOn: number; onConnect: () => void }) {
  return (
    <div className="mt-5 rounded-xl bg-primary/[0.07] px-4 py-3.5">
      <p className="text-[14px] font-medium text-foreground">{paired ? "One more step" : "Almost there"}</p>
      <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">
        {paired ? "Turn on an agent below to let it use this Mac." : "Connect this Mac to your account, then choose which agents can use it."}
      </p>
      {!paired && (
        <button type="button" onClick={onConnect} className={cn(secondary, "mt-3")}>
          Connect this Mac
        </button>
      )}
    </div>
  );
}

/**
 * What agents can do on this Mac, when they ask you, and the app: grouped,
 * each permission mentioned only when it's missing. `footer` goes last (the
 * card's Disconnect).
 */
export function MacSections({ bridge, mac, footer, agents }: { bridge: MacBridge; mac: MacControls; footer?: ReactNode; agents?: { id: string; name: string }[] }) {
  const { view, busy, run, update, openPermission } = mac;
  const [activity, setActivity] = useState<MacActivityRow[] | null>(null);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [chromeMore, setChromeMore] = useState(false);
  const [addingChrome, setAddingChrome] = useState(false);
  if (!view) return null;
  const canSetUp = !busy && !!bridge.mac.openPermission;
  const apps = view.permissions?.apps;
  const loadActivity = () => void bridge.mac.activity().then((rows) => setActivity(rows ?? []));

  const filesOn = view.readFiles || view.changeFiles;
  const folders = view.roots.map((r) => r.path.replace(/^~\//, ""));
  const screenMissing = view.permissions
    ? [view.permissions.screenRecording ? null : "screenRecording", view.permissions.accessibility ? null : "accessibility"].filter((k): k is MacPermissionKind => k !== null)
    : [];
  const appsMissing = apps ? (Object.keys(APP_NAMES) as MacPermissionKind[]).filter((k) => apps[k] !== "granted") : [];
  const messagesMissing = apps ? (["fullDiskAccess", "messages"] as MacPermissionKind[]).filter((k) => apps[k] !== "granted") : [];
  const setAutoSend = bridge.mac.setAutoSend;
  const autoSend = view.autoSend;
  // Undefined on older apps, which always ask.
  const asks = view.askFirst !== false;

  return (
    <div>
      <SectionTitle
        hint={
          !asks
            ? "Agents use whatever is on here without asking you."
            : view.hostsAgents
              ? "Looking never asks. Anything that changes something asks you first, except on websites for agents that run on this Mac."
              : "Looking never asks. Anything that changes something asks you first."
        }
      >
        What they can do
      </SectionTitle>
      <div className="divide-y divide-border/60">
        <Capability
          icon={<FolderOpen className="size-4.5" />}
          label="Files"
          hint={folders.length ? `In ${listWords(folders)}.` : "No folders shared yet."}
          on={filesOn}
          disabled={busy}
          onChange={(on) => void update(on ? { readFiles: true } : { readFiles: false, changeFiles: false })}
        >
          {filesOn && (
            <>
              <div role="radiogroup" aria-label="What agents can do with files" className="inline-flex rounded-lg border border-border p-0.5">
                {[
                  { label: "Look only", value: false },
                  { label: "Look and change", value: true },
                ].map((o) => (
                  <button
                    key={o.label}
                    type="button"
                    role="radio"
                    aria-checked={view.changeFiles === o.value}
                    disabled={busy}
                    onClick={() => void update({ readFiles: true, changeFiles: o.value })}
                    className={cn(
                      "h-8 rounded-md px-3 text-[13px] transition-colors",
                      view.changeFiles === o.value ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <div>
                <button type="button" aria-expanded={foldersOpen} onClick={() => setFoldersOpen(!foldersOpen)} className={textLink}>
                  {foldersOpen ? "Done" : "Choose folders"}
                </button>
                {foldersOpen && (
                  <ul className="mt-2 space-y-1">
                    {view.roots.map((r) => (
                      <li key={r.path} className="flex items-center justify-between gap-3 rounded-lg px-1 py-1.5">
                        <span className="min-w-0 truncate text-[13px] text-foreground">
                          {r.path}
                          {r.missing && <span className="ml-1.5 text-muted-foreground">(can&apos;t find it)</span>}
                        </span>
                        <button
                          type="button"
                          aria-label={`Stop sharing ${r.path}`}
                          disabled={busy}
                          onClick={() => void run(() => bridge.mac.removeFolder(r.path))}
                          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                        >
                          <X className="size-3.5" />
                        </button>
                      </li>
                    ))}
                    <li>
                      <button type="button" disabled={busy} onClick={() => void run(() => bridge.mac.addFolder())} className={cn(textLink, "flex items-center gap-1 px-1 py-1.5")}>
                        <Plus className="size-3.5" />
                        Add folder
                      </button>
                    </li>
                  </ul>
                )}
              </div>
            </>
          )}
        </Capability>

        {view.browserService && (
          <Capability
            icon={<Globe className="size-4.5" />}
            label="Websites"
            // Agents running on this Mac drive Chrome themselves and don't ask.
            hint={
              view.chromeInstalled === false && !view.chromeAvailable
                ? "Needs Google Chrome. Install it, then open Azaris again."
                : `${view.extensionConnected ? "In your own Chrome, signed in as you." : "In a separate Chrome window with a copy of your logins."} ${
                    !asks ? "" : view.hostsAgents ? "Agents that run on this Mac click and type without asking; the rest ask you first." : "Clicks and typing ask you first."
                  }`.trim()
            }
            on={view.chrome}
            disabled={busy || !(view.chromeAvailable || view.chromeInstalled)}
            // With neither Chrome ready, on means Agent Chrome too: the app asks once for both.
            onChange={(on) => void update(on && !view.chromeAvailable ? { chrome: true, agentChrome: true } : { chrome: on })}
          >
            {/* Agents running ON this Mac browse with their own browser tools
                (Hermes's, over CDP) in one of two Chromes; the owner picks. */}
            {view.hostsAgents && view.everydayChrome !== undefined && (
              <div className="space-y-2 rounded-lg border border-border px-3.5 py-3">
                <p className="text-[13px] font-medium text-foreground">Agents running on this Mac browse in</p>
                <div role="radiogroup" aria-label="Where agents on this Mac browse" className="inline-flex rounded-lg border border-border p-0.5">
                  {[
                    { label: "Agent Chrome", value: false },
                    { label: "Your Chrome", value: true },
                  ].map((o) => (
                    <button
                      key={o.label}
                      type="button"
                      role="radio"
                      aria-checked={view.everydayChrome === o.value}
                      disabled={busy}
                      onClick={() => void update({ everydayChrome: o.value })}
                      className={cn(
                        "h-8 rounded-md px-3 text-[13px] transition-colors",
                        view.everydayChrome === o.value ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
                <p className="text-[12px] leading-5 text-muted-foreground">
                  {!view.everydayChrome
                    ? "A separate Chrome window with a copy of your logins, so your own tabs stay yours. Watch it from the Browser panel."
                    : view.extensionConnected
                      ? "The Azaris tab group in the Chrome you use, signed in as you. Chrome shows its debugging bar while they work."
                      : "Add Azaris for Chrome below. Until it's connected they use Agent Chrome."}
                </p>
              </div>
            )}
            {view.chrome && view.extensionConnected && (
              <p className="flex items-center gap-1.5 text-[13px] text-foreground">
                <CheckCircle2 className="size-4 text-emerald-500" aria-hidden />
                Your own Chrome is connected.
              </p>
            )}
            {/* The extension is the step owners miss: a row of its own with a
                button, not a link beside More options.
                It flips to connected by itself (the app's onChange). */}
            {(view.chrome || view.everydayChrome) && !view.extensionConnected && (
              <div className="rounded-lg border border-border px-3.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="text-[13px] font-medium text-foreground">Use your own Chrome</p>
                    <p className="text-[12px] leading-5 text-muted-foreground">
                      Add Azaris for Chrome so agents work in the Chrome you already use, signed in everywhere you are.
                    </p>
                  </div>
                  {bridge.mac.addChromeExtension ? (
                    <button
                      type="button"
                      onClick={() => {
                        setAddingChrome(true);
                        void bridge.mac.addChromeExtension!();
                      }}
                      className={secondary}
                    >
                      Add to Chrome
                    </button>
                  ) : (
                    <a href={CHROME_EXTENSION_URL} target="_blank" rel="noreferrer" onClick={() => setAddingChrome(true)} className={secondary}>
                      Add to Chrome
                    </a>
                  )}
                </div>
                {addingChrome && (
                  <p className="mt-2 text-[12px] leading-5 text-muted-foreground">
                    In Chrome, click Add to Chrome, then Add extension. Chrome warns that it can read and change your data on websites: that&apos;s
                    how agents click and type for you{view.hostsAgents || !asks ? "." : ", and they still ask you first."} This updates by itself once it&apos;s added.
                  </p>
                )}
              </div>
            )}
            {view.chrome && !view.extensionConnected && (
              <button type="button" aria-expanded={chromeMore} onClick={() => setChromeMore(!chromeMore)} className="text-[13px] text-muted-foreground hover:text-foreground">
                {chromeMore ? "Fewer options" : "More options"}
              </button>
            )}
            {view.chrome && !view.extensionConnected && chromeMore && (
              <div className="space-y-3 rounded-lg bg-muted/40 px-3.5 py-3">
                <div className="flex items-center justify-between gap-4">
                  <p className="text-[13px] leading-5 text-foreground">
                    A separate Chrome window for agents
                    <span className="block text-[12px] text-muted-foreground">Starts with a copy of your logins, so your own tabs stay yours.</span>
                  </p>
                  <Switch label="Agent Chrome" on={view.agentChrome} disabled={busy} onChange={(on) => void update({ agentChrome: on })} />
                </div>
                {view.agentChrome && (
                  <button type="button" disabled={busy} onClick={() => void run(() => bridge.mac.reimportChrome())} className={textLink}>
                    Copy my logins again
                  </button>
                )}
                {view.agentChromeNotice && <p className="text-[12px] text-muted-foreground">{view.agentChromeNotice}</p>}
              </div>
            )}
          </Capability>
        )}

        {view.screen !== undefined && (
          <Capability
            icon={<Monitor className="size-4.5" />}
            label="Your screen"
            hint={`See your screen and use your Mac's apps.${asks ? " Clicks and typing ask you first." : ""}`}
            on={view.screen}
            disabled={busy}
            onChange={(on) => void update({ screen: on })}
          >
            {view.screen && screenMissing.length > 0 && (
              <NeedsPermission
                text="Your Mac needs your OK in System Settings."
                note={`After turning on Screen Recording, quit and reopen ${macApp}.`}
                disabled={!canSetUp}
                onSetUp={() => openPermission(screenMissing[0]!)}
              />
            )}
          </Capability>
        )}

        {view.macApps !== undefined && (
          <Capability
            icon={<Calendar className="size-4.5" />}
            label="Mail and Calendar"
            hint={`Also Contacts, Notes and Reminders.${asks ? " Writing, sending and adding things asks you first." : ""}`}
            on={view.macApps}
            disabled={busy}
            onChange={(on) => void update({ macApps: on })}
          >
            {view.macApps && appsMissing.length > 0 && (
              <NeedsPermission
                text={`${listWords(appsMissing.map((k) => APP_NAMES[k]!))} ${appsMissing.length === 1 ? "needs" : "need"} your OK.`}
                disabled={!canSetUp}
                onSetUp={() => openPermission(appsMissing[0]!)}
              />
            )}
          </Capability>
        )}

        {view.messages !== undefined && (
          <Capability
            icon={<MessageSquare className="size-4.5" />}
            label="Text messages"
            hint={!asks ? "Read your texts and send them." : autoSend?.length ? "Read your texts and send them. Agents you allow below send without asking; the rest ask you first." : "Read your texts, and send ones you approve. Every text asks you first."}
            on={view.messages}
            disabled={busy}
            onChange={(on) => void update({ messages: on })}
          >
            {asks && view.messages && setAutoSend && autoSend && agents && agents.length > 0 && (
              <div className="mt-3 space-y-1">
                <p className="text-[13px] font-medium text-foreground">Send without asking</p>
                <p className="text-[12px] leading-5 text-muted-foreground">
                  Texts go out from your number without your OK, up to 20 an hour per agent, and you get a notification for each one. Something an agent reads could trick it into texting someone, so only allow agents you trust.
                </p>
                <ul className="pt-1">
                  {agents.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3 py-1.5">
                      <p className="min-w-0 truncate text-[13px] text-foreground">{a.name}</p>
                      <Switch
                        label={`${a.name} sends texts without asking`}
                        on={autoSend.includes(a.id)}
                        disabled={busy}
                        onChange={(on) => void run(() => setAutoSend(a.id, a.name, on))}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {view.messages && messagesMissing.length > 0 && (
              <NeedsPermission
                text="Your Mac needs your OK in System Settings."
                note={messagesMissing.includes("fullDiskAccess") ? `Turn on ${macApp} under Full Disk Access, then quit and reopen it.` : undefined}
                disabled={!canSetUp}
                onSetUp={() => openPermission(messagesMissing[0]!)}
              />
            )}
          </Capability>
        )}

        {view.terminal !== undefined && (
          <Capability
            icon={<SquareTerminal className="size-4.5" />}
            label="Terminal"
            hint={`Agents run commands in your shell on this Mac${asks ? ", asking you first" : ""}.${terminalTabNote}`}
            on={view.terminal}
            disabled={busy}
            onChange={(on) => void update({ terminal: on })}
          />
        )}

        {SHOW_CLAUDE_CODE && view.code !== undefined && (
          <Capability
            icon={<Code className="size-4.5" />}
            label="Claude Code"
            hint="Hand coding work to your own Claude Code, on your Claude account."
            on={view.code}
            disabled={busy}
            onChange={(on) => void update({ code: on })}
          />
        )}
      </div>

      <SectionTitle>When agents ask you</SectionTitle>
      <div className="divide-y divide-border/60">
        {view.askFirst !== undefined && (
          <SettingLine
            label="Ask before agents act on this Mac"
            hint={
              view.askFirst
                ? "Turn this off and nothing asks: commands, clicks and typing, files, email and texts."
                : "Off: agents run commands, click, type, change files and send email and texts without asking. What they did is under This app."
            }
            on={view.askFirst}
            disabled={busy}
            onChange={(on) => void update({ askFirst: on })}
          />
        )}
        {asks && view.remoteApprovals !== undefined && (
          <SettingLine
            label="Answer from your phone too"
            hint="Requests also show in the agent's chat, so you can answer away from this Mac."
            on={view.remoteApprovals}
            disabled={busy}
            onChange={(on) => void update({ remoteApprovals: on })}
          />
        )}
        <Disclosure label={view.rules.length ? `Things you always allow (${view.rules.length})` : "Things you always allow"}>
          {view.rules.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">Nothing yet. When you choose Always allow on a request, it shows here.</p>
          ) : (
            <ul className="space-y-1">
              {view.rules.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-1.5">
                  <p className="min-w-0 text-[13px] text-foreground">
                    {r.agentName} {r.label}
                  </p>
                  <button type="button" disabled={busy} onClick={() => void run(() => bridge.mac.revokeRule(r.id))} className={secondary}>
                    Stop allowing
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Disclosure>
      </div>

      <SectionTitle>This app</SectionTitle>
      <div className="divide-y divide-border/60">
        {view.launchAtLoginSupported && (
          <SettingLine label="Open when you log in to your Mac" on={view.launchAtLogin} disabled={busy} onChange={(on) => void update({ launchAtLogin: on })} />
        )}
        <Disclosure label="What agents did on this Mac" onOpen={loadActivity}>
          {activity === null ? (
            <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Loading…
            </p>
          ) : activity.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">Nothing yet.</p>
          ) : (
            <>
              <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto">
                {[...activity].reverse().slice(0, 50).map((a, i) => (
                  <li key={`${a.ts}-${i}`} className="py-2 text-[12px] leading-5">
                    <span className="text-foreground">{a.agent_name || "Agent"}</span> <span className="font-mono text-muted-foreground">{a.tool}</span>
                    <span className={a.outcome === "ok" ? "text-emerald-600 dark:text-emerald-400" : "text-red-500 dark:text-red-400"}>
                      {" "}
                      {a.outcome === "ok" ? "done" : a.message ? `${a.outcome}: ${a.message}` : a.outcome}
                    </span>
                    {a.decision && <span className="text-muted-foreground"> ({DECISION[a.decision] ?? a.decision})</span>}
                    <span className="block text-muted-foreground">{new Date(a.ts).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
              <button type="button" onClick={loadActivity} className={cn(secondary, "mt-3")}>
                Refresh
              </button>
            </>
          )}
        </Disclosure>
        {footer && <div className="pt-4">{footer}</div>}
      </div>
    </div>
  );
}

/**
 * This Mac on its own: before it's connected, or when the account's paired
 * Mac is another one. `agentsOn`: agents allowed to use the paired Mac, or
 * null while they load. `canConnect`: false on a seat in someone's team, where
 * only the account's owner may connect a Mac.
 */
export function ThisMacPanel({ bridge, agentsOn = null }: { bridge: MacBridge; agentsOn?: number | null }) {
  return <ThisMacStandalone bridge={bridge} mac={useMacView(bridge)} agentsOn={agentsOn} />;
}

export function ThisMacStandalone({
  bridge,
  mac,
  agentsOn = null,
  canConnect = true,
  agents,
}: {
  bridge: MacBridge;
  mac: MacControls;
  agentsOn?: number | null;
  canConnect?: boolean;
  /** Who may be allowed to send texts without asking. */
  agents?: { id: string; name: string }[];
}) {
  const { view, busy, update } = mac;
  if (!view) {
    return (
      <div className="flex items-center gap-2 py-2 text-[13px] text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" /> Loading this Mac…
      </div>
    );
  }
  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[17px] font-semibold text-foreground">This Mac</p>
          <div className="mt-1 text-[13px] text-muted-foreground">
            <MacStatusLine view={view} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* A pause outlasts the connection: agents that run on this Mac stay off its Chrome until it's resumed. */}
          {(view.paired || view.status === "Paused") && (
            <button type="button" disabled={busy} onClick={() => void update({ paused: !view.paused })} className={secondary}>
              {view.paused ? "Resume" : "Pause"}
            </button>
          )}
          {!view.paired && canConnect && (
            <button type="button" onClick={() => void bridge.mac.connect()} className="inline-flex h-9 items-center rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground hover:bg-primary/90">
              Connect this Mac
            </button>
          )}
        </div>
      </div>
      {view.notice && <p className="mt-3 text-[13px] text-amber-600 dark:text-amber-400">{view.notice}</p>}
      {canConnect && agentsOn !== null && !(view.paired && agentsOn > 0) && <GettingStarted paired={view.paired} agentsOn={agentsOn} onConnect={() => void bridge.mac.connect()} />}
      <MacSections bridge={bridge} mac={mac} agents={agents} />
    </div>
  );
}
