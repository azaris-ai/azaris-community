import { describe, expect, it } from "vitest";

import { runningPhrase, toolStatusPhrase, donePhrase, isPlumbingTool, shownLabel } from "./tool-narration";

describe("toolStatusPhrase", () => {
  it("speaks in the customer's terms", () => {
    expect(toolStatusPhrase("mcp__google_workspace__GOOGLECALENDAR_FIND_EVENT")).toBe("Checking your calendar");
    expect(toolStatusPhrase("GOOGLESUPER_FETCH_EMAILS")).toBe("Checking your email");
    expect(toolStatusPhrase("GOOGLESUPER_SOMETHING_ELSE")).toBe("Working in Google Workspace");
    expect(toolStatusPhrase("web_search")).toBe("Searching the web");
    expect(toolStatusPhrase("terminal")).toBe("Running a command");
    expect(toolStatusPhrase("read_file")).toBe("Reading files");
    expect(toolStatusPhrase("honcho_recall")).toBe("Going through memory");
    expect(toolStatusPhrase("mcp__azaris_phone__call_owner")).toBe("Placing a call");
  });
  it("knows remote MCP servers by their server, not their tool names", () => {
    expect(toolStatusPhrase("mcp__metricool__schedule_post")).toBe("Working in Metricool");
    expect(toolStatusPhrase("mcp__sandcastles__videos-watchlist")).toBe("Working in Sandcastles");
    expect(donePhrase([{ id: "1", tool: "mcp__metricool__get_brands", status: "completed" }])).toBe("Worked in Metricool");
    // A market calendar isn't the owner's: alone it would read "Checking your calendar".
    expect(toolStatusPhrase("get_earnings_calendar")).toBe("Checking your calendar");
    expect(toolStatusPhrase("mcp__tradingview__get_earnings_calendar")).toBe("Working in TradingView");
    expect(donePhrase([{ id: "1", tool: "mcp__tradingview__get_watchlists", status: "completed" }])).toBe("Worked in TradingView");
    // Flodesk's email tools are the owner's newsletter, not their inbox.
    expect(toolStatusPhrase("mcp__flodesk__get_email_stats")).toBe("Working in Flodesk");
    expect(donePhrase([{ id: "1", tool: "mcp__flodesk__list_subscribers", status: "completed" }])).toBe("Worked in Flodesk");
    // Lovable's send_message is its builder, not the owner's messages.
    expect(toolStatusPhrase("mcp__lovable__send_message")).toBe("Working in Lovable");
    expect(toolStatusPhrase("mcp__whop_mcp__payments_refund")).toBe("Working in Whop");
    expect(toolStatusPhrase("mcp__replit__create_app_from_prompt")).toBe("Working in Replit");
    expect(donePhrase([{ id: "1", tool: "mcp__replit__publish_app", status: "completed" }])).toBe("Worked in Replit");
    expect(toolStatusPhrase("mcp__structured__delete_task")).toBe("Working in Structured");
    // Ubersuggest's keyword_lists are SEO keyword lists, not the owner's lists.
    expect(toolStatusPhrase("mcp__ubersuggest__keyword_lists")).toBe("Working in Ubersuggest");
    expect(toolStatusPhrase("mcp__outscraper__google_maps_search")).toBe("Working in Outscraper");
    // Commas' list_* tools are its products and payments, not the owner's lists.
    expect(toolStatusPhrase("mcp__commas__list_discount_codes")).toBe("Working in Commas");
    expect(donePhrase([{ id: "1", tool: "mcp__ubersuggest__site_audit", status: "completed" }])).toBe("Worked in Ubersuggest");
    expect(toolStatusPhrase("mcp__twenty_mcp__execute_tool")).toBe("Working in Twenty");
    expect(donePhrase([{ id: "1", tool: "mcp__twenty_mcp__get_tool_catalog", status: "completed" }])).toBe("Worked in Twenty");
    // Insightly's search and tasks are its CRM, not a web lookup.
    expect(toolStatusPhrase("mcp__insightly__search_contacts")).toBe("Working in Insightly");
    expect(toolStatusPhrase("mcp__insightly__create_task")).toBe("Working in Insightly");
    expect(donePhrase([{ id: "1", tool: "mcp__insightly__get_opportunity", status: "completed" }])).toBe("Worked in Insightly");
    // RingCentral's contact search and texts are its phone system.
    expect(toolStatusPhrase("mcp__ringcentral__search_my_contacts")).toBe("Working in RingCentral");
    expect(toolStatusPhrase("mcp__ringcentral__send_sms")).toBe("Working in RingCentral");
    expect(donePhrase([{ id: "1", tool: "mcp__ringcentral__get_my_call_insight", status: "completed" }])).toBe("Worked in RingCentral");
    // Songstats' playlist and chart tools are music analytics, not the owner's lists.
    expect(toolStatusPhrase("mcp__songstats__get_track_playlists")).toBe("Working in Songstats");
    expect(donePhrase([{ id: "1", tool: "mcp__songstats__get_artist_stats", status: "completed" }])).toBe("Worked in Songstats");
    // Plaud's list_files and get_file are its recordings, not files on the machine.
    expect(toolStatusPhrase("mcp__plaud__list_files")).toBe("Checking your Plaud recordings");
    expect(toolStatusPhrase("mcp__plaud__get_transcript")).toBe("Checking your Plaud recordings");
    expect(donePhrase([{ id: "1", tool: "mcp__plaud__get_file", status: "completed" }])).toBe("Checked your Plaud recordings");
    expect(toolStatusPhrase("mcp__fieldy__search_conversations")).toBe("Checking your Fieldy conversations");
    expect(donePhrase([{ id: "1", tool: "mcp__fieldy__get_transcript", status: "completed" }])).toBe("Checked your Fieldy conversations");
    expect(toolStatusPhrase("mcp__eztexting__message_schedule_update")).toBe("Working in EZ Texting");
    expect(donePhrase([{ id: "1", tool: "mcp__eztexting__contact_list", status: "completed" }])).toBe("Worked in EZ Texting");
    expect(toolStatusPhrase("mcp__jotform_form_backend__configure_response_emails")).toBe("Working in Jotform");
    expect(donePhrase([{ id: "1", tool: "mcp__jotform_form_backend__list_form_responses", status: "completed" }])).toBe("Worked in Jotform");
    // Shade's browse and manage_files are its media drives, not the browser or files on the machine.
    expect(toolStatusPhrase("mcp__shade__browse")).toBe("Working in Shade");
    expect(toolStatusPhrase("mcp__shade__manage_files")).toBe("Working in Shade");
    expect(donePhrase([{ id: "1", tool: "mcp__shade__search", status: "completed" }])).toBe("Worked in Shade");
    // WeWeb's pages, elements and tables are its app builder, not a web page or a file.
    expect(toolStatusPhrase("mcp__weweb__getPageSemantic")).toBe("Working in WeWeb");
    expect(toolStatusPhrase("mcp__weweb__getRowsFromWeWebTable")).toBe("Working in WeWeb");
    expect(donePhrase([{ id: "1", tool: "mcp__weweb__createPage", status: "completed" }])).toBe("Worked in WeWeb");
    // Cognito's get_file and get_document are form uploads, not a file on the machine.
    expect(toolStatusPhrase("mcp__cognitoforms__get_file")).toBe("Working in Cognito Forms");
    expect(toolStatusPhrase("mcp__cognitoforms__create_entry")).toBe("Working in Cognito Forms");
    expect(donePhrase([{ id: "1", tool: "mcp__cognitoforms__get_entries_in_view", status: "completed" }])).toBe("Worked in Cognito Forms");
    expect(toolStatusPhrase("mcp__creativeos__generate_ad")).toBe("Working in CreativeOS");
    // OpusClip's edit_clip and schedule_publish are its clips and posts, not a file or a routine.
    expect(toolStatusPhrase("mcp__opusclip__opusclip_edit_clip")).toBe("Working in OpusClip");
    expect(toolStatusPhrase("mcp__opusclip__opusclip_schedule_publish")).toBe("Working in OpusClip");
    expect(donePhrase([{ id: "1", tool: "mcp__opusclip__opusclip_submit_project", status: "completed" }])).toBe("Worked in OpusClip");
    // Monarch's transaction edits and rules are its finances, not a file or a routine.
    expect(toolStatusPhrase("mcp__monarch__update_transaction")).toBe("Working in Monarch");
    expect(toolStatusPhrase("mcp__monarch__create_transaction_rule")).toBe("Working in Monarch");
    expect(donePhrase([{ id: "1", tool: "mcp__monarch__get_transactions", status: "completed" }])).toBe("Worked in Monarch");
    // Assembly's files and search are its client portal, not files on the machine or a web lookup.
    expect(toolStatusPhrase("mcp__assembly__files")).toBe("Working in Assembly");
    expect(toolStatusPhrase("mcp__assembly__search")).toBe("Working in Assembly");
    expect(donePhrase([{ id: "1", tool: "mcp__assembly__messages", status: "completed" }])).toBe("Worked in Assembly");
    // Riverside's edits, searches and posts are its studio, not files on the machine or a web lookup.
    expect(toolStatusPhrase("mcp__riverside__editing_batch")).toBe("Working in Riverside");
    expect(toolStatusPhrase("mcp__riverside__search_riverside")).toBe("Working in Riverside");
    expect(donePhrase([{ id: "1", tool: "mcp__riverside__social_upload_create", status: "completed" }])).toBe("Worked in Riverside");
    // Reading JustCall's call log isn't placing a call.
    expect(toolStatusPhrase("mcp__justcall__list_calls")).toBe("Working in JustCall");
    expect(toolStatusPhrase("mcp__justcall__get_call_ai_analysis")).toBe("Working in JustCall");
    expect(donePhrase([{ id: "1", tool: "mcp__justcall__send_sms_mms", status: "completed" }])).toBe("Worked in JustCall");
    // PayPal's invoices and transactions are its account, not an email or a file.
    expect(toolStatusPhrase("mcp__paypal__send_invoice")).toBe("Working in PayPal");
    expect(toolStatusPhrase("mcp__paypal__list_transactions")).toBe("Working in PayPal");
    expect(donePhrase([{ id: "1", tool: "mcp__paypal__create_refund", status: "completed" }])).toBe("Worked in PayPal");
    // Kajabi's DMs and community posts are its community, not a text or a social post.
    expect(toolStatusPhrase("mcp__kajabi__send_dm")).toBe("Working in Kajabi");
    expect(toolStatusPhrase("mcp__kajabi__create_broadcast")).toBe("Working in Kajabi");
    expect(donePhrase([{ id: "1", tool: "mcp__kajabi__create_post", status: "completed" }])).toBe("Worked in Kajabi");
    // Superwall's tools are its CLI's commands: campaigns_create is a paywall campaign, query is SQL.
    expect(toolStatusPhrase("mcp__superwall__campaigns_create")).toBe("Working in Superwall");
    expect(toolStatusPhrase("mcp__superwall__query")).toBe("Working in Superwall");
    expect(donePhrase([{ id: "1", tool: "mcp__superwall__paywalls_publish", status: "completed" }])).toBe("Worked in Superwall");
    // RevenueCat's paywall screenshots and customer events aren't the browser or a calendar.
    expect(toolStatusPhrase("mcp__revenuecat__render-paywall-screenshot")).toBe("Working in RevenueCat");
    expect(toolStatusPhrase("mcp__revenuecat__list_customer_events")).toBe("Working in RevenueCat");
    expect(donePhrase([{ id: "1", tool: "mcp__revenuecat__publish-paywall", status: "completed" }])).toBe("Worked in RevenueCat");
    // eToro's trades and generic writes aren't a file written.
    expect(toolStatusPhrase("mcp__etoro__execute-write")).toBe("Working in eToro");
    expect(donePhrase([{ id: "1", tool: "mcp__etoro__place-trade", status: "completed" }])).toBe("Worked in eToro");
    expect(toolStatusPhrase("mcp__cloudways__execute_tool")).toBe("Working in Cloudways");
    // createEnvelope and sendReminder are DocuSign's envelopes, not a file or a text.
    expect(toolStatusPhrase("mcp__docusign__createEnvelope")).toBe("Working in DocuSign");
    expect(toolStatusPhrase("mcp__docusign__sendReminder")).toBe("Working in DocuSign");
    expect(donePhrase([{ id: "1", tool: "mcp__docusign__getEnvelopes", status: "completed" }])).toBe("Worked in DocuSign");
  });
  it("says what Azaris's own tools and Hermes's helpers do", () => {
    expect(toolStatusPhrase("mcp__azaris_integrations__CHECK_INTEGRATION")).toBe("Checking your connected apps");
    expect(toolStatusPhrase("mcp__azaris_agents__LIST_AGENTS")).toBe("Checking your team");
    expect(toolStatusPhrase("mcp__azaris_agents__CREATE_AGENT")).toBe("Setting up a new agent");
    expect(toolStatusPhrase("mcp__azaris_usage__GET_ROUTINE_USAGE")).toBe("Checking your usage");
    expect(toolStatusPhrase("session_search")).toBe("Looking through past conversations");
    expect(toolStatusPhrase("todo")).toBe("Planning the steps");
    expect(toolStatusPhrase("todo_list")).toBe("Planning the steps");
  });
  it("never reads a deferred tool call as a phone call", () => {
    expect(toolStatusPhrase("tool_call")).toBe("Working on it");
    expect(donePhrase([{ id: "1", tool: "tool_call", status: "completed" }])).toBe("Used a tool");
  });
  it("gives the new phrases a past tense", () => {
    const call = (tool: string) => ({ id: tool, tool, status: "completed" as const });
    expect(donePhrase([call("mcp__azaris_agents__SET_MY_DESCRIPTION")])).toBe("Saved what I do for you");
    expect(donePhrase([call("delegate_task")])).toBe("Handed part of this to a helper");
    expect(donePhrase([call("mcp__azaris_integrations__CHECK_INTEGRATION")])).toBe("Checked your connected apps");
  });
  it("falls back to the label, then to something honest", () => {
    expect(toolStatusPhrase("zzz_unknown", "fetching the thing")).toBe("Fetching the thing");
    expect(toolStatusPhrase("zzz_unknown")).toBe("Working on it");
  });
});

