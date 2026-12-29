import { describe, expect, it, vi } from "vitest";

import { mcpServerOf, toolDisplayName, toolIcon } from "./tool-icons";

// Which logos there are is the app's own business.
vi.mock("@/lib/provider-logo", () => ({ providerLogo: (slug: string) => `/providers/${slug}.svg` }));

describe("provider logos", () => {
  it("are each service's own mark", () => {
    expect(toolIcon("mcp__instagram__INSTAGRAM_GET_USER_MEDIA")).toEqual({ kind: "provider", src: "/providers/instagram.svg", label: "Instagram" });
    expect(toolDisplayName("INSTAGRAM_GET_USER_MEDIA")).toBe("Instagram · Get user media");
    expect(toolIcon("FACEBOOK_GET_PAGE_POSTS")).toEqual({ kind: "provider", src: "/providers/facebook.svg", label: "Facebook" });
    expect(toolIcon("mcp__meta_ads__meta_ads_get_insights")).toEqual({ kind: "provider", src: "/providers/meta_ads.svg", label: "Meta" });
    expect(toolIcon("LINKEDIN_CREATE_LINKED_IN_POST")).toEqual({ kind: "provider", src: "/providers/linkedin.svg", label: "LinkedIn" });
    expect(toolIcon("QUICKBOOKS_READ_ACCOUNT")).toEqual({ kind: "provider", src: "/providers/quickbooks.svg", label: "QuickBooks" });
    expect(toolIcon("ebay_list_payouts")).toEqual({ kind: "provider", src: "/providers/ebay.svg", label: "eBay" });
    expect(toolIcon("mcp__fiken__fiken_unpaid_bills")).toEqual({ kind: "provider", src: "/providers/fiken.svg", label: "Fiken" });
    expect(toolIcon("mcp__spotify__spotify_play")).toEqual({ kind: "provider", src: "/providers/spotify.svg", label: "Spotify" });
    expect(toolIcon("SQUARE_LIST_PAYMENTS")).toEqual({ kind: "provider", src: "/providers/square.svg", label: "Square" });
    expect(toolIcon("AZARIS_SQUARE_LIST_PAYOUTS")).toEqual({ kind: "provider", src: "/providers/square.svg", label: "Square" });
  });
});

