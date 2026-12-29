"use client";

import { type ReactNode, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Trash2, Users } from "lucide-react";

import { api, ApiError } from "@/lib/api";
import { useAppContext } from "@/app/_hooks/app-context";
import { isTransitionalStatus } from "@/lib/agent-status";
import {
  splitTelegramIds,
  telegramAllowlist,
  telegramGroupIdsProblem,
  telegramGroupList,
  telegramIdsProblem,
} from "@/lib/telegram";
import { channelWords } from "@/app/app/integrations/channel-words";

import { cardButton, inputCls, Notice } from "./card-parts";
import type { ChannelRecord } from "./channel-card";
import { TelegramConnect, type TelegramPairingView } from "./telegram-connect";

// The Telegram tile's card: the guided setup while disconnected, then what is
// connected, who else may talk to the agent, and whether it answers every group
// message or only the ones that address it.
export function TelegramCard({
  agentId,
  agentName,
  record,
  onChanged,
  onPaired,
  onDone,
}: {
  agentId: string;
  agentName?: string;
  record?: ChannelRecord;
  onChanged: () => void | Promise<void>;
  /** Pairing schedules its own runtime pickup on the server. */
  onPaired: () => void | Promise<void>;
  /** "Got it" on the just-paired success pane — the host closes the card. */
  onDone?: () => void;
}) {
  const connected = record?.status === "connected";
  const name = agentName ?? "your agent";
  // Where connecting restarts the agent, the success pane says so, live, so nobody
  // messages it while it is still coming back.
  const { agents } = useAppContext();
  const agentStatus = agents.find((a) => a.id === agentId)?.status;

  // The pairing view carries what the integration row doesn't: the bot's
  // username and who it's paired to. Read-only GET — never mints codes.
  // pairingLoaded gates the people editor: until the view arrives the
  // owner's ID is unknown and would show up as one of the "other people".
  const [pairing, setPairing] = useState<TelegramPairingView | null>(null);
  const [pairingLoaded, setPairingLoaded] = useState(false);
  useEffect(() => {
    if (!connected || !agentId) return;
    let cancelled = false;
    api<TelegramPairingView>(
      `/api/agents/${encodeURIComponent(agentId)}/telegram/pairing`,
    )
      .then((view) => {
        if (!cancelled) setPairing(view);
      })
      .catch(() => {
        // Cosmetic only — the connected pane renders without it.
      })
      .finally(() => {
        if (!cancelled) setPairingLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [connected, agentId]);

  // Pairing just completed in THIS card: keep the celebratory line visible
  // after the refreshed record flips the card to its connected pane.
  const [justPaired, setJustPaired] = useState(false);
  // One settings save at a time: each writes the whole row, so overlapping
  // saves could put back what the other just changed.
  const [savingSetting, setSavingSetting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function disconnect() {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await api(
        `/api/agents/${encodeURIComponent(agentId)}/integrations/telegram`,
        { method: "DELETE" },
      );
      setJustPaired(false);
      setPairing(null);
      await onChanged();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Couldn't disconnect — try again.",
      );
    } finally {
      setDeleting(false);
    }
  }

  if (!connected) {
    return (
      <div className="flex flex-col gap-4">
        {record?.problem && <Notice tone="bad">{record.problem}</Notice>}
        <TelegramConnect
          agentId={agentId}
          agentName={name}
          onPaired={() => {
            setJustPaired(true);
            void onPaired();
          }}
        />
      </div>
    );
  }

  const botUsername = pairing?.bot_username;
  const tgUser = pairing?.telegram_user?.username;
  const ownerId = pairing?.telegram_user?.id ? String(pairing.telegram_user.id) : "";
  const allowedRaw = record?.config?.allowed_users;
  const allowed = splitTelegramIds(typeof allowedRaw === "string" ? allowedRaw : "");
  // Unset = off, the default.
  const addressedOnly = record?.config?.require_mention === "true";
  const freeRaw = record?.config?.free_response_chats;
  const freeResponseChats = splitTelegramIds(typeof freeRaw === "string" ? freeRaw : "");

  // Just paired in THIS card: a success message and "Got it", nothing else. What
  // can be changed is there the next time.
  if (justPaired) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
          <CheckCircle2 className="size-5 shrink-0 text-emerald-400" />
          <p className="text-[13px] leading-relaxed text-foreground">
            <strong>{name} just texted you.</strong> You&apos;re all set —
            that Telegram chat is yours, and only you can use it.
          </p>
        </div>
        {agentStatus && isTransitionalStatus(agentStatus) ? (
          <p className="flex items-center gap-2 text-[13px] leading-relaxed text-muted-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin" />
            {name} is restarting to pick up Telegram — give it a moment
            before you message it.
          </p>
        ) : agentStatus === "live" ? (
          <p className="flex items-center gap-2 text-[13px] leading-relaxed text-muted-foreground">
            <CheckCircle2 className="size-3.5 shrink-0 text-emerald-400" />
            {name} is ready — go ahead and message it.
          </p>
        ) : agentStatus ? (
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {name} isn&apos;t running right now — start it, then message it.
          </p>
        ) : null}
        <div>
          <button
            type="button"
            onClick={() => {
              setJustPaired(false);
              onDone?.();
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            Got it
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[13px] text-emerald-300">
        <CheckCircle2 className="size-4 shrink-0" />
        <span>
          Connected
          {botUsername ? (
            <>
              {" "}— {name} texts you as{" "}
              <span className="font-medium">@{botUsername}</span>
              {tgUser ? <> (paired to @{tgUser})</> : null}
            </>
          ) : null}
          .
        </span>
      </div>

      <TelegramHealth agentId={agentId} name={name} live={agentStatus === "live"} problem={record?.problem} />

      {botUsername && (
        <a
          href={`https://t.me/${encodeURIComponent(botUsername)}?startgroup=true`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 w-fit items-center gap-1.5 rounded-lg border border-border bg-input/30 px-3 text-[13px] font-medium text-foreground transition-colors hover:border-primary/40"
        >
          <Users className="size-3.5" />
          Add @{botUsername} to a group
        </a>
      )}

      <p className="text-[12px] leading-relaxed text-muted-foreground">
        Only the Telegram account that paired the bot, and the people you add
        below, can talk to {name}. Disconnecting stops the bot; reconnect any
        time by pasting its token again.
      </p>

      <TelegramGroups
        key={String(addressedOnly)}
        agentId={agentId}
        name={name}
        addressedOnly={addressedOnly}
        locked={savingSetting}
        setLocked={setSavingSetting}
        onSaved={onChanged}
      />

      {addressedOnly && (
        <TelegramFreeResponseChats
          key={freeResponseChats.join(",")}
          agentId={agentId}
          name={name}
          chats={freeResponseChats}
          locked={savingSetting}
          setLocked={setSavingSetting}
          onSaved={onChanged}
        />
      )}

      {pairingLoaded && (
        <TelegramPeople
          key={`${ownerId}|${allowed.join(",")}`}
          agentId={agentId}
          name={name}
          ownerId={ownerId}
          others={allowed.filter((id) => id !== ownerId)}
          locked={savingSetting}
          setLocked={setSavingSetting}
          onSaved={onChanged}
        />
      )}

      {error && (
        <Notice tone="bad">{error}</Notice>
      )}

      <div>
        <button
          type="button"
          disabled={deleting}
          onClick={() => void disconnect()}
          className={cardButton.danger}
        >
          {deleting ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Trash2 className="size-3.5" />
          )}
          Disconnect
        </button>
      </div>
    </div>
  );
}

type TelegramHealthView = {
  checked: boolean;
  token_revoked?: boolean;
  privacy_mode?: boolean;
  platform_holds?: boolean;
  bot_username?: string;
  receiver_down?: boolean;
  /** What else is wrong, in words. */
  note?: string;
};

// TelegramHealth asks Telegram itself whether the bot can work, so the card says
// more than "it is saved": a token revoked in BotFather, privacy mode (in groups
// the bot then sees only @mentions, replies and /commands), or messages that don't
// reach the agent. Silent when Telegram can't be reached or all is well.
export function TelegramHealth({
  agentId,
  name,
  live,
  problem,
}: {
  agentId: string;
  name: string;
  live: boolean;
  /** What the server says is wrong with the connection. */
  problem?: string;
}) {
  // A view counts only for the agent and run state it was fetched under, so
  // a restart (live false, then true again) never shows the old one.
  const key = `${agentId}:${live}`;
  const [fetched, setFetched] = useState<{ key: string; view: TelegramHealthView } | null>(null);
  const [poll, setPoll] = useState(0);
  useEffect(() => {
    let cancelled = false;
    api<TelegramHealthView>(`/api/agents/${encodeURIComponent(agentId)}/telegram/health`)
      .then((view) => {
        if (!cancelled) setFetched({ key, view });
      })
      .catch(() => {
        // Advisory only — no warning beats a false one.
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, key, poll]);
  const health = fetched?.key === key ? fetched.view : null;
  // While it says the agent isn't receiving, look again every minute: the
  // watch clears it once the agent hears Telegram again.
  const showingDown = !!health?.receiver_down;
  useEffect(() => {
    if (!showingDown) return;
    const t = setInterval(() => setPoll((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, [showingDown]);

  const bot = health?.bot_username ? `@${health.bot_username}` : "your bot";
  const warnings: ReactNode[] = [];
  const receiverDown = !!health?.receiver_down && live && !health.token_revoked;
  const note = health?.note || problem;
  if (receiverDown) {
    warnings.push(
      <>
        {name} isn&apos;t receiving Telegram messages right now, so messages to{" "}
        {bot} go unanswered. Restart {name} to reconnect.
      </>,
    );
  }
  if (note && !receiverDown && !(health?.checked && health.token_revoked)) warnings.push(note);
  if (health?.checked && health.token_revoked) {
    warnings.push(
      <>
        Telegram no longer accepts this bot&apos;s token, so {name} can&apos;t
        get messages. It was probably revoked or replaced in BotFather.
        Disconnect below, then connect again with the bot&apos;s current token
        (BotFather → /mybots → your bot → API Token).
      </>,
    );
  } else if (health?.checked) {
    if (health.platform_holds && live) {
      warnings.push(
        <>
          Telegram is still sending {bot}&apos;s messages to Azaris&apos;s setup
          step instead of {name}. Restart {name} to hand them over.
        </>,
      );
    }
    if (health.privacy_mode) {
      warnings.push(
        <>
          Privacy mode is on for {bot}, so in groups {name} only sees messages
          that @mention the bot, reply to it, or are /commands. To let it read
          the group: in Telegram, open @BotFather → /setprivacy → pick {bot} →
          Disable. Then remove the bot from each group and add it back
          (Telegram only applies the change when it rejoins). Direct chats
          aren&apos;t affected.
        </>,
      );
    }
  }
  if (warnings.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {warnings.map((w, i) => (
        <div
          key={i}
          className={`flex gap-2 rounded-lg border px-3 py-2 text-[13px] leading-relaxed ${
            health?.token_revoked
              ? "border-red-500/30 bg-red-500/10 text-red-300"
              : "border-amber-500/30 bg-amber-500/10 text-amber-300"
          }`}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <p>{w}</p>
        </div>
      ))}
    </div>
  );
}

// TelegramGroups picks whether the agent answers every message in a group or only
// the ones that address it. The save sends no list of people, so the stored one
// stays.
function TelegramGroups({
  agentId,
  name,
  addressedOnly,
  locked,
  setLocked,
  onSaved,
}: {
  agentId: string;
  name: string;
  addressedOnly: boolean;
  locked: boolean;
  setLocked: (locked: boolean) => void;
  onSaved: () => void | Promise<void>;
}) {
  const [value, setValue] = useState(addressedOnly ? "addressed" : "all");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string) {
    if (saving || locked) return;
    const previous = value;
    setValue(next);
    setError(null);
    setSaving(true);
    setLocked(true);
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}/integrations/telegram/runtime`, {
        method: "PUT",
        body: JSON.stringify({ require_mention: next === "addressed" }),
      });
      await onSaved();
    } catch (err) {
      setValue(previous);
      setError(err instanceof ApiError ? err.message : "Couldn't save — try again.");
    } finally {
      setSaving(false);
      setLocked(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="telegram-groups" className="text-[13px] font-medium text-foreground">
        In groups, {name} answers
      </label>
      <div className="flex items-center gap-2">
        <select
          id="telegram-groups"
          value={value}
          disabled={saving || locked}
          onChange={(e) => void save(e.target.value)}
          className={inputCls}
        >
          <option value="all">Every message (default)</option>
          <option value="addressed">Only when addressed</option>
        </select>
        {saving && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
      </div>
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        {value === "addressed" ? (
          <>
            A group message reaches {name} when it starts with {name}&apos;s
            name{channelWords.telegram.hearsVoiceNotes ? ", typed or in a voice note" : ""} (&ldquo;{name}, &hellip;&rdquo;),
            @mentions the bot, or replies to one of {name}&apos;s messages.
            With several agents in one group, each answers only to its own
            name; start with &ldquo;Agents, &hellip;&rdquo; to ask them all.
            Direct chats always get an answer.
          </>
        ) : (
          <>
            {name} answers every message you, and the people below, send in
            any group it&apos;s in, including ones meant for someone else.
          </>
        )}
      </p>
      {error && (
        <Notice tone="bad">{error}</Notice>
      )}
    </div>
  );
}

// TelegramFreeResponseChats lists the groups where an agent that answers only when
// addressed takes every message anyway. It widens which messages count, not who may
// talk.
function TelegramFreeResponseChats({
  agentId,
  name,
  chats,
  locked,
  setLocked,
  onSaved,
}: {
  agentId: string;
  name: string;
  chats: string[];
  locked: boolean;
  setLocked: (locked: boolean) => void;
  onSaved: () => void | Promise<void>;
}) {
  const [draft, setDraft] = useState(chats.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = telegramGroupList(draft) !== chats.join(",");

  async function save() {
    if (saving || locked) return;
    setError(null);
    const problem = telegramGroupIdsProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setLocked(true);
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}/integrations/telegram/runtime`, {
        method: "PUT",
        body: JSON.stringify({ free_response_chats: telegramGroupList(draft) }),
      });
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save — try again.");
    } finally {
      setSaving(false);
      setLocked(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="telegram-free-response" className="text-[13px] font-medium text-foreground">
        &hellip;but answer every message in these groups
      </label>
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        Add each group&apos;s chat ID, separated by commas. Group IDs start
        with a minus sign; to find one, @mention {name} in that group and ask
        for the group&apos;s chat ID. In these groups {name} answers every
        message from you and the people below, without being addressed.
      </p>
      <input
        id="telegram-free-response"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="-1001234567890"
        className={inputCls}
      />
      {error && (
        <Notice tone="bad">{error}</Notice>
      )}
      {dirty && (
        <div>
          <button
            type="button"
            disabled={saving || locked}
            onClick={() => void save()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50"
          >
            {saving && <Loader2 className="size-3.5 animate-spin" />}
            Save
          </button>
        </div>
      )}
    </div>
  );
}

// TelegramPeople edits everyone but the owner on the bot's list.
function TelegramPeople({
  agentId,
  name,
  ownerId,
  others,
  locked,
  setLocked,
  onSaved,
}: {
  agentId: string;
  name: string;
  ownerId: string;
  others: string[];
  locked: boolean;
  setLocked: (locked: boolean) => void;
  onSaved: () => void | Promise<void>;
}) {
  const [draft, setDraft] = useState(others.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = splitTelegramIds(draft);
  const dirty = ids.join(",") !== others.join(",");

  async function save() {
    if (saving || locked) return;
    setError(null);
    const problem = telegramIdsProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }
    const allowedUsers = telegramAllowlist(ownerId, ids);
    if (!allowedUsers) {
      setError("Add at least one Telegram user ID.");
      return;
    }
    setSaving(true);
    setLocked(true);
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}/integrations/telegram/runtime`, {
        method: "PUT",
        body: JSON.stringify({ allowed_users: allowedUsers }),
      });
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save — try again.");
    } finally {
      setSaving(false);
      setLocked(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="telegram-people" className="text-[13px] font-medium text-foreground">
        Other people who can talk to {name}
      </label>
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        Add each person&apos;s Telegram user ID, separated by commas. They can
        get it by messaging{" "}
        <a
          href="https://t.me/userinfobot"
          target="_blank"
          rel="noreferrer"
          className="text-foreground underline underline-offset-2"
        >
          @userinfobot
        </a>
        . They&apos;ll be able to message {name} directly and in your groups.{" "}
        {channelWords.peopleNote?.(name)}
      </p>
      <input
        id="telegram-people"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="5487602007, 123456789"
        className={inputCls}
      />
      {error && (
        <Notice tone="bad">{error}</Notice>
      )}
      {dirty && (
        <div>
          <button
            type="button"
            disabled={saving || locked}
            onClick={() => void save()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50"
          >
            {saving && <Loader2 className="size-3.5 animate-spin" />}
            Save
          </button>
        </div>
      )}
    </div>
  );
}