describe("runningPhrase", () => {
  it("names the latest running call, or nothing", () => {
    expect(runningPhrase(undefined)).toBeNull();
    expect(
      runningPhrase([
        { id: "1", tool: "web_search", status: "completed" },
        { id: "2", tool: "GMAIL_LIST", status: "running" },
      ]),
    ).toBe("Checking your email");
    expect(runningPhrase([{ id: "1", tool: "web_search", status: "completed" }])).toBeNull();
  });
});

describe("donePhrase", () => {
  it("turns the running line into a receipt", () => {
    const call = (tool: string) => ({ id: tool, tool, status: "completed" as const });
    expect(donePhrase([call("terminal"), call("browser_navigate")])).toBe("Used the browser");
    expect(donePhrase([call("GOOGLESUPER_FETCH_EMAILS")])).toBe("Checked your email");
    expect(donePhrase([call("terminal")])).toBe("Ran a command");
    expect(donePhrase([call("clarify")])).toBe("Asked you a question");
    expect(donePhrase([call("some_unknown_tool")])).toBe("Used a tool");
    expect(donePhrase([])).toBe("Used tools");
  });
});

describe("isPlumbingTool", () => {
  it("names the agent's own lookups and nothing else", () => {
    for (const t of ["tool_search", "tool_describe", "skill_view"]) expect(isPlumbingTool(t)).toBe(true);
    for (const t of ["terminal", "GOOGLESUPER_FETCH_EMAILS", "clarify", "browser_navigate", "memory_search"]) {
      expect(isPlumbingTool(t)).toBe(false);
    }
  });
});

