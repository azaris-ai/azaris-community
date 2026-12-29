"use client";

import { useState } from "react";
import { CheckCircle2, Copy } from "lucide-react";

import { Code, Fold, OutLink, Step, Steps } from "./card-parts";

// Connecting Microsoft Teams with the owner's own app. Teams sends messages to
// the address in step 3; its `k` part keeps strangers from probing it.
export function TeamsSetupGuide({ webhookUrl }: { webhookUrl?: string }) {
  const [copied, setCopied] = useState(false);

  async function copyUrl() {
    if (!webhookUrl) return;
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // The address can still be selected.
    }
  }

  return (
    <Fold title="How to connect Microsoft Teams">
      <Steps>
        <Step n={1} title="Create the bot app in your tenant">
          Install the{" "}
          <OutLink href="https://learn.microsoft.com/microsoftteams/platform/toolkit/teams-toolkit-cli">Teams CLI</OutLink>
          , sign in with <Code>teams login</Code> (a Microsoft 365 work account in your tenant), then run{" "}
          <Code>teams app create</Code>. It registers the Entra application for you — no Azure portal digging needed.
        </Step>
        <Step n={2} title="Copy the app credentials">
          The CLI prints the <strong>Application (client) ID</strong> and a <strong>client secret</strong>; your tenant
          ID is shown by <Code>teams login</Code> (or Entra admin center → Overview). Paste all three into the fields
          below.
        </Step>
        <Step n={3} title="Register the messaging endpoint">
          Point the bot at this agent&apos;s endpoint:
          <span className="mt-1.5 flex items-center gap-1.5">
            <code className="block min-w-0 flex-1 truncate rounded bg-muted/40 px-2 py-1.5 font-mono text-[11px]">
              {webhookUrl ?? "— save the connection to mint the URL —"}
            </code>
            {webhookUrl && (
              <button
                type="button"
                onClick={() => void copyUrl()}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted/40"
                aria-label="Copy endpoint URL"
              >
                {copied ? <CheckCircle2 className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
              </button>
            )}
          </span>
          <span className="mt-1 block">
            Set it with <Code>teams app update --id &lt;appId&gt; --endpoint &lt;URL&gt;</Code> — keep the{" "}
            <Code>?k=…</Code> part; it authenticates the delivery.
          </span>
        </Step>
        <Step n={4} title="Add the bot to Teams and say hello">
          Upload the app to Teams (the CLI&apos;s manifest, or ask your admin to allow it in the org catalog), decide who
          can talk to it below — teammates&apos; Entra object IDs, or anyone in the tenant — then save, restart the
          runtime, and message the bot in Teams.
        </Step>
      </Steps>
    </Fold>
  );
}
