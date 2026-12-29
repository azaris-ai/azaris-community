"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Info,
  KeyRound,
  Loader2,
  Monitor,
  Plus,
  Smartphone,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/app/_components/ui/dialog";
import { Button } from "@/app/_components/ui/button";
import { api, ApiError } from "@/lib/api";
import { track, AnalyticsEvent } from "@/lib/analytics";
import {
  TELEGRAM_TOKEN_RE,
  hasTelegramMarked,
  markHasTelegram,
  telegramTokenProblem,
} from "@/lib/telegram";
import { isPhoneBrowser } from "@/lib/imessage-setup";
import { cn } from "@/lib/utils";

import { cardButton } from "./card-parts";

// The guided Telegram setup: a BotFather walkthrough that ends with the agent's
// first message arriving on the owner's phone. The server knows how far it is, so
// a refresh or another device goes on from there.
// 
// Its steps: get-telegram → existing-bot (create a new bot, or connect one you
// already have) → create-bot → paste-token → say-hello, with Back between them.
// The existing-bot path skips create-bot. The tap on Start is what connects the
// bot; the card around this shows what comes after, from onPaired.

export interface TelegramPairingView {
  status: "none" | "pending" | "token_saved" | "paired" | "skipped" | "external";
  suggested_name?: string;
  suggested_username?: string;
  bot_username?: string;
  start_code?: string;
  deep_link?: string;
  code_expires_at?: string;
  telegram_user?: { id: number; username?: string };
  last_error?: string;
  /** Some agent of this user already runs a bot — they have Telegram. */
  user_has_telegram?: boolean;
}

type SubStep = "get-telegram" | "existing-bot" | "create-bot" | "paste-token" | "say-hello";