describe("shownLabel", () => {
  it("hides the code a command ran, and keeps a label that means something", () => {
    expect(shownLabel("terminal", "python3 - <<'EOF' import json")).toBeUndefined();
    expect(shownLabel("execute_code", "import json, datetime")).toBeUndefined();
    expect(shownLabel("web_search", "flights to Denver")).toBe("flights to Denver");
    expect(shownLabel("web_search", "  ")).toBeUndefined();
  });
  it("hides Hermes's fallback label, the bare tool name", () => {
    expect(shownLabel("honcho_profile", "honcho_profile")).toBeUndefined();
    expect(shownLabel("mcp__kitchen__kitchen_recent_activity", "kitchen_recent_activity")).toBeUndefined();
    expect(shownLabel("honcho_search", "what does Sam prefer")).toBe("what does Sam prefer");
  });
});

describe("Kitchen", () => {
  it("narrates every Kitchen tool as the client portal", () => {
    for (const name of ["kitchen_recent_activity", "kitchen_list_messages", "kitchen_create_note", "kitchen_list_folder_items", "kitchen_list_tasks", "kitchen_api_request"]) {
      expect(toolStatusPhrase(`mcp__kitchen__${name}`)).toBe("Checking your client portal");
    }
  });
});

describe("Pikzels", () => {
  it("narrates thumbnails, scores and titles as the owner's, with a receipt for each", () => {
    for (const name of ["pikzels_generate_thumbnail", "pikzels_recreate_thumbnail", "pikzels_edit_thumbnail"]) {
      expect(toolStatusPhrase(`mcp__pikzels__${name}`)).toBe("Working on your thumbnail");
    }
    expect(donePhrase([{ id: "1", tool: "mcp__pikzels__pikzels_generate_thumbnail", status: "completed" }])).toBe("Worked on your thumbnail");
    expect(toolStatusPhrase("mcp__pikzels__pikzels_score_thumbnail")).toBe("Checking your thumbnail's score");
    expect(donePhrase([{ id: "1", tool: "mcp__pikzels__pikzels_score_thumbnail", status: "completed" }])).toBe("Checked your thumbnail's score");
    expect(toolStatusPhrase("mcp__pikzels__pikzels_generate_titles")).toBe("Writing title ideas");
    expect(donePhrase([{ id: "1", tool: "mcp__pikzels__pikzels_generate_titles", status: "completed" }])).toBe("Wrote title ideas");
    for (const name of ["pikzels_create_pikzonality", "pikzels_get_pikzonality", "pikzels_update_pikzonality", "pikzels_delete_pikzonality", "pikzels_list_pikzonalities"]) {
      expect(toolStatusPhrase(`mcp__pikzels__${name}`)).toBe("Working in Pikzels");
    }
  });
});