describe("remote MCP servers", () => {
  it("are known by their server name", () => {
    expect(mcpServerOf("mcp__metricool__get_brands")).toBe("metricool");
    expect(mcpServerOf("mcp__google_workspace_composio_2__GOOGLESUPER_FETCH_EMAILS")).toBe("google_workspace_composio_2");
    expect(mcpServerOf("terminal")).toBe("");
    expect(toolIcon("mcp__metricool__get_brands")).toEqual({ kind: "provider", src: "/providers/metricool.svg", label: "Metricool" });
    expect(toolDisplayName("mcp__metricool__schedule_post")).toBe("Metricool · Schedule post");
    expect(toolDisplayName("mcp__sandcastles__videos-watchlist")).toBe("Sandcastles · Videos watchlist");
    expect(toolIcon("mcp__tradingview__search_symbols")).toEqual({ kind: "provider", src: "/providers/tradingview.svg", label: "TradingView" });
    expect(toolDisplayName("mcp__tradingview__create_price_alert")).toBe("TradingView · Create price alert");
    expect(toolIcon("mcp__flodesk__get_email_stats")).toEqual({ kind: "provider", src: "/providers/flodesk.svg", label: "Flodesk" });
    expect(toolDisplayName("mcp__flodesk__list_subscribers")).toBe("Flodesk · List subscribers");
    expect(toolIcon("mcp__replit__create_app_from_prompt")).toEqual({ kind: "provider", src: "/providers/replit.svg", label: "Replit" });
    expect(toolDisplayName("mcp__replit__publish_app")).toBe("Replit · Publish app");
    expect(toolIcon("mcp__structured__create_task")).toEqual({ kind: "provider", src: "/providers/structured.svg", label: "Structured" });
    expect(toolIcon("mcp__lovable__send_message")).toEqual({ kind: "provider", src: "/providers/lovable.svg", label: "Lovable" });
    expect(toolDisplayName("mcp__lovable__deploy_project")).toBe("Lovable · Deploy project");
    expect(toolIcon("mcp__whop_mcp__payments_refund")).toEqual({ kind: "provider", src: "/providers/whop_mcp.svg", label: "Whop" });
    expect(toolDisplayName("mcp__whop_mcp__memberships_list")).toBe("Whop · Memberships list");
    expect(toolIcon("mcp__ubersuggest__keyword_overview")).toEqual({ kind: "provider", src: "/providers/ubersuggest.svg", label: "Ubersuggest" });
    expect(toolDisplayName("mcp__ubersuggest__domain_overview")).toBe("Ubersuggest · Domain overview");
    expect(toolIcon("mcp__outscraper__google_maps_search")).toEqual({ kind: "provider", src: "/providers/outscraper.svg", label: "Outscraper" });
    expect(toolDisplayName("mcp__outscraper__emails_and_contacts")).toBe("Outscraper · Emails and contacts");
    expect(toolIcon("mcp__commas__list_transactions")).toEqual({ kind: "provider", src: "/providers/commas.svg", label: "Commas" });
    expect(toolDisplayName("mcp__commas__search_customers")).toBe("Commas · Search customers");
    expect(toolIcon("mcp__twenty_mcp__execute_tool")).toEqual({ kind: "provider", src: "/providers/twenty_mcp.svg", label: "Twenty" });
    expect(toolDisplayName("mcp__twenty_mcp__get_tool_catalog")).toBe("Twenty · Get tool catalog");
    expect(toolIcon("mcp__insightly__search_contacts")).toEqual({ kind: "provider", src: "/providers/insightly.svg", label: "Insightly" });
    expect(toolDisplayName("mcp__insightly__create_task")).toBe("Insightly · Create task");
    expect(toolIcon("mcp__ringcentral__get_my_call_activity")).toEqual({ kind: "provider", src: "/providers/ringcentral.svg", label: "RingCentral" });
    expect(toolDisplayName("mcp__ringcentral__send_sms")).toBe("RingCentral · Send sms");
    expect(toolIcon("mcp__songstats__get_artist_stats")).toEqual({ kind: "provider", src: "/providers/songstats.svg", label: "Songstats" });
    expect(toolDisplayName("mcp__songstats__get_artist_stats")).toBe("Songstats · Get artist stats");
    expect(toolIcon("mcp__plaud__list_files")).toEqual({ kind: "provider", src: "/providers/plaud.svg", label: "Plaud" });
    expect(toolDisplayName("mcp__plaud__get_transcript")).toBe("Plaud · Get transcript");
    expect(toolIcon("mcp__fieldy__search_conversations")).toEqual({ kind: "provider", src: "/providers/fieldy.svg", label: "Fieldy" });
    expect(toolDisplayName("mcp__fieldy__get_transcript")).toBe("Fieldy · Get transcript");
    expect(toolIcon("mcp__eztexting__message_send")).toEqual({ kind: "provider", src: "/providers/eztexting.svg", label: "EZ Texting" });
    expect(toolDisplayName("mcp__eztexting__conversation_list")).toBe("EZ Texting · Conversation list");
    expect(toolIcon("mcp__jotform_form_backend__create_form_backend")).toEqual({ kind: "provider", src: "/providers/jotform_form_backend.svg", label: "Jotform Form Backend" });
    expect(toolDisplayName("mcp__jotform_form_backend__list_form_responses")).toBe("Jotform Form Backend · List form responses");
    expect(toolIcon("mcp__shade__browse")).toEqual({ kind: "provider", src: "/providers/shade.svg", label: "Shade" });
    expect(toolDisplayName("mcp__shade__manage_files")).toBe("Shade · Manage files");
    expect(toolIcon("mcp__weweb__editElement")).toEqual({ kind: "provider", src: "/providers/weweb.svg", label: "WeWeb" });
    expect(toolDisplayName("mcp__weweb__getPageSemantic")).toBe("WeWeb · Get page semantic");
    expect(toolIcon("mcp__cognitoforms__get_entry")).toEqual({ kind: "provider", src: "/providers/cognitoforms.svg", label: "Cognito Forms" });
    expect(toolDisplayName("mcp__cognitoforms__get_entries_in_view")).toBe("Cognito Forms · Get entries in view");
    expect(toolIcon("mcp__creativeos__search_templates")).toEqual({ kind: "provider", src: "/providers/creativeos.svg", label: "CreativeOS" });
    expect(toolDisplayName("mcp__creativeos__generate_ad")).toBe("CreativeOS · Generate ad");
    expect(toolIcon("mcp__monarch__get_transactions")).toEqual({ kind: "provider", src: "/providers/monarch.svg", label: "Monarch" });
    expect(toolDisplayName("mcp__monarch__update_transaction")).toBe("Monarch · Update transaction");
    expect(toolIcon("mcp__assembly__clients")).toEqual({ kind: "provider", src: "/providers/assembly.svg", label: "Assembly" });
    expect(toolDisplayName("mcp__assembly__message_channels")).toBe("Assembly · Message channels");
    expect(toolIcon("mcp__riverside__editing_remove_fillers")).toEqual({ kind: "provider", src: "/providers/riverside.svg", label: "Riverside" });
    expect(toolDisplayName("mcp__riverside__platform_list_recordings")).toBe("Riverside · Platform list recordings");
    expect(toolIcon("mcp__justcall__list_calls")).toEqual({ kind: "provider", src: "/providers/justcall.svg", label: "JustCall" });
    expect(toolDisplayName("mcp__justcall__get_call_ai_analysis")).toBe("JustCall · Get call ai analysis");
    expect(toolIcon("mcp__paypal__list_transactions")).toEqual({ kind: "provider", src: "/providers/paypal.svg", label: "PayPal" });
    expect(toolDisplayName("mcp__paypal__create_refund")).toBe("PayPal · Create refund");
    expect(toolIcon("mcp__kajabi__get_revenue_analytics")).toEqual({ kind: "provider", src: "/providers/kajabi.svg", label: "Kajabi" });
    expect(toolDisplayName("mcp__kajabi__send_dm")).toBe("Kajabi · Send dm");
    expect(toolIcon("mcp__superwall__apps_statistics")).toEqual({ kind: "provider", src: "/providers/superwall.svg", label: "Superwall" });
    expect(toolDisplayName("mcp__superwall__paywalls_publish")).toBe("Superwall · Paywalls publish");
    expect(toolIcon("mcp__revenuecat__get-overview-metrics")).toEqual({ kind: "provider", src: "/providers/revenuecat.svg", label: "RevenueCat" });
    expect(toolIcon("mcp__revenuecat__render_paywall_screenshot")).toEqual({ kind: "provider", src: "/providers/revenuecat.svg", label: "RevenueCat" });
    expect(toolIcon("mcp__etoro__place-trade")).toEqual({ kind: "provider", src: "/providers/etoro.svg", label: "eToro" });
    expect(toolIcon("mcp__cloudways__server_create")).toEqual({ kind: "provider", src: "/providers/cloudways.svg", label: "Cloudways" });
    expect(toolIcon("mcp__docusign__createEnvelope")).toEqual({ kind: "provider", src: "/providers/docusign.svg", label: "DocuSign" });
    expect(toolDisplayName("mcp__docusign__getEnvelopes")).toBe("DocuSign · Get envelopes");
  });
  it("leave provider-prefixed tools as they were", () => {
    expect(toolDisplayName("mcp__google_workspace_composio__GOOGLESUPER_FETCH_EMAILS")).toBe("Google Workspace · Fetch emails");
    expect(toolDisplayName("mcp__apps__GMAIL_FETCH_EMAILS")).toBe("Gmail · Fetch emails");
    expect(toolIcon("mcp__apps__GMAIL_SEND_EMAIL")).toEqual({ kind: "provider", src: "/providers/gmail.svg", label: "Gmail" });
    expect(toolIcon("mcp__srv__terminal")).toEqual({ kind: "lucide", name: "terminal", label: "Terminal" });
  });
});

