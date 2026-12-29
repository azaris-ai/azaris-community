// Each agent is its own Slack app, created by the owner in their workspace.
// This is what the card needs to make that short: the app manifest, a link
// that opens Slack's "create from manifest" with it already filled in, the
// link to that app's App-Level Tokens once we know its id, and a quick check
// that a pasted token is the kind its field wants (the server asks Slack
// itself before saving).

/** Slack caps an app's name at 35 characters. */
const NAME_LIMIT = 35;

// The scope and event lists mirror what the agent runtime's Slack channel
// actually uses; channels:history/groups:history are the ones people miss by
// hand, and without them the bot never receives channel messages.
// users:read.email lets Azaris find people by their email. The user scopes exist for
// the optional User OAuth Token: reading as the installer (private channels
// included) and search, which Slack only grants to users.
export function slackManifest(agentName?: string) {
  const name = (agentName?.trim() || "Azaris Agent").slice(0, NAME_LIMIT);
  return {
    display_information: { name },
    features: {
      app_home: {
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false,
      },
      bot_user: { display_name: name, always_online: true },
    },
    oauth_config: {
      scopes: {
        bot: [
          "app_mentions:read",
          "channels:history",
          "channels:join",
          "channels:read",
          "chat:write",
          "files:read",
          "files:write",
          "groups:history",
          "groups:read",
          "im:history",
          "im:read",
          "im:write",
          "mpim:history",
          "mpim:read",
          "mpim:write",
          "users:read",
          "users:read.email",
        ],
        user: [
          "channels:history",
          "channels:read",
          "groups:history",
          "groups:read",
          "im:history",
          "im:read",
          "mpim:history",
          "mpim:read",
          "search:read",
          "users:read",
        ],
      },
    },
    settings: {
      event_subscriptions: {
        bot_events: [
          "app_mention",
          "message.channels",
          "message.groups",
          "message.im",
          "message.mpim",
        ],
      },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
    },
  };
}

/** The manifest as the guide shows it, for pasting by hand. */
export function slackManifestText(agentName?: string): string {
  return JSON.stringify(slackManifest(agentName), null, 2);
}

/** Opens Slack's "Create an app from a manifest" with this agent's app
 * filled in: the owner picks a workspace, then Next and Create. */
export function slackCreateAppUrl(agentName?: string): string {
  return (
    "https://api.slack.com/apps?new_app=1&manifest_json=" +
    encodeURIComponent(JSON.stringify(slackManifest(agentName)))
  );
}

/** The app's Basic Information page, where App-Level Tokens are made. */
export function slackAppTokensUrl(appId: string): string {
  return `https://api.slack.com/apps/${encodeURIComponent(appId)}/general`;
}

export type SlackTokenKind = "bot" | "app" | "user";

const KINDS: Record<SlackTokenKind, { prefix: string; name: string }> = {
  bot: { prefix: "xoxb-", name: "bot token" },
  app: { prefix: "xapp-", name: "app-level token" },
  user: { prefix: "xoxp-", name: "User OAuth token" },
};

/** Why a pasted value can't be this field's token, or null when it can.
 * Blank is fine: on a connected card it keeps the stored token. */
export function slackTokenProblem(value: string, kind: SlackTokenKind): string | null {
  const v = value.trim();
  if (!v) return null;
  const want = KINDS[kind];
  if (v.startsWith(want.prefix)) return null;
  const other = (Object.keys(KINDS) as SlackTokenKind[]).find(
    (k) => k !== kind && v.startsWith(KINDS[k].prefix),
  );
  if (other) {
    return `That's the ${KINDS[other].name} (${KINDS[other].prefix}…). The ${want.name} starts with ${want.prefix}`;
  }
  return `A Slack ${want.name} starts with ${want.prefix}`;
}

/** What a bot token says (POST …/slack/check). */
export interface SlackBotInfo {
  team: string;
  team_id: string;
  team_url?: string;
  bot_user_id: string;
  bot_name?: string;
  app_id?: string;
  owner_user_id?: string;
  owner_name?: string;
  /** The channels the bot is in, by name (the card's open channels). */
  channels?: SlackChannel[];
  /** Slack refused private channels (an install without groups:read). */
  channels_public_only?: boolean;
  /** The channel listing failed, so `channels` says nothing about where the
   * bot is: the app lacks channels:read, or Slack didn't answer. */
  channels_error?: "missing_scope" | "unavailable";
}

/** One channel the bot has been invited to. */
export interface SlackChannel {
  id: string;
  name: string;
  private?: boolean;
}