describe("Crayo", () => {
  it("narrates clips, renders, transfers and makes as the owner's, with a receipt for each", () => {
    for (const [name, running, done] of [
      ["crayo_autoclip", "Working on your clips", "Worked on your clips"],
      ["crayo_get_autoclip", "Checking your clips", "Checked your clips"],
      ["crayo_list_autoclips", "Checking your clips", "Checked your clips"],
      ["crayo_export_project", "Working on your video", "Worked on your video"],
      ["crayo_get_export", "Checking your video", "Checked your video"],
      ["crayo_list_exports", "Checking your video", "Checked your video"],
      ["crayo_upload_file", "Sending your file to Crayo", "Sent your file to Crayo"],
      ["crayo_import_asset", "Sending your file to Crayo", "Sent your file to Crayo"],
      ["crayo_download", "Saving your file from Crayo", "Saved your file from Crayo"],
      ["crayo_voiceover", "Recording a voiceover", "Recorded a voiceover"],
      ["crayo_image", "Working on an image", "Worked on an image"],
    ] as const) {
      expect(toolStatusPhrase(`mcp__crayo__${name}`)).toBe(running);
      expect(donePhrase([{ id: "1", tool: `mcp__crayo__${name}`, status: "completed" }])).toBe(done);
    }
    for (const name of ["crayo_account", "crayo_voices", "crayo_music", "crayo_subtitle_styles", "crayo_list_assets", "crayo_get_asset", "crayo_api_request"]) {
      expect(toolStatusPhrase(`mcp__crayo__${name}`)).toBe("Working in Crayo");
    }
  });
});

