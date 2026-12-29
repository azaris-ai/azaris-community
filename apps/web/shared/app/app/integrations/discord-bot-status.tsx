"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, RefreshCw, UserPlus } from "lucide-react";

import { channelWords } from "@/app/app/integrations/channel-words";
import { cn } from "@/lib/utils";

import { cardButton } from "./card-parts";

// What the bot token said: the bot, the link that adds it to a server, the Message Content switch,
// and who the agent recognises as its owner. Anything Discord wouldn't let us
// set comes with the Developer Portal page that fixes it and a
// "Check again".

type Config = Record<string, unknown> | null | undefined;

function str(config: Config, key: string): string {
  const v = config?.[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

/** The facts the card shows, read from the stored config. */
export function discordBot(config: Config) {
  return {
    appId: str(config, "discord_app_id"),
    botName: str(config, "discord_bot_name"),
    inviteUrl: str(config, "invite_url"),
    intentsUrl: str(config, "discord_intents_url"),
    messageContent: str(config, "discord_message_content"),
    membersIntent: str(config, "discord_members_intent"),
    codeGrant: str(config, "discord_code_grant") === "true",
    ownerId: str(config, "owner_user_id"),
    ownerName: str(config, "discord_owner_name"),
  };
}

export function DiscordBotStatus({
  config,
  owner,
  onOwnerChange,
  onCheck,
}: {
  config: Config;
  /** The owner id being edited on the card (saved with the rest). */
  owner: string;
  onOwnerChange: (id: string) => void;
  onCheck: () => Promise<void>;
}) {
  const bot = discordBot(config);
  const [editingOwner, setEditingOwner] = useState(false);
  const [checking, setChecking] = useState(false);
  if (!bot.appId) return null;

  const check = async () => {
    if (checking) return;
    setChecking(true);
    try {
      await onCheck();
    } finally {
      setChecking(false);
    }
  };
  const fixes: Array<{ key: string; text: string }> = [];
  if (bot.messageContent === "off") {
    fixes.push({
      key: "content",
      text: "Discord didn't let us switch on Message Content, so your agent can't read messages yet. Turn it on under Privileged Gateway Intents, then check again.",
    });
  }
  if (bot.membersIntent === "off") {
    fixes.push({
      key: "members",
      text: "Allowing by role needs Server Members Intent. Turn it on under Privileged Gateway Intents, then check again.",
    });
  }
  if (bot.codeGrant) {
    fixes.push({
      key: "grant",
      text: "“Requires OAuth2 Code Grant” is on, so the invite link won't work. Turn it off on the Bot page, then check again.",
    });
  }

  return (
    <div className="space-y-3 rounded-xl border border-border/60 bg-card/30 px-4 py-3.5" data-testid="discord-bot-status">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-foreground">
            {bot.botName ? `@${bot.botName}` : "Your bot"}
          </p>
          <p className="text-[12px] text-muted-foreground">
            {bot.messageContent === "on" ? "Ready to read and reply to messages." : "Almost ready."}
          </p>
        </div>
        {bot.inviteUrl && (
          <a
            href={bot.inviteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cardButton.primary}
          >
            <UserPlus className="size-3.5" />
            Add to your server
          </a>
        )}
      </div>

      {fixes.map((f) => (
        <div key={f.key} className="flex gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-5 text-amber-200">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{f.text}</span>
        </div>
      ))}
      {fixes.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {bot.intentsUrl && (
            <a
              href={bot.intentsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={cardButton.smallPlain}
            >
              <ExternalLink className="size-3.5" />
              Open the Bot page
            </a>
          )}
          <button
            type="button"
            onClick={() => void check()}
            disabled={checking}
            className={cardButton.smallPlain}
          >
            {checking ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            Check again
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
        <CheckCircle2 className={cn("size-3.5", bot.ownerId ? "text-emerald-300" : "text-muted-foreground")} />
        {editingOwner ? (
          <span className="flex flex-1 items-center gap-2">
            <label htmlFor="discord-owner" className="shrink-0">
              Your Discord user ID
            </label>
            <input
              id="discord-owner"
              value={owner}
              onChange={(e) => onOwnerChange(e.target.value.trim())}
              placeholder="123456789012345678"
              className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-[13px] text-foreground outline-none focus:border-primary/60"
            />
          </span>
        ) : (
          <>
            <span>
              You&apos;ll be recognised as{" "}
              <span className="font-medium text-foreground">
                {bot.ownerName ? `@${bot.ownerName}` : bot.ownerId || "nobody yet"}
              </span>
              . {channelWords.discord.ownerNote}
            </span>
            <button
              type="button"
              onClick={() => setEditingOwner(true)}
              className={cardButton.link}
            >
              Change
            </button>
          </>
        )}
      </div>
    </div>
  );
}