export function TelegramConnect({
  agentId,
  agentName,
  onPaired,
}: {
  agentId: string;
  agentName: string;
  onPaired: (view: TelegramPairingView) => void;
}) {
  const base = `/api/agents/${encodeURIComponent(agentId)}/telegram/pairing`;

  const [pairing, setPairing] = useState<TelegramPairingView | null>(null);
  const [sub, setSub] = useState<SubStep | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const viewedTracked = useRef(false);

  // Agent was imported from a .hermes archive: the user is migrating a
  // system they already ran, so they very likely have a bot already — and
  // its token did NOT come over (secrets never do). They get an
  // existing-bot pane first instead of the BotFather walkthrough.
  const [imported] = useState(
    () =>
      typeof window !== "undefined" &&
      (() => {
        try {
          return window.localStorage.getItem(`azaris:imported:${agentId}`) === "1";
        } catch {
          return false;
        }
      })(),
  );

  // Which side of the fork the user took, so Back from the token paste
  // returns to the chooser on the existing-bot path and to the BotFather
  // walkthrough on the new-bot path.
  const [path, setPath] = useState<"new" | "existing" | null>(null);

  // The "you need Telegram" pane was skipped on mount: the user has said
  // they have it before (this device), or some agent of theirs already runs
  // a bot (the server's word). Nothing to go Back to from the fork then.
  const [skippedGetTelegram, setSkippedGetTelegram] = useState(false);

  // Where Back lands from each pane. Say-hello's Back returns to the token
  // paste — that doubles as the "wrong bot / revoked token" recovery path.
  // Migrators skip get-telegram, so their fork has nowhere to go back to.
  const backTarget = (from: Exclude<SubStep, "get-telegram">): SubStep => {
    switch (from) {
      case "existing-bot":
        return "get-telegram";
      case "create-bot":
        return "existing-bot";
      case "paste-token":
        return path === "existing" || imported ? "existing-bot" : "create-bot";
      case "say-hello":
        return "paste-token";
    }
  };

  // Coarse pointer ≈ phone/tablet: deep links can open the Telegram app on
  // this device. Fine pointer ≈ desktop: QR codes move links to the phone,
  // and BotFather is best done in Telegram Web where copy-paste is native.
  const [isMobile] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(pointer: coarse)").matches,
  );
  // A phone, not just a touch screen: it can't scan its own screen, so it gets the
  // store link in place of the QR. A tablet keeps the QR for the owner's phone.
  const [onPhone] = useState(
    () => typeof navigator !== "undefined" && isPhoneBrowser(navigator.userAgent),
  );

  const goTo = useCallback((step: SubStep) => {
    setSub(step);
    track(AnalyticsEvent.TelegramOnboardingStep, { step });
  }, []);

  // Start, or go on where it was. A saved token means a refresh mid-way or another
  // device: straight to say-hello. "paired" means the bot was disconnected after a
  // past pairing, and its token reconnects it. "You need Telegram" shows only to
  // someone who never said they have it, on this device or by having a bot.
  useEffect(() => {
    let cancelled = false;
    api<TelegramPairingView>(base, { method: "POST", body: "{}" })
      .then((view) => {
        if (cancelled) return;
        setPairing(view);
        const hasTelegram = view.user_has_telegram || hasTelegramMarked();
        if (hasTelegram && !imported) setSkippedGetTelegram(true);
        setSub(
          view.status === "token_saved"
            ? "say-hello"
            : view.status === "paired"
              ? "paste-token"
              : imported || hasTelegram
                ? "existing-bot"
                : "get-telegram",
        );
        if (!viewedTracked.current) {
          viewedTracked.current = true;
          track(AnalyticsEvent.TelegramOnboardingViewed);
        }
      })
      .catch(() => {
        // Never leave the card spinning on this.
        if (!cancelled) setUnavailable(true);
      });
    return () => {
      cancelled = true;
    };
  }, [base, imported]);

  // Setup can't run right now: say so briefly.
  if (unavailable) {
    return (
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        Telegram setup isn&apos;t available right now — try again in a bit.
      </p>
    );
  }

  if (!pairing || sub === null) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {sub === "get-telegram" && (
        <GetTelegramPane
          agentName={agentName}
          onPhone={onPhone}
          onNext={() => {
            markHasTelegram();
            goTo("existing-bot");
          }}
        />
      )}
      {sub === "existing-bot" && (
        <ExistingBotPane
          agentName={agentName}
          imported={imported}
          onUseExisting={() => {
            setPath("existing");
            goTo("paste-token");
          }}
          onCreateNew={() => {
            setPath("new");
            goTo("create-bot");
          }}
        />
      )}
      {sub === "create-bot" && (
        <CreateBotPane
          agentName={agentName}
          suggestedUsername={pairing.suggested_username ?? ""}
          onRegenerate={() =>
            api<TelegramPairingView>(base, {
              method: "POST",
              body: JSON.stringify({ regenerate_username: true }),
            })
              .then(setPairing)
              .catch(() => {})
          }
          onNext={() => goTo("paste-token")}
        />
      )}
      {sub === "paste-token" && (
        <PasteTokenPane
          base={base}
          source={
            pairing.status === "paired"
              ? "reconnect"
              : path === "existing"
                ? "existing"
                : "new"
          }
          onSaved={(view) => {
            setPairing(view);
            track(AnalyticsEvent.TelegramOnboardingTokenSaved);
            goTo("say-hello");
          }}
        />
      )}
      {sub === "say-hello" && (
        <SayHelloPane
          base={base}
          agentName={agentName}
          pairing={pairing}
          isMobile={isMobile}
          onRefreshed={setPairing}
          onPaired={(view) => {
            setPairing(view);
            track(AnalyticsEvent.TelegramOnboardingPaired);
            track(AnalyticsEvent.IntegrationConnected, {
              provider: "telegram",
              kind: "channel",
              source: "wizard",
            });
            onPaired(view);
          }}
        />
      )}

      {sub !== "get-telegram" &&
        !(sub === "existing-bot" && (imported || skippedGetTelegram)) && (
        <div className="border-t border-border/50 pt-3">
          <button
            type="button"
            onClick={() => goTo(backTarget(sub))}
            className="inline-flex items-center gap-1 text-[12px] text-muted-foreground/70 transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            Back
          </button>
        </div>
      )}
    </div>
  );
}

function GetTelegramPane({
  agentName,
  onPhone,
  onNext,
}: {
  agentName: string;
  onPhone: boolean;
  onNext: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <Pane title="You need Telegram">
        It&apos;s the free messaging app where {agentName} will text you.
        Grab it on your phone, your computer, or both.
      </Pane>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Phone — on a computer the QR is the control: scanning it IS the
            download. On the phone itself (which can't scan its own screen)
            the store link is. */}
        <div className={deviceCard}>
          <div className={deviceCardHeader}>
            <Smartphone className="size-4 text-primary" />
            On your phone
          </div>
          {onPhone ? (
            <>
              <div className="flex w-full max-w-70 flex-col justify-center">
                <a
                  href="https://telegram.org/dl"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={deviceBtn}
                >
                  Get Telegram
                  <ExternalLink className="size-4 text-muted-foreground/60" />
                </a>
              </div>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                Install Telegram, then sign up with your phone number.
              </p>
            </>
          ) : (
            <>
              <div className="rounded-2xl border border-border bg-white p-3">
                <QRCodeSVG
                  value="https://telegram.org/dl"
                  size={148}
                  aria-label="QR code linking to the Telegram download page"
                />
              </div>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                Scan with your phone&apos;s camera to download Telegram, then
                sign up with your phone number.
              </p>
            </>
          )}
        </div>

        {/* Computer — desktop.telegram.org detects the visitor's OS and
            serves the right build, so one button covers Mac and Windows. */}
        <div className={deviceCard}>
          <div className={deviceCardHeader}>
            <Monitor className="size-4 text-primary" />
            On your computer
          </div>
          <div className="flex w-full max-w-70 flex-1 flex-col justify-center">
            <a
              href="https://desktop.telegram.org/"
              target="_blank"
              rel="noopener noreferrer"
              className={deviceBtn}
            >
              Download for your computer
              <ExternalLink className="size-4 text-muted-foreground/60" />
            </a>
          </div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            Open it after installing and sign up with your phone number.
          </p>
        </div>
      </div>

      <div className="flex justify-center pt-1">
        <button type="button" onClick={onNext} className={primaryBtn}>
          I have Telegram
          <ArrowRight className="size-4" />
        </button>
      </div>
    </div>
  );
}