describe("Toast", () => {
  it("narrates every Toast tool as the restaurant's sales, not email or calendar", () => {
    for (const name of ["toast_sales_summary", "toast_list_orders", "toast_get_order", "toast_item_sales", "toast_labor_summary", "toast_employees", "toast_menu", "toast_out_of_stock", "toast_cash", "toast_locations", "toast_api_request"]) {
      expect(toolStatusPhrase(`mcp__toast__${name}`)).toBe("Checking your Toast sales");
    }
    expect(toolStatusPhrase("mcp__toast__toast_scheduled_shifts")).toBe("Checking your Toast schedule");
  });
});

describe("WooCommerce", () => {
  it("narrates every WooCommerce tool as the store", () => {
    for (const name of ["woocommerce_store", "woocommerce_list_orders", "woocommerce_get_order", "woocommerce_sales_summary", "woocommerce_top_sellers", "woocommerce_list_products", "woocommerce_api_request"]) {
      expect(toolStatusPhrase(`mcp__woocommerce__${name}`)).toBe("Checking your WooCommerce store");
    }
  });
});

describe("Veloce", () => {
  it("narrates every Veloce tool as the restaurant's sales, not email or calendar", () => {
    for (const name of ["veloce_locations", "veloce_sales_summary", "veloce_sales_breakdown", "veloce_invoices", "veloce_invoice", "veloce_transactions", "veloce_api_request"]) {
      expect(toolStatusPhrase(`mcp__veloce__${name}`)).toBe("Checking your Veloce sales");
    }
  });
});