describe("Kitchen", () => {
  it("shows its tools as Kitchen actions", () => {
    expect(toolIcon("mcp__kitchen__kitchen_create_note")).toEqual({ kind: "provider", src: "/providers/kitchen.svg", label: "Kitchen" });
    expect(toolDisplayName("mcp__kitchen__kitchen_recent_activity")).toBe("Kitchen · Recent activity");
  });
});

describe("Sprout Social", () => {
  it("shows its tools as Sprout Social actions", () => {
    expect(toolIcon("mcp__sprout_social__sprout_post_analytics")).toEqual({ kind: "provider", src: "/providers/sprout_social.svg", label: "Sprout Social" });
    expect(toolDisplayName("mcp__sprout_social__sprout_inbox_messages")).toBe("Sprout Social · Inbox messages");
  });
});

describe("Composio (the customer's own account)", () => {
  it("shows its meta-tools as Composio actions", () => {
    expect(toolIcon("mcp__composio_connect__COMPOSIO_MULTI_EXECUTE_TOOL")).toEqual({ kind: "provider", src: "/providers/composio_connect.svg", label: "Composio" });
    expect(toolDisplayName("mcp__composio_connect__COMPOSIO_SEARCH_TOOLS")).toBe("Composio · Search tools");
  });
});

describe("Zapier", () => {
  it("shows its meta-tools, and managed mode's per-action tools, as Zapier actions", () => {
    expect(toolIcon("mcp__zapier__execute_zapier_write_action")).toEqual({ kind: "provider", src: "/providers/zapier.svg", label: "Zapier" });
    expect(toolIcon("mcp__zapier__gmail_send_email")).toEqual({ kind: "provider", src: "/providers/zapier.svg", label: "Zapier" });
    expect(toolDisplayName("mcp__zapier__list_zapier_connections")).toBe("Zapier · List zapier connections");
  });
});

