"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Lock, Save, Trash2 } from "lucide-react";

import { channelWords } from "@/app/app/integrations/channel-words";
import { api, ApiError } from "@/lib/api";
import { track, AnalyticsEvent } from "@/lib/analytics";
import type { IntegrationAccess } from "@/lib/integration-access";
import { slackAppTokensUrl, slackTokenProblem, type SlackBotInfo } from "@/lib/slack-app";
import { tileLogo } from "@/lib/tile-logo";

import { BuzzSetupGuide } from "./buzz-setup-guide";
import {
  cardButton,
  CardHeader,
  Field,
  Fine,
  Fold,
  Notice,
  OutLink,
  Pill,
  SelectField,
  STORED_HINT,
  TextField,
  UNCHANGED,
} from "./card-parts";
import { DiscordBotStatus, discordBot } from "./discord-bot-status";
import { DiscordSetupGuide } from "./discord-setup-guide";
import { SlackSetupGuide } from "./slack-setup-guide";
import { TeamsSetupGuide } from "./teams-setup-guide";

export interface ChannelRecord {
  /** The saved row's id; absent on the list's placeholder for an
   * unconnected provider. */
  id?: string;
  provider: string;
  slug: string;
  status: string;
  configured: boolean;
  oauth_account?: string | null;
  config?: Record<string, unknown> | null;
  updated_at?: string;
  /** Who may use a shared connection (lib/integration-access.ts); absent on
   * channels, placeholders and per-agent rows. */
  access?: IntegrationAccess;
  /** What is wrong with it now, in words. */
  problem?: string;
}

export interface ChannelProviderMeta {
  id: "discord" | "slack" | "buzz" | "teams";
  name: string;
  description: string;
}

type Mention = "" | "true" | "false";

/** A channel the Discord bot can post in (GET …/integrations/discord/channels). */
interface DiscordChannel {
  id: string;
  name: string;
  guild_id: string;
  guild_name: string;
}

