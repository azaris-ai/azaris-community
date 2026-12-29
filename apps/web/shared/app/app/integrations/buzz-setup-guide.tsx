"use client";

import { channelWords } from "@/app/app/integrations/channel-words";

import { Code, Fold, OutLink, Step, Steps } from "./card-parts";

// Giving the agent a Buzz identity. Buzz has no sign-in and no bot tokens: an
// agent is a community member with a Nostr keypair of its own.
export function BuzzSetupGuide() {
  return (
    <Fold title="How to add your agent to a Buzz community">
      <Steps>
        <Step n={1} title="Create an identity for the agent">
          In <OutLink href="https://buzz.xyz">Buzz</OutLink>, add an external agent to your community (or generate a
          fresh Nostr keypair with any Nostr tool). Copy the <Code>nsec1…</Code> private key into{" "}
          <strong>Agent private key</strong> below. Treat it like a password — it <em>is</em> the agent&apos;s identity.
        </Step>
        <Step n={2} title="Copy your community relay URL">
          Community settings show the relay base URL (e.g. <Code>https://yourteam.communities.buzz.xyz</Code>). Paste it
          into <strong>Community relay URL</strong>.
        </Step>
        <Step n={3} title="Invite the agent to channels">
          Add the agent&apos;s <strong>npub</strong> to the channels it should work in — same as adding a person.
          Optionally paste those channel UUIDs below to scope what it monitors, and pick a home channel for scheduled
          runs and notifications.
        </Step>
        <Step n={4} title="Decide who can talk to it">
          {channelWords.buzz.who}
        </Step>
      </Steps>
    </Fold>
  );
}