describe("Buffer", () => {
  it("shows its server's unprefixed tools as Buffer actions", () => {
    expect(toolIcon("mcp__buffer__create_post")).toEqual({ kind: "provider", src: "/providers/buffer.svg", label: "Buffer" });
    expect(toolDisplayName("mcp__buffer__get_aggregated_post_metrics")).toBe("Buffer · Get aggregated post metrics");
  });
});

describe("Blotato", () => {
  it("shows its tools as Blotato actions", () => {
    expect(toolIcon("mcp__blotato__blotato_create_post")).toEqual({ kind: "provider", src: "/providers/blotato.svg", label: "Blotato" });
    expect(toolDisplayName("mcp__blotato__blotato_list_top_posts")).toBe("Blotato · List top posts");
  });
});

describe("OpusClip", () => {
  it("shows its tools as OpusClip actions", () => {
    expect(toolIcon("mcp__opusclip__opusclip_submit_project")).toEqual({ kind: "provider", src: "/providers/opusclip.svg", label: "OpusClip" });
    expect(toolDisplayName("mcp__opusclip__opusclip_create_post_task")).toBe("OpusClip · Create post task");
  });
});

describe("Netlify", () => {
  it("shows its tools as Netlify actions", () => {
    expect(toolIcon("mcp__netlify__netlify_deploy_deploy_site")).toEqual({ kind: "provider", src: "/providers/netlify.svg", label: "Netlify" });
    expect(toolIcon("mcp__netlify__netlify_coding_rules")).toEqual({ kind: "provider", src: "/providers/netlify.svg", label: "Netlify" });
    expect(toolDisplayName("mcp__netlify__netlify_project_get_projects")).toBe("Netlify · Project get projects");
  });
});