function cfgStr(config: Record<string, unknown> | null | undefined, key: string): string {
  const v = config?.[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

export function ChannelCard({
  agentId,
  agentName,
  provider,
  record,
  onChanged,
  onRefresh,
  onConnected,
}: {
  agentId: string;
  agentName?: string;
  provider: ChannelProviderMeta;
  record?: ChannelRecord;
  /** A saved change: refresh and apply it. */
  onChanged: () => void | Promise<void>;
  /** Refresh only, for what changes nothing the agent runs with. */
  onRefresh?: () => void | Promise<void>;
  /** A first connect went through: the host closes the card. Not for Discord, whose connected card has the invite link to use next. */
  onConnected?: () => void;
}) {
  const configured = record?.configured ?? false;
  const status = record?.status ?? "pending";
  const config = record?.config ?? null;

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Form state, seeded from the stored non-secret config. Tokens are never
  // returned by the API, so they start blank ("leave unchanged" on update).
  const [botToken, setBotToken] = useState("");
  const [appToken, setAppToken] = useState("");
  const [userToken, setUserToken] = useState("");
  const userTokenSaved = cfgStr(config, "user_token_saved") === "true";
  const [clientId, setClientId] = useState("");
  const [allowedUsers, setAllowedUsers] = useState(() => cfgStr(config, "allowed_users"));
  // Slack only: the owner's own member id, apart from everyone else allowed.
  // Rows saved before the field seed it from the first allowed id.
  const savedOwnerUserId =
    cfgStr(config, "owner_user_id") || cfgStr(config, "allowed_users").split(/[,\s;]+/).find(Boolean) || "";
  const [ownerUserId, setOwnerUserId] = useState(savedOwnerUserId);
  // Slack: what the bot token says (workspace, app id and the owner), asked
  // as soon as one is pasted, or with the stored one when a connected card
  // opens.
  const [slackInfo, setSlackInfo] = useState<SlackBotInfo | null>(null);
  const [slackCheckError, setSlackCheckError] = useState<string | null>(null);
  const [slackChecking, setSlackChecking] = useState(false);
  const [editingOwner, setEditingOwner] = useState(false);
  // Discord: the owner taken from the bot's app; sent only when changed.
  const [discordOwner, setDiscordOwner] = useState(() => cfgStr(config, "owner_user_id"));
  const [allowedRoles, setAllowedRoles] = useState(() => cfgStr(config, "allowed_roles"));
  const [allowedChannels, setAllowedChannels] = useState(() => cfgStr(config, "allowed_channels"));
  const [homeChannel, setHomeChannel] = useState(() => cfgStr(config, "home_channel"));
  const [homeChannelName, setHomeChannelName] = useState(() => cfgStr(config, "home_channel_name"));
  // Slack only: where the owner hears of it when a colleague writes in a
  // channel or thread the agent answers in.
  const [relayReplies, setRelayReplies] = useState(() => cfgStr(config, "relay_replies"));
  // Slack only: channels where anyone can talk to the agent, not only the
  // people above. Commands and approvals stay with the owner and them.
  const [openChannels, setOpenChannels] = useState(() =>
    cfgStr(config, "open_channels").split(",").filter(Boolean),
  );
  const [threadId, setThreadId] = useState(() => cfgStr(config, "home_channel_thread_id"));
  const [requireMention, setRequireMention] = useState(() => cfgStr(config, "require_mention") || "true");
  const [autoThread, setAutoThread] = useState(() => cfgStr(config, "auto_thread") || "true");
  const [replyMode, setReplyMode] = useState(() => cfgStr(config, "reply_to_mode") || "first");
  const [mEveryone, setMEveryone] = useState<Mention>(() => cfgStr(config, "allow_mention_everyone") as Mention);
  const [mRoles, setMRoles] = useState<Mention>(() => cfgStr(config, "allow_mention_roles") as Mention);
  const [mUsers, setMUsers] = useState<Mention>(() => cfgStr(config, "allow_mention_users") as Mention);
  const [mReplied, setMReplied] = useState<Mention>(() => cfgStr(config, "allow_mention_replied_user") as Mention);

  const isDiscord = provider.id === "discord";
  const isSlack = provider.id === "slack";
  const isBuzz = provider.id === "buzz";
  const isTeams = provider.id === "teams";

  const slackBotProblem = isSlack ? slackTokenProblem(botToken, "bot") : null;
  const slackAppProblem = isSlack ? slackTokenProblem(appToken, "app") : null;
  const slackUserProblem = isSlack ? slackTokenProblem(userToken, "user") : null;
  const pastedSlackBot = isSlack && !slackBotProblem ? botToken.trim() : "";
  // Whose bot it is: the saved owner, or also the one being typed where the
  // check can look them up.
  const slackCheckOwner = channelWords.slack.checksTypedOwner ? ownerUserId.trim() : savedOwnerUserId;
  useEffect(() => {
    if (!isSlack || (!pastedSlackBot && !configured)) return;
    let cancelled = false;
    // A paste lands whole; the pause only spares Slack a check per keystroke
    // when someone types.
    const timer = window.setTimeout(() => {
      setSlackChecking(true);
      api<SlackBotInfo>(`/api/agents/${encodeURIComponent(agentId)}/integrations/slack/check`, {
        method: "POST",
        body: JSON.stringify({ bot_token: pastedSlackBot, owner_user_id: slackCheckOwner }),
      })
        .then((info) => {
          if (cancelled) return;
          setSlackInfo(info);
          setSlackCheckError(null);
          const found = info.owner_user_id;
          if (found) setOwnerUserId((current) => (channelWords.slack.checksTypedOwner ? found : current.trim() || found));
        })
        .catch((err) => {
          if (cancelled) return;
          setSlackInfo(null);
          // A connected card checking its stored token stays quiet; a
          // pasted token Slack refuses is the owner's to fix.
          setSlackCheckError(pastedSlackBot ? errorMessage(err) : null);
        })
        .finally(() => {
          if (!cancelled) setSlackChecking(false);
        });
    }, pastedSlackBot || slackCheckOwner !== savedOwnerUserId ? 400 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isSlack, pastedSlackBot, configured, agentId, slackCheckOwner, savedOwnerUserId]);
  // The owner Slack found by email (or the saved one, named), shown as a line
  // with Change rather than a box to fill.
  const slackOwnerFound =
    isSlack &&
    !editingOwner &&
    !!slackInfo?.owner_user_id &&
    slackInfo.owner_user_id === ownerUserId.trim();

  const [relayUrl, setRelayUrl] = useState(() => cfgStr(config, "relay_url"));
  const [allowAll, setAllowAll] = useState(() => cfgStr(config, "allow_all_users") || "false");
  // Teams: the guide shows the exact address to register in Azure.
  const [tenantId, setTenantId] = useState(() => cfgStr(config, "tenant_id"));
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!isTeams || webhookUrl !== null) return;
    let cancelled = false;
    api<{ url: string }>(`/api/agents/${encodeURIComponent(agentId)}/teams/webhook`)
      .then((r) => {
        if (!cancelled) setWebhookUrl(r.url);
      })
      .catch(() => {
        if (!cancelled) setWebhookUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [isTeams, webhookUrl, agentId]);

  // A Discord bot whose details were never read: read it once, quietly, so
  // the card gets its invite link and owner. Changes nothing the agent runs
  // with.
  const discordAppId = isDiscord ? discordBot(config).appId : "";
  const [discordBackfilled, setDiscordBackfilled] = useState(false);
  useEffect(() => {
    if (!isDiscord || !configured || discordAppId || discordBackfilled) return;
    setDiscordBackfilled(true);
    api(`/api/agents/${encodeURIComponent(agentId)}/integrations/discord/check`, { method: "POST" })
      .then(() => onRefresh?.())
      .catch(() => {
        // The card still works without it; the next save reads the bot.
      });
  }, [isDiscord, configured, discordAppId, discordBackfilled, agentId, onRefresh]);

  // "Routines post in": the channels the bot can post in, read with the
  // saved token each time the card opens (the bot is often added to its
  // server after connecting). With none chosen yet, the one listed as
  // selected is used.
  const [discordChannels, setDiscordChannels] = useState<{ channels: DiscordChannel[]; selected: string } | null>(null);
  const [discordChannelsError, setDiscordChannelsError] = useState<string | null>(null);
  useEffect(() => {
    if (!isDiscord || !configured || !discordAppId) return;
    let cancelled = false;
    api<{ channels?: DiscordChannel[]; selected?: string }>(
      `/api/agents/${encodeURIComponent(agentId)}/integrations/discord/channels`,
    )
      .then((list) => {
        if (!cancelled) setDiscordChannels({ channels: list.channels ?? [], selected: list.selected ?? "" });
      })
      .catch((err) => {
        if (!cancelled) setDiscordChannelsError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [isDiscord, configured, discordAppId, agentId]);

  const discordShownHome = homeChannel
    ? { id: homeChannel, name: homeChannelName }
    : {
        id: discordChannels?.selected ?? "",
        name: discordChannels?.channels.find((ch) => ch.id === discordChannels.selected)?.name ?? "",
      };

  // "Check again" after the owner fixed something in the Developer Portal.
  // An intent that came on lets a bot that couldn't connect do so: apply it.
  async function checkDiscord() {
    setError(null);
    const before = discordBot(config);
    try {
      const row = await api<ChannelRecord>(`/api/agents/${encodeURIComponent(agentId)}/integrations/discord/check`, {
        method: "POST",
      });
      const after = discordBot(row.config);
      const unblocked =
        (before.messageContent === "off" && after.messageContent === "on") ||
        (before.membersIntent === "off" && after.membersIntent === "on");
      await (unblocked ? onChanged() : onRefresh ? onRefresh() : onChanged());
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleSave() {
    if (saving) return;
    setError(null);

    if (isDiscord && discordOwner.trim() && !/^[0-9]{3,32}$/.test(discordOwner.trim())) {
      setError("Your Discord user ID is numbers only. Turn on Developer Mode in Discord, then right-click your name and Copy User ID.");
      return;
    }
    if (isBuzz && !relayUrl.trim()) {
      setError("Community relay URL is required.");
      return;
    }
    if (isBuzz && channelWords.buzz.asksOwner && !ownerUserId.trim()) {
      setError("Add your own npub. It shows the agent which messages are yours.");
      return;
    }
    if (isBuzz && !channelWords.buzz.asksOwner && !allowedUsers.trim() && allowAll !== "true") {
      setError("Add at least one allowed npub, or switch access to all community members.");
      return;
    }
    if (isTeams) {
      if (!configured && !clientId.trim()) {
        setError("Application (client) ID is required.");
        return;
      }
      if (!tenantId.trim() && !cfgStr(config, "tenant_id")) {
        setError("Directory (tenant) ID is required.");
        return;
      }
      if (!allowedUsers.trim() && allowAll !== "true") {
        setError("Add at least one allowed user object ID, or switch access to anyone in the tenant.");
        return;
      }
    }
    if (!configured && !botToken.trim()) {
      setError(
        isBuzz
          ? "The agent's private key (nsec) is required."
          : isTeams
            ? "Client secret is required."
            : "Bot token is required.",
      );
      return;
    }
    if (provider.id === "slack" && !configured && !appToken.trim()) {
      setError("Slack also needs an app-level token.");
      return;
    }
    const slackProblem = slackBotProblem ?? slackAppProblem ?? slackUserProblem;
    if (slackProblem) {
      setError(slackProblem + ".");
      return;
    }
    if (isSlack && !ownerUserId.trim()) {
      setError(`Add your own Slack ${channelWords.slack.ownerId}.`);
      return;
    }
    if (isSlack && /[,\s;]/.test(ownerUserId.trim())) {
      setError(`Your own Slack ${channelWords.slack.ownerId} is a single one. Add other people below.`);
      return;
    }

    const payload: Record<string, unknown> = {};
    if (isTeams) {
      if (clientId.trim()) payload.client_id = clientId.trim();
      if (botToken.trim()) payload.client_secret = botToken.trim();
      if (tenantId.trim()) payload.tenant_id = tenantId.trim();
      payload.allowed_users = allowedUsers.trim();
      payload.home_channel = homeChannel.trim();
      payload.home_channel_name = homeChannelName.trim();
      payload.allow_all_users = allowAll === "true";
    } else if (isBuzz) {
      if (botToken.trim()) payload.private_key = botToken.trim();
      payload.relay_url = relayUrl.trim();
      if (channelWords.buzz.asksOwner) payload.owner_user_id = ownerUserId.trim();
      payload.allowed_users = allowedUsers.trim();
      payload.allowed_channels = allowedChannels.trim();
      payload.home_channel = homeChannel.trim();
      payload.allow_all_users = allowAll === "true";
    } else if (botToken.trim()) {
      payload.bot_token = botToken.trim();
    }

    if (isDiscord) {
      if (discordOwner.trim() && discordOwner.trim() !== cfgStr(config, "owner_user_id")) {
        payload.owner_user_id = discordOwner.trim();
      }
      payload.allowed_users = allowedUsers.trim();
      payload.allowed_roles = allowedRoles.trim();
      payload.allowed_channels = allowedChannels.trim();
      // What "Routines post in" shows, a picked one included, so a save
      // never stores something other than what the owner saw.
      payload.home_channel = discordShownHome.id.trim();
      payload.home_channel_name = discordShownHome.name.trim();
      payload.home_channel_thread_id = threadId.trim();
      payload.reply_to_mode = replyMode;
      payload.auto_thread = autoThread === "true";
      payload.require_mention = requireMention === "true";
      if (mEveryone !== "") payload.allow_mention_everyone = mEveryone === "true";
      if (mRoles !== "") payload.allow_mention_roles = mRoles === "true";
      if (mUsers !== "") payload.allow_mention_users = mUsers === "true";
      if (mReplied !== "") payload.allow_mention_replied_user = mReplied === "true";
    } else if (!isBuzz && !isTeams) {
      // Slack
      if (appToken.trim()) payload.app_token = appToken.trim();
      if (userToken.trim()) payload.user_token = userToken.trim();
      payload.owner_user_id = ownerUserId.trim();
      payload.allowed_users = allowedUsers.trim();
      payload.home_channel = homeChannel.trim();
      payload.home_channel_name = homeChannelName.trim();
      payload.relay_replies = relayReplies;
      payload.open_channels = openChannels.join(",");
    }

    setSaving(true);
    try {
      await api(
        `/api/agents/${encodeURIComponent(agentId)}/integrations/${provider.id}/runtime`,
        { method: "PUT", body: JSON.stringify(payload) },
      );
      if (!configured) {
        track(AnalyticsEvent.IntegrationConnected, { provider: provider.id, kind: "channel" });
      }
      setBotToken("");
      setAppToken("");
      setUserToken("");
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
      await onChanged();
      if (!configured && !isDiscord) onConnected?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDisconnect() {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}/integrations/${provider.id}`, {
        method: "DELETE",
      });
      await onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  const peopleNote = allowedUsers.trim() && channelWords.peopleNote?.(agentName ?? "your agent");
  const homeChannelFields = (
    <div className="grid grid-cols-2 gap-3">
      <TextField label="Home channel ID" hint="optional" value={homeChannel} onChange={setHomeChannel} placeholder="123…" />
      <TextField label="Home channel name" hint="optional" value={homeChannelName} onChange={setHomeChannelName} placeholder="general" />
    </div>
  );

  return (
    <div>
      <CardHeader logo={tileLogo(provider.id)} name={provider.name} pill={<StatusPill configured={configured} status={status} />}>
        {provider.description}
      </CardHeader>

      <div className="mt-5 space-y-4">
        {saved && <Notice tone="good">Saved.</Notice>}
        {error ? <Notice tone="bad">{error}</Notice> : configured && record?.problem && <Notice tone="bad">{record.problem}</Notice>}

        {isDiscord && <DiscordSetupGuide connected={configured} />}
        {isSlack && <SlackSetupGuide agentName={agentName} appId={slackInfo?.app_id} defaultOpen={!configured} />}
        {isBuzz && <BuzzSetupGuide />}
        {isTeams && <TeamsSetupGuide webhookUrl={webhookUrl || undefined} />}

        {isTeams && (
          <TextField
            label="Application (client) ID"
            hint={configured ? STORED_HINT : "from your Entra app"}
            value={clientId}
            onChange={setClientId}
            placeholder={configured ? UNCHANGED : "00000000-0000-0000-0000-000000000000"}
          />
        )}

        {/* Secrets */}
        <TextField
          label={isBuzz ? "Agent private key (nsec)" : isTeams ? "Client secret" : "Bot token"}
          hint={configured ? STORED_HINT : undefined}
          secret
          value={botToken}
          onChange={setBotToken}
          placeholder={configured ? UNCHANGED : isBuzz ? "nsec1…" : isTeams ? "Paste client secret value" : "Paste bot token"}
          problem={isSlack ? (slackBotProblem ?? slackCheckError) : null}
        >
          {isSlack && slackChecking && pastedSlackBot ? (
            <Fine>
              <span className="inline-flex items-center gap-1">
                <Loader2 className="size-3 animate-spin" /> Checking with Slack…
              </span>
            </Fine>
          ) : isSlack && slackInfo ? (
            <Fine tone="good">
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="size-3" />
                {slackInfo.bot_name ? `@${slackInfo.bot_name}` : "The bot"} in {slackInfo.team || "your workspace"}
              </span>
            </Fine>
          ) : null}
        </TextField>

        {isBuzz && (
          <TextField
            label="Community relay URL"
            hint="from your Buzz community settings"
            value={relayUrl}
            onChange={setRelayUrl}
            placeholder="https://yourteam.communities.buzz.xyz"
          />
        )}

        {isSlack && (
          <TextField
            label="App-level token"
            hint={configured ? STORED_HINT : undefined}
            secret
            value={appToken}
            onChange={setAppToken}
            placeholder={configured ? UNCHANGED : "xapp-…"}
            problem={slackAppProblem}
          >
            {slackInfo?.app_id && (
              <OutLink href={slackAppTokensUrl(slackInfo.app_id)} className="text-[11px] leading-4">
                Open App-Level Tokens for this app
              </OutLink>
            )}
          </TextField>
        )}

        {isDiscord && (
          <DiscordBotStatus config={config} owner={discordOwner} onOwnerChange={setDiscordOwner} onCheck={checkDiscord} />
        )}
        {/* Who else it answers sits in the open once there's a bot: by
            default only the owner gets a reply. */}
        {isDiscord && discordAppId && (
          <TextField
            label="Other people who can talk to it"
            hint="it answers only you until you add someone"
            value={allowedUsers}
            onChange={setAllowedUsers}
            placeholder="123…, 456…"
          >
            <Fine>
              Comma-separated Discord user IDs. In Discord, turn on{" "}
              <strong>Settings → Advanced → Developer Mode</strong>, then right-click the person and{" "}
              <strong>Copy User ID</strong>. {peopleNote}
            </Fine>
          </TextField>
        )}
        {isDiscord && discordAppId && (
          <DiscordHomeChannelField
            list={discordChannels}
            error={discordChannelsError}
            value={homeChannel}
            valueName={homeChannelName}
            onChange={(ch) => {
              setHomeChannel(ch.id);
              setHomeChannelName(ch.name);
              // A thread in the old channel would win over the new one.
              setThreadId("");
            }}
          />
        )}

        {isTeams && (
          <TextField
            label="Directory (tenant) ID"
            hint="your Microsoft 365 tenant"
            value={tenantId}
            onChange={setTenantId}
            placeholder="00000000-0000-0000-0000-000000000000"
          />
        )}

        {/* Who it answers */}
        {isBuzz && channelWords.buzz.asksOwner && (
          <TextField
            label="Your npub"
            hint="you — only you can approve what it asks for"
            value={ownerUserId}
            onChange={setOwnerUserId}
            placeholder="npub1…"
          />
        )}
        {(isBuzz || isTeams) && (
          <SelectField
            label="Who can talk to the agent"
            hint="access is always an explicit choice"
            value={allowAll}
            onChange={setAllowAll}
            options={
              <>
                <option value="false">
                  {isTeams
                    ? "Only the user IDs listed below"
                    : channelWords.buzz.asksOwner
                      ? "Only you and the npubs listed below"
                      : "Only the npubs listed below"}
                </option>
                <option value="true">{isTeams ? "Anyone in the tenant" : "Any member of the community"}</option>
              </>
            }
          >
            {allowAll === "true" && channelWords.peopleNote && <Fine>{channelWords.peopleNote(agentName ?? "your agent")}</Fine>}
          </SelectField>
        )}
        {isSlack &&
          (slackOwnerFound ? (
            <Field label="You in Slack" hint="what you say here is remembered as yours">
              <div className="flex h-9 items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 text-sm text-foreground">
                <span className="min-w-0 truncate">
                  You: <strong className="font-medium">@{slackInfo?.owner_name || ownerUserId.trim()}</strong>
                  <span className="text-muted-foreground"> · {ownerUserId.trim()}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setEditingOwner(true)}
                  className="shrink-0 text-[12px] font-medium text-primary hover:text-primary/80"
                >
                  Change
                </button>
              </div>
            </Field>
          ) : (
            <TextField
              label="Your Slack member ID"
              hint={
                !channelWords.slack.checksTypedOwner && slackInfo && !slackInfo.owner_user_id && !ownerUserId.trim()
                  ? `your email isn't in ${slackInfo.team || "this workspace"} — paste your member ID`
                  : "you — what you say here is remembered as yours"
              }
              value={ownerUserId}
              onChange={setOwnerUserId}
              placeholder={channelWords.slack.ownerPlaceholder}
            />
          ))}
        {!isDiscord && (
          <TextField
            label={isBuzz ? "Allowed npubs" : isSlack ? "Other people who can talk to it" : "Allowed user IDs"}
            hint={
              isBuzz
                ? "comma-separated npub1… keys — ignored when access is set to all members"
                : isTeams
                  ? "comma-separated Entra object IDs — ignored when access is set to anyone"
                  : channelWords.slack.peopleHint
            }
            value={allowedUsers}
            onChange={setAllowedUsers}
            placeholder={isBuzz ? "npub1…, npub1…" : isTeams ? "aaaa…-…, bbbb…-…" : "U01ABC2DEF3, U04XYZ5GHI6"}
          >
            {peopleNote && allowAll !== "true" && <Fine>{peopleNote}</Fine>}
          </TextField>
        )}
        {isSlack && (slackInfo || openChannels.length > 0) && (
          <SlackOpenChannelsField info={slackInfo} checking={slackChecking} value={openChannels} onChange={setOpenChannels} />
        )}

        {isBuzz && (
          <div className="grid grid-cols-2 gap-3">
            <TextField
              label="Channel UUIDs"
              hint="optional — channels to monitor"
              value={allowedChannels}
              onChange={setAllowedChannels}
              placeholder="ccc2bc1a-…, 9f41e2d0-…"
            />
            <TextField
              label="Home channel UUID"
              hint="optional — for routines & notifications"
              value={homeChannel}
              onChange={setHomeChannel}
              placeholder="ccc2bc1a-…"
            />
          </div>
        )}
        {isTeams && homeChannelFields}

        {/* Everything optional, one click away; open when some of it is in use. */}
        {isSlack && (
          <Fold title="Advanced" quiet defaultOpen={userTokenSaved || cfgStr(config, "relay_replies") !== ""}>
            <TextField
              label="User OAuth token"
              hint={userTokenSaved ? STORED_HINT : "optional — lets the agent read and search everything you can see, private channels included"}
              secret
              value={userToken}
              onChange={setUserToken}
              placeholder={userTokenSaved ? UNCHANGED : "xoxp-…"}
              problem={slackUserProblem}
            >
              {userTokenSaved && channelWords.slack.readerNote && <Fine>{channelWords.slack.readerNote(agentName ?? "Your agent")}</Fine>}
            </TextField>
            {homeChannelFields}
            <SelectField
              label="When a colleague replies in a channel or thread"
              hint="in addition to the reply in Slack"
              value={relayReplies}
              onChange={setRelayReplies}
              options={
                <>
                  <option value="">Do nothing extra</option>
                  <option value="imessage">Text me on iMessage</option>
                  <option value="telegram">Message me on Telegram</option>
                  <option value="azaris">Post to my Updates in Azaris</option>
                </>
              }
            />
          </Fold>
        )}
        {isDiscord && (
          <Fold
            title={discordAppId ? "Advanced: roles, channels and behaviour" : "Advanced: who it answers, channels and behaviour"}
            quiet
          >
            <p className="text-[12px] leading-5 text-muted-foreground/80">
              It answers you by default. To let others in or limit it to some channels, paste Discord IDs: turn on{" "}
              <strong>Settings → Advanced → Developer Mode</strong> in Discord, then right-click a person, role or channel
              and <strong>Copy ID</strong>.
            </p>
            {!discordAppId && (
              <>
                <TextField
                  label="Your Discord user ID"
                  hint="optional — found from the token"
                  value={discordOwner}
                  onChange={setDiscordOwner}
                  placeholder="123456789012345678"
                />
                <TextField
                  label="Other people who can talk to it"
                  hint="optional — comma-separated user IDs"
                  value={allowedUsers}
                  onChange={setAllowedUsers}
                  placeholder="123…, 456…"
                >
                  {peopleNote && <Fine>{peopleNote}</Fine>}
                </TextField>
              </>
            )}
            <TextField
              label="Allowed role IDs"
              hint="optional — anyone with one of these roles"
              value={allowedRoles}
              onChange={setAllowedRoles}
              placeholder="123…, 456…"
            />
            <TextField
              label="Allowed channel IDs"
              hint="optional — it only responds here"
              value={allowedChannels}
              onChange={setAllowedChannels}
              placeholder="123…, 456…"
            />
            <SelectField
              label="When to respond"
              hint="in server channels (DMs always respond)"
              value={requireMention}
              onChange={setRequireMention}
              options={
                <>
                  <option value="true">Only when @mentioned (default)</option>
                  <option value="false">Respond to every message</option>
                </>
              }
            />
            <SelectField
              label="On @mention"
              hint="where the agent puts its response"
              value={autoThread}
              onChange={setAutoThread}
              options={
                <>
                  <option value="true">Start a new thread per conversation</option>
                  <option value="false">Respond in the channel</option>
                </>
              }
            />
            <SelectField
              label="Reply style"
              hint="whether responses reply-reference your message"
              value={replyMode}
              onChange={setReplyMode}
              options={
                <>
                  <option value="first">Reply on the first message (default)</option>
                  <option value="all">Reply on every message</option>
                  <option value="off">Plain messages, no reply</option>
                </>
              }
            />
            <p className="text-[12px] leading-5 text-muted-foreground/80">
              Mention permissions control whether the bot is allowed to ping when its reply contains a mention. Leave on{" "}
              <em>Default</em> unless you have a reason to change them.
            </p>
            <MentionSelect label="@everyone / @here" value={mEveryone} onChange={setMEveryone} />
            <MentionSelect label="Role mentions" value={mRoles} onChange={setMRoles} />
            <MentionSelect label="User mentions" value={mUsers} onChange={setMUsers} />
            <MentionSelect label="Ping replied-to user" value={mReplied} onChange={setMReplied} />
            <TextField label="Home channel thread ID" hint="optional" value={threadId} onChange={setThreadId} placeholder="123…" />
          </Fold>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button type="button" disabled={saving} onClick={() => void handleSave()} className={cardButton.primary}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            {configured ? "Save changes" : "Connect"}
          </button>
          {configured && (
            <button type="button" disabled={deleting} onClick={() => void handleDisconnect()} className={cardButton.danger}>
              {deleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              Disconnect
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The Slack card's "Channels where anyone can talk to it": the channels the
 * bot is in, as checkboxes. A saved channel the bot has since left stays
 * listed, so it can be unticked. When Slack won't list the channels,
 * saved ones stay as plain ids: the bot may well still be in them. */
function SlackOpenChannelsField({
  info,
  checking,
  value,
  onChange,
}: {
  info: SlackBotInfo | null;
  checking: boolean;
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const label = "Channels where anyone can talk to it";
  const hint = "optional — no member IDs needed";
  const channels = info?.channels ?? [];
  const listed = new Set(channels.map((ch) => ch.id));
  const left = value.filter((id) => !listed.has(id));
  const bot = info?.bot_name ? `@${info.bot_name}` : "your agent";
  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  const row = (id: string, name: React.ReactNode, isPrivate?: boolean) => (
    <label
      key={id}
      className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm text-foreground hover:bg-muted/30"
    >
      <input
        type="checkbox"
        checked={value.includes(id)}
        onChange={() => toggle(id)}
        className="size-4 accent-primary"
      />
      <span className="min-w-0 truncate">{name}</span>
      {isPrivate && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="private channel" />}
    </label>
  );
  return (
    <Field label={label} hint={hint}>
      {!info ? (
        <p className="text-[12px] leading-5 text-muted-foreground">
          {checking
            ? "Looking up your channels…"
            : `${value.length} channel${value.length === 1 ? "" : "s"} open. Couldn't list your channels just now.`}
        </p>
      ) : info.channels_error ? (
        <>
          <p className="text-[12px] leading-5 text-muted-foreground">
            {info.channels_error === "missing_scope" ? (
              <>
                Couldn&apos;t list {bot}&apos;s channels: your Slack app is missing the channels:read scope. @mentions
                still work in channels it&apos;s in. To open channels to everyone, add channels:read and groups:read
                from the manifest in the setup guide and reinstall the app.
              </>
            ) : (
              <>Couldn&apos;t list {bot}&apos;s channels just now. Open this card again in a moment.</>
            )}
          </p>
          {value.length > 0 && (
            <div className="max-h-56 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border">
              {value.map((id) => row(id, id))}
            </div>
          )}
        </>
      ) : channels.length === 0 && left.length === 0 ? (
        <p className="text-[12px] leading-5 text-muted-foreground">
          {bot} isn&apos;t in a channel yet. In Slack, type <strong>/invite {bot}</strong> in a channel, then open
          this card again.
        </p>
      ) : (
        <div className="max-h-56 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border">
          {channels.map((ch) => row(ch.id, `#${ch.name}`, ch.private))}
          {left.map((id) =>
            row(
              id,
              <>
                {id} <span className="text-muted-foreground">· {bot} isn&apos;t in this channel anymore</span>
              </>,
            ),
          )}
        </div>
      )}
      {info?.channels_public_only && !info.channels_error && (
        <p className="text-[11px] leading-4 text-muted-foreground/80">
          Only public channels are listed: your Slack app was installed without the groups:read scope. Update it from
          the manifest in the setup guide and reinstall it to see private channels.
        </p>
      )}
      {value.length > 0 && (
        <p className="text-[11px] leading-4 text-muted-foreground/80">
          {channelWords.slack.openNote}
        </p>
      )}
    </Field>
  );
}

/** The Discord card's "Routines post in": the bot's postable channels, by
 * server when it is in more than one. An empty value shows the channel the
 * list has selected, and saving sends that one. */
function DiscordHomeChannelField({
  list,
  error,
  value,
  valueName,
  onChange,
}: {
  list: { channels: DiscordChannel[]; selected: string } | null;
  error: string | null;
  value: string;
  valueName: string;
  onChange: (ch: DiscordChannel) => void;
}) {
  const hint = "where scheduled posts and reminders go";
  const none = channelWords.discord.noHome;
  const current = value ? `#${valueName || value}` : "";
  if (!list) {
    return (
      <Field label="Routines post in" hint={hint}>
        <p className="text-[12px] leading-5 text-muted-foreground">
          {error
            ? `${current || none || "No channel yet"}. Couldn't list your channels: ${error}`
            : current || "Looking up your channels…"}
        </p>
      </Field>
    );
  }
  if (list.channels.length === 0) {
    return (
      <Field label="Routines post in" hint={hint}>
        <p className="text-[12px] leading-5 text-muted-foreground">
          {current || none ? `${current || none}. ` : ""}
          Your bot can&apos;t post in a server yet. Add it with <strong>Add to your server</strong> above, then open
          this card again to choose a channel.
        </p>
      </Field>
    );
  }
  const selected = value || list.selected;
  const servers = Array.from(new Set(list.channels.map((ch) => ch.guild_id)));
  const option = (ch: DiscordChannel) => (
    <option key={ch.id} value={ch.id}>
      #{ch.name}
    </option>
  );
  return (
    <SelectField
      label="Routines post in"
      hint={hint}
      value={selected}
      onChange={(id) => {
        const ch = list.channels.find((c) => c.id === id);
        if (ch || none) onChange(ch ?? { id: "", name: "", guild_id: "", guild_name: "" });
      }}
      options={
        <>
        {(none || !selected) && <option value="">{none || "Choose a channel"}</option>}
        {value && !list.channels.some((ch) => ch.id === value) && (
          <option value={value}>{current} (the bot can&apos;t post here)</option>
        )}
        {servers.length > 1
          ? servers.map((id) => {
              const inServer = list.channels.filter((ch) => ch.guild_id === id);
              return (
                <optgroup key={id} label={inServer[0]?.guild_name || "Server"}>
                  {inServer.map(option)}
                </optgroup>
              );
            })
          : list.channels.map(option)}
        </>
      }
    >
      <Fine>
        A routine set up inside a Discord thread answers in that thread. To have it post here, ask your agent to send it
        to the Discord channel.
      </Fine>
    </SelectField>
  );
}

function MentionSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Mention;
  onChange: (v: Mention) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span className="text-[13px] text-foreground">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as Mention)}
        className="h-8 w-32 rounded-lg border border-border bg-background px-2 text-[13px] text-foreground outline-none focus:border-primary/60"
      >
        <option value="">Default</option>
        <option value="true">Allow</option>
        <option value="false">Deny</option>
      </select>
    </label>
  );
}

/** What state a channel is in. Nothing until it has been set up. */
export function StatusPill({ configured, status }: { configured: boolean; status: string }) {
  if (status === "connected") return <Pill tone="good">Connected</Pill>;
  if (status === "error") return <Pill tone="bad">Error</Pill>;
  if (!configured) return null;
  if (status === "connecting") return <Pill tone="quiet">Connecting…</Pill>;
  if (status === "waiting") return <Pill tone="quiet">Not finished</Pill>;
  return <Pill tone="quiet">Not connected</Pill>;
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const detail =
      typeof err.body === "object" && err.body !== null && "error" in err.body
        ? String((err.body as { error?: unknown }).error ?? "")
        : "";
    if (detail) return detail;
  }
  return err instanceof Error ? err.message : "Request failed.";
}
