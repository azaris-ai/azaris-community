// Categorize a Hermes tool-progress event into an icon: a provider logo for
// Composio/integration tools, a category glyph for the built-ins (web search,
// terminal, files, memory). Deterministic from the tool NAME — Composio tools
// are prefixed by provider (GOOGLESUPER_*, INSTAGRAM_*, QUICKBOOKS_*, …), the
// built-ins have stable names (web_tools, terminal, …). Falls back to the
// event's own emoji, then a wrench, so coverage is never lost.
//
// A provider entry points at a /providers/*.svg (the same assets the
// integrations cards use); a category entry names a lucide icon the caller
// renders. Kept as data, not JSX, so it's importable anywhere.

import { providerLogo } from "@/lib/provider-logo";
import { toolApp } from "@/lib/tool-apps";

export type ToolIcon =
  | { kind: "provider"; /** Unset when there is no logo of it here. */ src?: string; label: string }
  | { kind: "lucide"; name: ToolLucide; label: string };

// The small set of lucide icons the ToolActivity renderer maps. Keep in sync
// with the switch in chat-content's ToolIconView.
export type ToolLucide =
  | "globe"
  | "terminal"
  | "file"
  | "brain"
  | "image"
  | "search"
  | "wrench";

// Composio/provider prefix → /providers svg slug. The prefix is the toolkit
// name Composio stamps on every tool it exposes.
// Platform-side tools have no provider prefix to derive a name from; they
// are named here, in the customer's words.
const PLATFORM_TOOL_NAMES: Record<string, string> = {
  AZARIS_GMAIL_IMPORT_MESSAGE: "Google Workspace · Add email to inbox",
  AZARIS_GMAIL_SEND_INLINE: "Google Workspace · Send email with inline images",
  AZARIS_UPLOAD_ATTACHMENT: "Upload attachment",
};

// Memory tools are named for what they do, never for the vendor behind them:
// the owner sees "Memory · Search", not honcho_search.
const MEMORY_TOOL_NAMES: Record<string, string> = {
  honcho_search: "Memory · Search",
  honcho_reasoning: "Memory · Recall",
  honcho_profile: "Memory · Profile",
  honcho_context: "Memory · Context",
  honcho_conclude: "Memory · Save",
  memory: "Memory · Update",
};

const PROVIDER_PREFIX: Array<[RegExp, string, string]> = [
  [/^GMAIL_/i, "gmail", "Gmail"],
  [/^GOOGLESUPER_|^AZARIS_GMAIL_|^GOOGLE(CALENDAR|DRIVE|DOCS|SHEETS)_/i, "google_workspace", "Google Workspace"],
  [/^INSTAGRAM_/i, "instagram", "Instagram"],
  [/^FACEBOOK_/i, "facebook", "Facebook"],
  [/^META_/i, "meta_ads", "Meta"],
  [/^LINKEDIN_/i, "linkedin", "LinkedIn"],
  [/^QUICKBOOKS_/i, "quickbooks", "QuickBooks"],
  [/^SQUARE_|^AZARIS_SQUARE_/i, "square", "Square"],
  [/^SLACK_/i, "slack", "Slack"],
  [/^NOTION_/i, "notion", "Notion"],
  [/^HUBSPOT_/i, "hubspot", "HubSpot"],
  [/^SHOPIFY_/i, "shopify", "Shopify"],
  [/^ASI_/i, "asi_smartlink", "ASI SmartLink"],
  [/^N8N_/i, "n8n", "n8n"],
  [/^KITCHEN_/i, "kitchen", "Kitchen"],
  [/^THRIVECART_/i, "thrivecart", "ThriveCart"],
  [/^KARTRA_/i, "kartra", "Kartra"],
  [/^TOAST_/i, "toast", "Toast"],
  [/^VELOCE_/i, "veloce", "Veloce"],
  [/^WOOCOMMERCE_/i, "woocommerce", "WooCommerce"],
  [/^WALMART_/i, "walmart", "Walmart"],
  [/^EBAY_/i, "ebay", "eBay"],
  [/^FIKEN_/i, "fiken", "Fiken"],
  [/^SPOTIFY_/i, "spotify", "Spotify"],
  [/^MOTIVE_/i, "motive", "Motive"],
  [/^SAMSARA_/i, "samsara", "Samsara"],
  [/^FULLBAY_/i, "fullbay", "Fullbay"],
  [/^KALSHI_/i, "kalshi", "Kalshi"],
  [/^RFMS_/i, "rfms", "RFMS"],
  [/^TIDYCAL_/i, "tidycal", "TidyCal"],
  [/^LETSBOOK_/i, "letsbook", "Let's Book"],
  [/^APPLE_CALENDAR_/i, "apple_calendar", "Apple Calendar"],
  [/^PIKZELS_/i, "pikzels", "Pikzels"],
  [/^CRAYO_/i, "crayo", "Crayo"],
  [/^DEPUTY_/i, "deputy", "Deputy"],
  [/^SPROUT_/i, "sprout_social", "Sprout Social"],
  [/^BLOTATO_/i, "blotato", "Blotato"],
  [/^OPUSCLIP_/i, "opusclip", "OpusClip"],
  [/^NETLIFY_/i, "netlify", "Netlify"],
  // The customer's own Composio account: Composio's meta-tools
  // (COMPOSIO_SEARCH_TOOLS, COMPOSIO_MULTI_EXECUTE_TOOL, …).
  [/^COMPOSIO_/i, "composio_connect", "Composio"],
  // Home Assistant's MCP server exposes Assist intents (HassTurnOn,
  // HassLightSet, GetLiveContext): camel case, no provider prefix.
  [/^Hass[A-Z]|^GetLiveContext$/, "home_assistant", "Home Assistant"],
  [/^STRIPE_/i, "stripe", "Stripe"],
  [/^GITHUB_/i, "github", "GitHub"],
  [/^LINEAR_/i, "linear", "Linear"],
  [/^ASANA_/i, "asana", "Asana"],
  [/^FIGMA_/i, "figma", "Figma"],
  [/^ZOOM_/i, "zoom", "Zoom"],
  [/^CALENDLY_/i, "calendly", "Calendly"],
  [/^KLAVIYO_/i, "klaviyo", "Klaviyo"],
  [/^SUPABASE_/i, "supabase", "Supabase"],
  [/^POSTHOG_/i, "posthog", "PostHog"],
  [/^SENTRY_/i, "sentry_diagnostics", "Sentry"],
  [/^FLY_/i, "fly_diagnostics", "Fly.io"],
  [/^ROAM_/i, "roam", "Roam"],
  [/^WIX_MCP_/i, "wix", "Wix"],
];