// Create a new bot with BotFather, or connect one by pasting its token. For an
// agent imported from Hermes the words differ: they ran a bot before, and its
// token didn't come over. Reusing it keeps their chat, but the old server must be
// off first, because Telegram delivers a bot's messages to one system at a time.
function ExistingBotPane({
  agentName,
  imported,
  onUseExisting,
  onCreateNew,
}: {
  agentName: string;
  imported: boolean;
  onUseExisting: () => void;
  onCreateNew: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [showHow, setShowHow] = useState(false);

  return (
    <div className="flex flex-col gap-5">
      {imported ? (
        <Pane title="">
          Telegram is where {agentName} texts you. You ran an agent before, so
          you may already have a bot for it — bring it along (same bot, same
          chat history), or start with a fresh one.
        </Pane>
      ) : (
        <Pane title="Do you already have a bot?">
          {agentName} texts you through a Telegram bot. Create a new one —
          BotFather makes it in three messages — or connect one you already
          have by pasting its token.
        </Pane>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <button
          type="button"
          onClick={onCreateNew}
          className="flex flex-col items-start gap-1 rounded-xl border border-border bg-input/30 px-4 py-3.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/5"
        >
          <span className="flex items-center gap-2 text-[14px] font-medium text-foreground">
            <Plus className="size-4 text-primary" />
            Create a new bot
          </span>
          <span className="text-[12px] leading-4 text-muted-foreground">
            {imported
              ? `A fresh bot just for ${agentName}. Your old agent keeps its own.`
              : `A fresh bot just for ${agentName}. About a minute with BotFather.`}
          </span>
        </button>
        <button
          type="button"
          onClick={() => (imported ? setConfirmOpen(true) : onUseExisting())}
          className="flex flex-col items-start gap-1 rounded-xl border border-border bg-input/30 px-4 py-3.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/5"
        >
          <span className="flex items-center gap-2 text-[14px] font-medium text-foreground">
            <KeyRound className="size-4 text-primary" />
            {imported ? "Use an existing token" : "Connect an existing bot"}
          </span>
          <span className="text-[12px] leading-4 text-muted-foreground">
            {imported
              ? "Keep your current bot — same chat, same history."
              : "Paste its token from BotFather. Same bot, same chat."}
          </span>
        </button>
      </div>

      {/* Migrators only: the shutdown warning appears on the existing-token
          path. A new bot needs no shutdown (side by side is fine), so the
          create path stays free of scary copy. */}
      <Dialog open={confirmOpen} onOpenChange={(v) => { setConfirmOpen(v); if (!v) setShowHow(false); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Shut down your old server first</DialogTitle>
            <DialogDescription>
              Telegram delivers a bot&apos;s messages to one system at a time.
              Once you connect this bot to {agentName}, your old server stops
              receiving them — and if it&apos;s still running, the two will
              fight over the connection.
            </DialogDescription>
          </DialogHeader>

          {showHow ? (
            <div className="space-y-1.5 rounded-lg border border-border bg-input/30 px-3 py-2.5 font-mono text-[12px] text-foreground">
              <div>
                hermes gateway stop{" "}
                <span className="font-sans text-muted-foreground">
                  — Mac, VPS, anywhere the CLI runs
                </span>
              </div>
              <div>
                docker stop &lt;container&gt;{" "}
                <span className="font-sans text-muted-foreground">
                  — Docker/Hostinger, from the VPS host
                </span>
              </div>
              <div>
                sudo systemctl stop hermes{" "}
                <span className="font-sans text-muted-foreground">
                  — if it runs as a systemd service
                </span>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowHow(true)}
              className="inline-flex items-center gap-1.5 self-start text-[12px] text-primary underline underline-offset-2 hover:text-primary/80"
            >
              <Info className="size-3.5" />
              How do I shut down my server?
            </button>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setConfirmOpen(false);
                onUseExisting();
              }}
            >
              My old server is off — use my token
              <ArrowRight className="size-4" />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CreateBotPane({
  agentName,
  suggestedUsername,
  onRegenerate,
  onNext,
}: {
  agentName: string;
  suggestedUsername: string;
  onRegenerate: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <Pane title={`Create ${agentName}'s line with BotFather`}>
        Telegram bots are minted by{" "}
        <PaneLink href="https://t.me/BotFather">@BotFather</PaneLink> — open it
        and it walks you through three messages. The username can be anything
        you want — it just has to be unused on Telegram and end in
        &ldquo;bot&rdquo;. Ours below is ready to paste; if BotFather says a
        name is taken, generate another.
      </Pane>
      <ol className="flex flex-col gap-3">
        <CopyRow n={1} label="Send" value="/newbot" />
        <CopyRow n={2} label="When it asks for a name" value={agentName} />
        <CopyRow
          n={3}
          label="When it asks for a username"
          value={suggestedUsername}
          extra={
            <button
              type="button"
              onClick={onRegenerate}
              className="text-[11px] text-muted-foreground/70 underline underline-offset-2 hover:text-foreground"
            >
              generate another
            </button>
          }
        />
      </ol>
      <Pane title="">
        BotFather replies with an <strong>HTTP API token</strong> — a long
        line like{" "}
        <code className="rounded bg-muted/40 px-1 py-0.5 font-mono text-[11px]">
          8123456789:AAF…
        </code>
        . Copy it and come back here.
      </Pane>
      <button type="button" onClick={onNext} className={primaryBtn}>
        I have the token
        <ArrowRight className="size-4" />
      </button>
    </div>
  );
}

function PasteTokenPane({
  base,
  source,
  onSaved,
}: {
  base: string;
  /**
   * new: fresh from the BotFather walkthrough, the token is on their
   * clipboard. existing: they chose to connect a bot they already have, so
   * say where its token lives. reconnect: a past pairing exists but the
   * integration was disconnected — frame the paste as reconnecting it.
   */
  source: "new" | "existing" | "reconnect";
  onSaved: (view: TelegramPairingView) => void;
}) {
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const submitted = useRef<string | null>(null);

  const problem = telegramTokenProblem(token);

  // Self-completing: the moment a shape-valid token lands (typed or pasted),
  // submit it. No Connect button to hunt for.
  const submit = useCallback((t: string) => {
    submitted.current = t;
    setSaving(true);
    setServerError(null);
    api<TelegramPairingView>(`${base}/token`, {
      method: "PUT",
      body: JSON.stringify({ bot_token: t }),
    })
      .then(onSaved)
      .catch((err) => {
        setServerError(
          err instanceof ApiError
            ? err.message
            : "Couldn't save the token — try again.",
        );
        setSaving(false);
      });
  }, [base, onSaved]);
  useEffect(() => {
    const t = token.trim();
    if (!TELEGRAM_TOKEN_RE.test(t) || saving || submitted.current === t) return;
    submit(t);
  }, [token, saving, submit]);

  return (
    <div className="flex flex-col gap-4">
      <Pane title={source === "existing" ? "Paste your bot's token" : "Paste the token"}>
        {source === "reconnect"
          ? "Paste your bot's token (BotFather → /mybots → API Token) to reconnect it. The moment it's valid we take it from there."
          : source === "existing"
            ? "Find it in BotFather: /mybots → your bot → API Token. The moment it's valid we take it from there — no button to press."
            : "The moment it's valid we take it from there — no button to press."}
      </Pane>
      <div className="relative">
        <input
          type="text"
          value={token}
          aria-label="Bot token"
          aria-invalid={problem || serverError ? true : undefined}
          onChange={(e) => {
            // The same token pasted again counts as a new try.
            submitted.current = null;
            setServerError(null);
            setToken(e.target.value);
          }}
          placeholder="8123456789:AAF…"
          autoFocus
          spellCheck={false}
          autoComplete="off"
          disabled={saving}
          className={cn(
            "w-full rounded-lg border bg-card/30 px-3 py-2.5 font-mono text-[13px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/40",
            problem || serverError
              ? "border-red-500/60 focus:border-red-500"
              : "border-border focus:border-primary/60",
          )}
        />
        {saving && (
          <Loader2 className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
        )}
      </div>
      {(problem || serverError) && (
        <p role="alert" className="text-[12px] leading-relaxed text-red-400">
          {serverError ?? problem}
        </p>
      )}
      {serverError && !problem && (
        <button type="button" onClick={() => submit(token.trim())} className={cn(cardButton.smallPlain, "self-start")}>
          Try again
        </button>
      )}
    </div>
  );
}

function SayHelloPane({
  base,
  agentName,
  pairing,
  isMobile,
  onRefreshed,
  onPaired,
}: {
  base: string;
  agentName: string;
  pairing: TelegramPairingView;
  isMobile: boolean;
  onRefreshed: (view: TelegramPairingView) => void;
  onPaired: (view: TelegramPairingView) => void;
}) {
  const pairedRef = useRef(false);

  // Poll for the /start tap; roll the code if it expires mid-wizard (the
  // POST is the only mutation, so what's on screen always matches the row).
  useEffect(() => {
    const timer = setInterval(() => {
      const expired =
        pairing.code_expires_at &&
        new Date(pairing.code_expires_at).getTime() < Date.now();
      if (expired) {
        api<TelegramPairingView>(base, { method: "POST", body: "{}" })
          .then(onRefreshed)
          .catch(() => {});
        return;
      }
      api<TelegramPairingView>(base)
        .then((view) => {
          if (view.status === "paired" && !pairedRef.current) {
            pairedRef.current = true;
            onPaired(view);
          }
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [base, pairing.code_expires_at, onRefreshed, onPaired]);

  return (
    <div className="flex flex-col gap-5">
      <Pane title={`Last step — say hello to ${agentName}`}>
        {isMobile ? (
          <>Tap the button and press <strong>Start</strong> in the chat.</>
        ) : (
          <>
            Scan the QR with your phone (or open the link) and press{" "}
            <strong>Start</strong> in the chat.
          </>
        )}{" "}
        That first tap is what proves the bot is yours — {agentName} will
        answer only you.
      </Pane>

      {pairing.deep_link && (
        <div className="flex flex-wrap items-center gap-5">
          {!isMobile && (
            <div className="w-fit rounded-xl border border-border bg-white p-3">
              <QRCodeSVG value={pairing.deep_link} size={148} aria-label="QR code that opens the chat with your bot" />
            </div>
          )}
          <div className="flex flex-col items-start gap-3">
            <a
              href={pairing.deep_link}
              target="_blank"
              rel="noopener noreferrer"
              className={primaryBtn}
            >
              Open {pairing.bot_username ? `@${pairing.bot_username}` : "the chat"}
              <ExternalLink className="size-4" />
            </a>
            <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              Waiting for your tap…
            </div>
          </div>
        </div>
      )}

      <p className="text-[12px] leading-relaxed text-muted-foreground/80">
        Found the chat some other way? Just send it this code:{" "}
        <code className="rounded bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] tracking-wider">
          {pairing.start_code}
        </code>
        {" "}· Pasted the wrong token? Use Back below.
      </p>
    </div>
  );
}

// --- small shared pieces ---

const primaryBtn =
  "inline-flex w-fit items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90";

const deviceCard =
  "flex flex-col items-center gap-4 rounded-2xl border border-border/60 bg-card/30 p-5";

const deviceCardHeader =
  "flex items-center gap-2 text-[13px] font-medium text-foreground";

const deviceBtn =
  "flex items-center justify-between rounded-lg border border-border bg-card/40 px-4 py-3 text-[14px] font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-card/70 focus-visible:outline-2 focus-visible:outline-primary";

function Pane({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      {title && (
        <h2 className="text-[14px] font-medium text-foreground">{title}</h2>
      )}
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {children}
      </p>
    </div>
  );
}

function PaneLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-0.5 text-primary underline underline-offset-2 transition-colors hover:text-primary/80"
    >
      {children}
      <ExternalLink className="size-3" />
    </a>
  );
}

function CopyRow({
  n,
  label,
  value,
  extra,
}: {
  n: number;
  label: string;
  value: string;
  extra?: React.ReactNode;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <li className="flex items-center gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary ring-1 ring-primary/15">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[12px] text-muted-foreground/80">
          {label}
          {extra && <> · {extra}</>}
        </span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="group inline-flex w-fit max-w-full items-center gap-2 rounded-lg border border-border bg-card/30 px-3 py-1.5 transition-colors hover:border-primary/40"
        >
          <code className="truncate font-mono text-[13px] text-foreground">
            {value}
          </code>
          {copied ? (
            <Check className="size-3.5 shrink-0 text-primary" />
          ) : (
            <Copy className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
          )}
        </button>
      </div>
    </li>
  );
}
