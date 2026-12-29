"use client";

import { Fold, OutLink, Step, Steps } from "./card-parts";

// How to make the bot and copy its token, the only thing the card asks for.
// The application, the Message Content switch and the owner are read or set
// from the token. Open until the bot is connected.
export function DiscordSetupGuide({ connected }: { connected?: boolean }) {
  return (
    <Fold title={<>How to make your agent&apos;s Discord bot</>} defaultOpen={!connected}>
      <Steps>
        <Step n={1} title="Create an app">
          Open{" "}
          <OutLink href="https://discord.com/developers/applications?new_application=true">
            Discord&apos;s Developer Portal
          </OutLink>
          , name it after your agent, tick the box and click <strong>Create</strong>.
        </Step>
        <Step n={2} title="Copy its token">
          Click <strong>Bot</strong> in the sidebar, then <strong>Reset Token</strong> and <strong>Copy</strong>. Discord
          may ask for your two-factor code first. Treat the token like a password.
        </Step>
        <Step n={3} title="Paste it below and connect">
          We switch on the Message Content setting your agent needs, then give you the link that adds the bot to your
          server.
        </Step>
      </Steps>
    </Fold>
  );
}