describe("Deputy", () => {
  it("narrates every Deputy tool as the roster", () => {
    for (const name of ["deputy_locations", "deputy_employees", "deputy_shifts", "deputy_on_shift_now", "deputy_timesheets", "deputy_labour_summary", "deputy_leave", "deputy_api_request"]) {
      expect(toolStatusPhrase(`mcp__deputy__${name}`)).toBe("Checking your Deputy roster");
    }
    for (const name of ["deputy_create_shift", "deputy_approve_timesheets"]) {
      expect(toolStatusPhrase(`mcp__deputy__${name}`)).toBe("Updating your Deputy roster");
    }
  });
});

describe("Apple Calendar", () => {
  it("narrates reads as checking the calendar and each write as what it does", () => {
    for (const name of ["apple_calendar_list_calendars", "apple_calendar_list_events", "apple_calendar_get_event"]) {
      expect(toolStatusPhrase(`mcp__apple_calendar__${name}`)).toBe("Checking your calendar");
    }
    expect(toolStatusPhrase("mcp__apple_calendar__apple_calendar_free_busy")).toBe("Finding free time");
    expect(toolStatusPhrase("mcp__apple_calendar__apple_calendar_create_event")).toBe("Adding it to your calendar");
    expect(toolStatusPhrase("mcp__apple_calendar__apple_calendar_update_event")).toBe("Updating your calendar");
    expect(toolStatusPhrase("mcp__apple_calendar__apple_calendar_delete_event")).toBe("Removing it from your calendar");
  });
});

describe("Let's Book", () => {
  it("narrates reads as checking and each booking write as what it does", () => {
    for (const name of ["letsbook_account", "letsbook_list_bookings", "letsbook_get_booking", "letsbook_availability", "letsbook_find_customers", "letsbook_list_blockouts", "letsbook_api_request"]) {
      expect(toolStatusPhrase(`mcp__letsbook__${name}`)).toBe("Checking Let's Book");
    }
    expect(toolStatusPhrase("mcp__letsbook__letsbook_create_booking")).toBe("Booking it in Let's Book");
    expect(toolStatusPhrase("mcp__letsbook__letsbook_cancel_booking")).toBe("Cancelling the booking");
    expect(toolStatusPhrase("mcp__letsbook__letsbook_confirm_booking")).toBe("Confirming the booking");
    expect(toolStatusPhrase("mcp__letsbook__letsbook_update_booking")).toBe("Changing the booking");
    for (const name of ["letsbook_add_booking_note", "letsbook_set_booking_labels", "letsbook_create_customer"]) {
      expect(toolStatusPhrase(`mcp__letsbook__${name}`)).toBe("Updating Let's Book");
    }
  });
});

describe("TidyCal", () => {
  it("narrates reads as checking and each booking write as what it does", () => {
    for (const name of ["tidycal_account", "tidycal_list_bookings", "tidycal_get_booking", "tidycal_available_times", "tidycal_api_request"]) {
      expect(toolStatusPhrase(`mcp__tidycal__${name}`)).toBe("Checking your TidyCal");
    }
    expect(toolStatusPhrase("mcp__tidycal__tidycal_create_booking")).toBe("Booking it in TidyCal");
    expect(toolStatusPhrase("mcp__tidycal__tidycal_cancel_booking")).toBe("Cancelling the booking");
    expect(toolStatusPhrase("mcp__tidycal__tidycal_reschedule_booking")).toBe("Moving the booking");
    expect(toolStatusPhrase("mcp__tidycal__tidycal_add_booking_guest")).toBe("Inviting the guest");
    for (const name of ["tidycal_block_time", "tidycal_update_booking_type", "tidycal_create_contact"]) {
      expect(toolStatusPhrase(`mcp__tidycal__${name}`)).toBe("Updating TidyCal");
    }
  });
});

describe("Kalshi", () => {
  it("narrates market reads, account reads and orders apart", () => {
    for (const name of ["kalshi_search_markets", "kalshi_get_market", "kalshi_orderbook", "kalshi_price_history", "kalshi_api_request"]) {
      expect(toolStatusPhrase(`mcp__kalshi__${name}`)).toBe("Checking the markets on Kalshi");
    }
    for (const name of ["kalshi_balance", "kalshi_positions", "kalshi_orders", "kalshi_fills", "kalshi_settlements"]) {
      expect(toolStatusPhrase(`mcp__kalshi__${name}`)).toBe("Checking your Kalshi account");
    }
    expect(toolStatusPhrase("mcp__kalshi__kalshi_place_order")).toBe("Placing your Kalshi order");
    expect(toolStatusPhrase("mcp__kalshi__kalshi_cancel_order")).toBe("Cancelling your Kalshi order");
  });
});