// Built-in tool name → category glyph. Matched on a lowercased contains, so
// "tools.web_tools" and "web_search" both hit "search".
const CATEGORY: Array<[RegExp, ToolLucide, string]> = [
  [/web[_.]?search|web[_.]?tools|tavily|keenable|browse/i, "globe", "Web search"],
  [/terminal|shell|bash|exec|command/i, "terminal", "Terminal"],
  [/read[_.]?file|write[_.]?file|edit|file|fs[_.]|glob|grep/i, "file", "Files"],
  [/memory|honcho|recall|remember/i, "brain", "Memory"],
  [/image|photo|vision|screenshot|render/i, "image", "Image"],
  [/search|query|lookup|find/i, "search", "Search"],
];

// Remote MCP servers name their own tools (mcp__metricool__get_brands):
// nothing provider-shaped is left once the transport prefix goes, so these
// are known by the server instead. Server → [/providers svg slug, label].
const MCP_SERVER_PROVIDERS: Record<string, [string, string]> = {
  metricool: ["metricool", "Metricool"],
  sandcastles: ["sandcastles", "Sandcastles"],
  tradingview: ["tradingview", "TradingView"],
  flodesk: ["flodesk", "Flodesk"],
  replit: ["replit", "Replit"],
  lovable: ["lovable", "Lovable"],
  whop_mcp: ["whop_mcp", "Whop"],
  structured: ["structured", "Structured"],
  ubersuggest: ["ubersuggest", "Ubersuggest"],
  twenty_mcp: ["twenty_mcp", "Twenty"],
  insightly: ["insightly", "Insightly"],
  ringcentral: ["ringcentral", "RingCentral"],
  zoom_phone: ["zoom", "Zoom Phone"],
  outscraper: ["outscraper", "Outscraper"],
  commas: ["commas", "Commas"],
  songstats: ["songstats", "Songstats"],
  plaud: ["plaud", "Plaud"],
  fieldy: ["fieldy", "Fieldy"],
  eztexting: ["eztexting", "EZ Texting"],
  jotform_form_backend: ["jotform_form_backend", "Jotform Form Backend"],
  shade: ["shade", "Shade"],
  weweb: ["weweb", "WeWeb"],
  cognitoforms: ["cognitoforms", "Cognito Forms"],
  creativeos: ["creativeos", "CreativeOS"],
  monarch: ["monarch", "Monarch"],
  // Zapier MCP's meta-tools (execute_zapier_write_action, …), and in managed
  // mode one tool per action the owner added.
  zapier: ["zapier", "Zapier"],
  assembly: ["assembly", "Assembly"],
  riverside: ["riverside", "Riverside"],
  justcall: ["justcall", "JustCall"],
  paypal: ["paypal", "PayPal"],
  kajabi: ["kajabi", "Kajabi"],
  superwall: ["superwall", "Superwall"],
  revenuecat: ["revenuecat", "RevenueCat"],
  etoro: ["etoro", "eToro"],
  cloudways: ["cloudways", "Cloudways"],
  docusign: ["docusign", "DocuSign"],
  oura: ["oura", "Oura"],
  whoop: ["whoop", "WHOOP"],
  // Buffer's own tool names (get_account, create_post, …) carry no prefix.
  buffer: ["buffer", "Buffer"],
};

