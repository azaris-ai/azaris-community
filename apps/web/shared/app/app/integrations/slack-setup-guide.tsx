"use client";

import { useState } from "react";
import { Check, ChevronDown, Copy, ExternalLink } from "lucide-react";

import { channelWords } from "@/app/app/integrations/channel-words";
import { slackAppTokensUrl, slackCreateAppUrl, slackManifestText } from "@/lib/slack-app";

import { cardButton, Code, Fold, OutLink, Step, Steps } from "./card-parts";

// Making this agent's own Slack app and collecting its two tokens. The first
// step is a button: Slack opens with every scope, event and setting already
// filled in (lib/slack-app.ts), so a missed one can't make a bot that hears
// nothing. The manifest is still here to paste by hand. Once the bot token is
// in, the app's id is known and step 3 links straight to it.
export function SlackSetupGuide({
  agentName,
  appId,
  defaultOpen = false,
}: {
  agentName?: string;
  /** Known once the bot token has been checked: links step 3 to the app. */
  appId?: string;
  defaultOpen?: boolean;
}) {
  const [showManifest, setShowManifest] = useState(false);
  const [copied, setCopied] = useState(false);
  const manifest = slackManifestText(agentName);
  const words = channelWords.slack.guide;

  return (
    <Fold title={<>How to create the Slack app &amp; get the tokens</>} defaultOpen={defaultOpen}>
      <Steps>
        <Step n={1} title="Create the app">
          <span className="mt-1 flex flex-col items-start gap-1.5">
            <a href={slackCreateAppUrl(agentName)} target="_blank" rel="noopener noreferrer" className={cardButton.smallPrimary}>
              Create the Slack app
              <ExternalLink className="size-3" />
            </a>
            <span>
              Slack opens with the app already set up
              {agentName?.trim() ? <> for <strong>{agentName.trim().slice(0, 35)}</strong></> : null}
              : pick your workspace, click <strong>Next</strong>, then <strong>Create</strong>. Rather paste it yourself?
              Choose <strong>Create New App → From a manifest</strong> at{" "}
              <OutLink href="https://api.slack.com/apps?new_app=1">api.slack.com/apps</OutLink> and paste the manifest
              below (JSON tab).
            </span>
          </span>
        </Step>
        <Step n={2} title="Install it & copy the bot token">
          In the app&apos;s sidebar, open <strong>Install App</strong>, click <strong>Install to Workspace</strong>, then{" "}
          <strong>Allow</strong>. Copy the <strong>Bot User OAuth Token</strong> <Code>xoxb-…</Code> into{" "}
          <strong>Bot token</strong> below. Treat tokens like passwords.
        </Step>
        <Step n={3} title="Generate the app-level token">
          {appId ? (
            <OutLink href={slackAppTokensUrl(appId)}>Open App-Level Tokens</OutLink>
          ) : (
            <>
              On <strong>Basic Information</strong>
            </>
          )}
          , scroll to <strong>App-Level Tokens</strong> and click <strong>Generate Token and Scopes</strong>. Name it
          anything, add the <strong>connections:write</strong> scope, and generate. Paste the <Code>xapp-…</Code> token
          into <strong>App-level token</strong> below.
        </Step>
        <Step n={4} title={words.ownerTitle}>
          {words.owner}
        </Step>
        <Step n={5} title="Say hello">
          After connecting, find the app under <strong>Apps</strong> in Slack&apos;s sidebar and send it a DM. For
          channels, invite it with <strong>/invite @{agentName?.trim().slice(0, 35) || "YourAgent"}</strong> and
          @-mention it to get a response.
        </Step>
        <Step n={6} title="Optional: let the agent read and search as you">
          {words.reader}
        </Step>
        <Step n={7} title={words.homeTitle}>
          {words.home}
        </Step>
      </Steps>

      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <button
            type="button"
            aria-expanded={showManifest}
            onClick={() => setShowManifest((v) => !v)}
            className="inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            App manifest
            <ChevronDown className={"size-3.5 transition-transform " + (showManifest ? "rotate-180" : "")} />
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(manifest);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              } catch {
                // It can still be selected.
                setShowManifest(true);
              }
            }}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
          >
            {copied ? (
              <>
                <Check className="size-3 text-emerald-300" /> Copied
              </>
            ) : (
              <>
                <Copy className="size-3" /> Copy
              </>
            )}
          </button>
        </div>
        {showManifest && (
          <pre className="max-h-48 overflow-auto rounded-lg border border-border/60 bg-muted/20 px-3 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
            {manifest}
          </pre>
        )}
      </div>
    </Fold>
  );
}