describe("ThriveCart", () => {
  it("shows its tools as ThriveCart actions", () => {
    expect(toolIcon("mcp__thrivecart__thrivecart_recent_sales")).toEqual({ kind: "provider", src: "/providers/thrivecart.svg", label: "ThriveCart" });
    expect(toolDisplayName("mcp__thrivecart__thrivecart_get_customer")).toBe("ThriveCart · Get customer");
  });
});

describe("Kartra", () => {
  it("shows its tools as Kartra actions", () => {
    expect(toolIcon("mcp__kartra__kartra_get_lead")).toEqual({ kind: "provider", src: "/providers/kartra.svg", label: "Kartra" });
    expect(toolDisplayName("mcp__kartra__kartra_assign_tag")).toBe("Kartra · Assign tag");
  });
});

describe("Pikzels", () => {
  it("shows its tools as Pikzels actions", () => {
    expect(toolIcon("mcp__pikzels__pikzels_generate_thumbnail")).toEqual({ kind: "provider", src: "/providers/pikzels.svg", label: "Pikzels" });
    expect(toolDisplayName("mcp__pikzels__pikzels_score_thumbnail")).toBe("Pikzels · Score thumbnail");
  });
});

describe("Crayo", () => {
  it("shows its tools as Crayo actions", () => {
    expect(toolIcon("mcp__crayo__crayo_autoclip")).toEqual({ kind: "provider", src: "/providers/crayo.svg", label: "Crayo" });
    expect(toolIcon("mcp__crayo__crayo_image")).toEqual({ kind: "provider", src: "/providers/crayo.svg", label: "Crayo" });
    expect(toolDisplayName("mcp__crayo__crayo_export_project")).toBe("Crayo · Export project");
  });
});

describe("Toast", () => {
  it("shows its tools as Toast actions", () => {
    expect(toolIcon("mcp__toast__toast_sales_summary")).toEqual({ kind: "provider", src: "/providers/toast.svg", label: "Toast" });
    expect(toolDisplayName("mcp__toast__toast_out_of_stock")).toBe("Toast · Out of stock");
  });
});

describe("WooCommerce", () => {
  it("shows its tools as WooCommerce actions", () => {
    expect(toolIcon("mcp__woocommerce__woocommerce_list_orders")).toEqual({ kind: "provider", src: "/providers/woocommerce.svg", label: "WooCommerce" });
    expect(toolDisplayName("mcp__woocommerce__woocommerce_sales_summary")).toBe("WooCommerce · Sales summary");
  });
});

describe("Veloce", () => {
  it("shows its tools as Veloce actions", () => {
    expect(toolIcon("mcp__veloce__veloce_sales_summary")).toEqual({ kind: "provider", src: "/providers/veloce.svg", label: "Veloce" });
    expect(toolDisplayName("mcp__veloce__veloce_sales_breakdown")).toBe("Veloce · Sales breakdown");
  });
});

describe("Deputy", () => {
  it("shows its tools as Deputy actions", () => {
    expect(toolIcon("mcp__deputy__deputy_shifts")).toEqual({ kind: "provider", src: "/providers/deputy.svg", label: "Deputy" });
    expect(toolDisplayName("mcp__deputy__deputy_on_shift_now")).toBe("Deputy · On shift now");
  });
});