/** Every /providers logo a tool can show. tool-icons.test.ts checks each file
 * exists, so a mapping can't borrow another company's mark while it waits
 * for its own (LinkedIn once showed Linear's). */
export const TOOL_LOGO_SLUGS: readonly string[] = [
  ...new Set([...PROVIDER_PREFIX.map(([, slug]) => slug), ...Object.values(MCP_SERVER_PROVIDERS).map(([slug]) => slug)]),
];

// Hermes exposes MCP-delivered tools as mcp__<server>__<TOOL>; the provider
// prefixes above are on the bare TOOL. Strip the transport prefix before any
// matching or the whole Composio catalog (including multi-account servers
// like google_workspace_composio_2) falls through to the wrench.
function stripMcpPrefix(tool: string): string {
  return (tool || "").replace(/^mcp__[a-z0-9_.-]+__/i, "");
}

/** The MCP server a tool came from ("metricool"), or "" for other tools. */
export function mcpServerOf(tool: string): string {
  return (/^mcp__([a-z0-9_.-]+?)__/i.exec(tool || "")?.[1] ?? "").toLowerCase();
}

export function toolIcon(tool: string): ToolIcon {
  const server = MCP_SERVER_PROVIDERS[mcpServerOf(tool)];
  if (server) return { kind: "provider", src: providerLogo(server[0]), label: server[1] };
  const t = stripMcpPrefix(tool);
  for (const [re, slug, label] of PROVIDER_PREFIX) {
    if (re.test(t)) return { kind: "provider", src: providerLogo(slug), label };
  }
  const app = toolApp(tool);
  if (app) return { kind: "provider", src: app.logo, label: app.name };
  for (const [re, name, label] of CATEGORY) {
    if (re.test(t)) return { kind: "lucide", name, label };
  }
  return { kind: "lucide", name: "wrench", label: "Tool" };
}

/** Customer-readable name for a tool call: provider tools become
 * "<Provider> · <Action>" ("Google Workspace · Fetch emails"), everything
 * else keeps its (mcp-stripped) name. The activity log should read as what
 * happened, not as an internal slug. */
export function toolDisplayName(tool: string): string {
  const t = stripMcpPrefix(tool);
  const named = PLATFORM_TOOL_NAMES[t.toUpperCase()] ?? MEMORY_TOOL_NAMES[t.toLowerCase()];
  if (named) return named;
  // A Honcho tool added after this list still never shows the vendor.
  if (/^honcho_/i.test(t)) return "Memory";
  const server = MCP_SERVER_PROVIDERS[mcpServerOf(tool)];
  if (server) {
    // The server's own snake or kebab case (schedule_post, videos-watchlist).
    const action = t.replace(/[_-]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim();
    return action ? `${server[1]} · ${action.charAt(0).toUpperCase()}${action.slice(1)}` : server[1];
  }
  for (const [re, , label] of PROVIDER_PREFIX) {
    if (re.test(t)) {
      // Provider-prefixed snake case (GOOGLESUPER_FETCH_EMAILS) drops the
      // prefix; camel-cased intents (HassTurnOn, GetLiveContext) split on
      // the humps instead.
      // A two-word prefix (APPLE_CALENDAR_LIST_EVENTS) drops whole.
      const multi = /^APPLE_CALENDAR_/i.test(t) ? "APPLE_CALENDAR_".length : 0;
      const action = (multi
        ? t.slice(multi).split("_").join(" ")
        : t.includes("_")
        ? t.split("_").slice(1).join(" ")
        : t.replace(/^Hass/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2"))
        .toLowerCase()
        .trim();
      return action
        ? `${label} · ${action.charAt(0).toUpperCase()}${action.slice(1)}`
        : label;
    }
  }
  const app = toolApp(tool);
  if (app) {
    const action = app.action.replace(/_+/g, " ").toLowerCase().trim();
    return `${app.name} · ${action.charAt(0).toUpperCase()}${action.slice(1)}`;
  }
  return t;
}