describe("Samsara", () => {
  it("narrates every read as the fleet, never as email or messaging", () => {
    for (const name of ["samsara_vehicle_locations", "samsara_hos_clocks", "samsara_dvirs", "samsara_safety_events", "samsara_idling", "samsara_api_request"]) {
      expect(toolStatusPhrase(`mcp__samsara__${name}`)).toBe("Checking your fleet in Samsara");
    }
  });
});

describe("Fullbay", () => {
  it("narrates every read as the shop, never as email, payments or calendar", () => {
    for (const name of ["fullbay_invoices", "fullbay_payments", "fullbay_sales_summary", "fullbay_vendor_bills", "fullbay_unit", "fullbay_api_request"]) {
      expect(toolStatusPhrase(`mcp__fullbay__${name}`)).toBe("Checking your shop in Fullbay");
    }
  });
});

describe("Motive", () => {
  it("narrates reads as the fleet and a send as messaging drivers, never as email", () => {
    for (const name of ["motive_vehicle_locations", "motive_hos_available_time", "motive_inspections", "motive_messages", "motive_safety_events", "motive_idle_events", "motive_api_request"]) {
      expect(toolStatusPhrase(`mcp__motive__${name}`)).toBe("Checking your fleet in Motive");
    }
    expect(toolStatusPhrase("mcp__motive__motive_send_message")).toBe("Messaging your drivers");
  });
});

describe("RFMS", () => {
  it("narrates reads as checking RFMS and writes as updating it, never as email or calendar", () => {
    for (const name of ["rfms_find_orders", "rfms_get_order", "rfms_purchase_orders", "rfms_find_jobs", "rfms_opportunities", "rfms_list_attachments", "rfms_api_request"]) {
      expect(toolStatusPhrase(`mcp__rfms__${name}`)).toBe("Checking RFMS");
    }
    for (const name of ["rfms_add_notes", "rfms_set_job_status", "rfms_record_payment", "rfms_add_attachment"]) {
      expect(toolStatusPhrase(`mcp__rfms__${name}`)).toBe("Updating RFMS");
    }
  });
});

describe("Walmart", () => {
  it("narrates every Walmart tool as the seller's sales, not email or calendar", () => {
    for (const name of ["walmart_sales_summary", "walmart_list_orders", "walmart_get_order", "walmart_list_returns", "walmart_recon_dates", "walmart_recon_report", "walmart_api_request"]) {
      expect(toolStatusPhrase(`mcp__walmart__${name}`)).toBe("Checking your Walmart sales");
    }
  });
});

describe("Fiken", () => {
  it("narrates reads as the books and the writes as filing and drafting", () => {
    for (const name of ["fiken_unpaid_bills", "fiken_receivables", "fiken_bank_balances", "fiken_inbox", "fiken_get"]) {
      expect(toolStatusPhrase(`mcp__fiken__${name}`)).toBe("Checking your Fiken books");
    }
    expect(toolStatusPhrase("mcp__fiken__fiken_upload_to_inbox")).toBe("Filing a document in Fiken");
    expect(toolStatusPhrase("mcp__fiken__fiken_create_purchase_draft")).toBe("Preparing a draft in Fiken");
    expect(toolStatusPhrase("mcp__fiken__fiken_attach_to_purchase_draft")).toBe("Preparing a draft in Fiken");
  });
});

describe("eBay", () => {
  it("narrates every eBay tool as the seller's sales", () => {
    for (const name of ["ebay_sales_summary", "ebay_list_orders", "ebay_finance_summary", "ebay_list_payouts", "ebay_api_request"]) {
      expect(toolStatusPhrase(`mcp__ebay__${name}`)).toBe("Checking your eBay sales");
    }
  });
});