describe("memory tools", () => {
  it("read as Memory, never as Honcho", () => {
    expect(toolDisplayName("honcho_search")).toBe("Memory · Search");
    expect(toolDisplayName("honcho_reasoning")).toBe("Memory · Recall");
    expect(toolDisplayName("honcho_profile")).toBe("Memory · Profile");
    expect(toolDisplayName("honcho_context")).toBe("Memory · Context");
    expect(toolDisplayName("honcho_conclude")).toBe("Memory · Save");
    expect(toolDisplayName("memory")).toBe("Memory · Update");
    expect(toolDisplayName("honcho_something_new")).toBe("Memory");
    expect(toolIcon("honcho_search")).toEqual({ kind: "lucide", name: "brain", label: "Memory" });
  });
});

describe("Apple Calendar", () => {
  it("shows its tools as Apple Calendar actions", () => {
    expect(toolIcon("mcp__apple_calendar__apple_calendar_list_events")).toEqual({ kind: "provider", src: "/providers/apple_calendar.svg", label: "Apple Calendar" });
    expect(toolDisplayName("mcp__apple_calendar__apple_calendar_free_busy")).toBe("Apple Calendar · Free busy");
  });
});

describe("Let's Book", () => {
  it("shows its tools as Let's Book actions", () => {
    expect(toolIcon("mcp__letsbook__letsbook_list_bookings")).toEqual({ kind: "provider", src: "/providers/letsbook.svg", label: "Let's Book" });
    expect(toolDisplayName("mcp__letsbook__letsbook_availability")).toBe("Let's Book · Availability");
  });
});

describe("TidyCal", () => {
  it("shows its tools as TidyCal actions", () => {
    expect(toolIcon("mcp__tidycal__tidycal_list_bookings")).toEqual({ kind: "provider", src: "/providers/tidycal.svg", label: "TidyCal" });
    expect(toolDisplayName("mcp__tidycal__tidycal_available_times")).toBe("TidyCal · Available times");
  });
});

describe("Kalshi", () => {
  it("shows its tools as Kalshi actions", () => {
    expect(toolIcon("mcp__kalshi__kalshi_search_markets")).toEqual({ kind: "provider", src: "/providers/kalshi.svg", label: "Kalshi" });
    expect(toolDisplayName("mcp__kalshi__kalshi_place_order")).toBe("Kalshi · Place order");
  });
});

describe("Samsara", () => {
  it("shows its tools as Samsara actions", () => {
    expect(toolIcon("mcp__samsara__samsara_vehicle_locations")).toEqual({ kind: "provider", src: "/providers/samsara.svg", label: "Samsara" });
    expect(toolDisplayName("mcp__samsara__samsara_hos_clocks")).toBe("Samsara · Hos clocks");
  });
});

describe("Fullbay", () => {
  it("shows its tools as Fullbay actions", () => {
    expect(toolIcon("mcp__fullbay__fullbay_invoices")).toEqual({ kind: "provider", src: "/providers/fullbay.svg", label: "Fullbay" });
    expect(toolDisplayName("mcp__fullbay__fullbay_vendor_bills")).toBe("Fullbay · Vendor bills");
  });
});

describe("Motive", () => {
  it("shows its tools as Motive actions", () => {
    expect(toolIcon("mcp__motive__motive_vehicle_locations")).toEqual({ kind: "provider", src: "/providers/motive.svg", label: "Motive" });
    expect(toolDisplayName("mcp__motive__motive_hos_available_time")).toBe("Motive · Hos available time");
  });
});

describe("RFMS", () => {
  it("shows its tools as RFMS actions", () => {
    expect(toolIcon("mcp__rfms__rfms_find_orders")).toEqual({ kind: "provider", src: "/providers/rfms.svg", label: "RFMS" });
    expect(toolDisplayName("mcp__rfms__rfms_purchase_orders")).toBe("RFMS · Purchase orders");
  });
});

describe("Walmart", () => {
  it("shows its tools as Walmart actions", () => {
    expect(toolIcon("mcp__walmart__walmart_list_orders")).toEqual({ kind: "provider", src: "/providers/walmart.svg", label: "Walmart" });
    expect(toolDisplayName("mcp__walmart__walmart_recon_report")).toBe("Walmart · Recon report");
  });
});