describe("Spotify", () => {
  it("narrates playback, playlist and library changes apart from reads", () => {
    for (const name of ["spotify_play", "spotify_player_control", "spotify_add_to_queue"]) {
      expect(toolStatusPhrase(`mcp__spotify__${name}`)).toBe("Using Spotify");
    }
    for (const name of ["spotify_create_playlist", "spotify_update_playlist", "spotify_add_to_playlist", "spotify_remove_from_playlist", "spotify_reorder_playlist"]) {
      expect(toolStatusPhrase(`mcp__spotify__${name}`)).toBe("Working on your Spotify playlists");
    }
    expect(toolStatusPhrase("mcp__spotify__spotify_save_to_library")).toBe("Working on your Spotify library");
    for (const name of ["spotify_now_playing", "spotify_get_playlist", "spotify_list_playlists", "spotify_search", "spotify_top_items"]) {
      expect(toolStatusPhrase(`mcp__spotify__${name}`)).toBe("Checking Spotify");
    }
    expect(donePhrase([{ id: "1", tool: "mcp__spotify__spotify_play", status: "completed" }])).toBe("Used Spotify");
  });
});

describe("Square", () => {
  it("narrates every Square tool as the seller's sales, its customer reads included", () => {
    for (const name of ["SQUARE_LIST_PAYMENTS", "SQUARE_SEARCH_ORDERS", "SQUARE_LIST_CUSTOMERS", "SQUARE_LIST_INVOICES", "AZARIS_SQUARE_LIST_PAYOUTS"]) {
      expect(toolStatusPhrase(`mcp__square__${name}`)).toBe("Checking your Square sales");
    }
  });
});

describe("Sprout Social", () => {
  it("narrates by server, so its inbox tool never reads as checking email", () => {
    for (const name of ["sprout_inbox_messages", "sprout_post_analytics", "sprout_create_draft_post", "sprout_api_request"]) {
      expect(toolStatusPhrase(`mcp__sprout_social__${name}`)).toBe("Working in Sprout Social");
    }
  });
});

describe("Composio (the customer's own account)", () => {
  it("narrates by server, so its search and execute meta-tools never read as lookups or terminal commands", () => {
    for (const name of ["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_MULTI_EXECUTE_TOOL", "COMPOSIO_MANAGE_CONNECTIONS", "COMPOSIO_REMOTE_BASH_TOOL"]) {
      expect(toolStatusPhrase(`mcp__composio_connect__${name}`)).toBe("Working in Composio");
    }
  });
});

describe("Zapier", () => {
  it("narrates by server, so its execute and managed-mode email tools never read as terminal commands or checking email", () => {
    for (const name of ["execute_zapier_write_action", "execute_zapier_read_action", "list_zapier_connections", "manage_zapier_connections", "gmail_send_email"]) {
      expect(toolStatusPhrase(`mcp__zapier__${name}`)).toBe("Working in Zapier");
    }
  });
});

describe("Buffer", () => {
  it("narrates by server, so its post and idea tools never read as generic actions", () => {
    for (const name of ["create_post", "list_posts", "delete_post", "create_idea", "get_account"]) {
      expect(toolStatusPhrase(`mcp__buffer__${name}`)).toBe("Working in Buffer");
    }
  });
});

describe("Blotato", () => {
  it("narrates by server, so its schedule and message tools never read as reminders or texts", () => {
    for (const name of ["blotato_create_post", "blotato_list_schedules", "blotato_send_message", "blotato_create_visual", "blotato_list_top_posts"]) {
      expect(toolStatusPhrase(`mcp__blotato__${name}`)).toBe("Working in Blotato");
    }
  });
});

describe("Netlify", () => {
  it("narrates by server, so its deploy, env-var and form tools never read as something else", () => {
    for (const name of ["netlify_deploy_deploy_site", "netlify_project_manage_env_vars", "netlify_project_get_forms_for_project", "netlify_coding_rules", "netlify_user_get_user"]) {
      expect(toolStatusPhrase(`mcp__netlify__${name}`)).toBe("Working in Netlify");
    }
  });
});

describe("ThriveCart", () => {
  it("narrates every ThriveCart tool as checking sales", () => {
    for (const name of ["thrivecart_recent_sales", "thrivecart_search_transactions", "thrivecart_get_customer", "thrivecart_list_products", "thrivecart_api_request"]) {
      expect(toolStatusPhrase(`mcp__thrivecart__${name}`)).toBe("Checking your ThriveCart sales");
    }
  });
});

describe("Kartra", () => {
  it("narrates every Kartra tool as working in Kartra", () => {
    for (const name of ["kartra_get_lead", "kartra_account_lists", "kartra_assign_tag", "kartra_refund_transaction"]) {
      expect(toolStatusPhrase(`mcp__kartra__${name}`)).toBe("Working in Kartra");
    }
  });
});
