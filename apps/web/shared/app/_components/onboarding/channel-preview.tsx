"use client";

import { cn } from "@/lib/utils";
import { AgentAvatar } from "@/app/_components/shell2/agent-avatar";

// The agent in a conversation on the app under the pointer, drawn in that
// app's own colours: bubbles for the phone apps, rows for the workspace ones.
// The frame is a whole phone (402 x 874 pt).

type ChannelSkin = {
  app: string;
  style: "bubbles" | "rows";
  bg: string;
  bar: string;
  out: string;
  outText: string;
  in: string;
  inText: string;
  composer: string;
  accent: string;
};

const CHANNEL_SKINS: Record<string, ChannelSkin> = {
  imessage: { app: "iMessage", style: "bubbles", bg: "#000000", bar: "#161618", out: "#0a84ff", outText: "#ffffff", in: "#262629", inText: "#f5f5f7", composer: "iMessage", accent: "#0a84ff" },
  whatsapp_channel: { app: "WhatsApp", style: "bubbles", bg: "#0b141a", bar: "#1f2c34", out: "#005c4b", outText: "#e9edef", in: "#202c33", inText: "#e9edef", composer: "Message", accent: "#25d366" },
  whatsapp_cloud: { app: "WhatsApp", style: "bubbles", bg: "#0b141a", bar: "#1f2c34", out: "#005c4b", outText: "#e9edef", in: "#202c33", inText: "#e9edef", composer: "Message", accent: "#25d366" },
  telegram: { app: "Telegram", style: "bubbles", bg: "#0e1621", bar: "#17212b", out: "#2b5278", outText: "#ffffff", in: "#182533", inText: "#ffffff", composer: "Message", accent: "#5eb5f7" },
  buzz: { app: "Buzz", style: "bubbles", bg: "#101010", bar: "#1b1b1b", out: "#eab308", outText: "#111111", in: "#26262a", inText: "#f5f5f5", composer: "Message", accent: "#eab308" },
  slack: { app: "Slack", style: "rows", bg: "#1a1d21", bar: "#222529", out: "", outText: "#d1d2d3", in: "", inText: "#d1d2d3", composer: "Message", accent: "#e01e5a" },
  teams: { app: "Microsoft Teams", style: "rows", bg: "#1f1f1f", bar: "#292929", out: "", outText: "#e0e0e0", in: "", inText: "#e0e0e0", composer: "Type a message", accent: "#7b83eb" },
  discord: { app: "Discord", style: "rows", bg: "#313338", bar: "#2b2d31", out: "", outText: "#dbdee1", in: "", inText: "#dbdee1", composer: "Message", accent: "#5865f2" },
};

const EXCHANGE = {
  ask: "Chase Northgate about invoice 2214",
  reply: "Done. I sent them a firm reminder, and they've replied: paying Friday.",
};

export function ChannelPreview({
  agent,
  app = "imessage",
  className,
}: {
  agent: { id?: string; name: string; color?: string; emoji?: string; avatar_key?: string };
  /** The channel's tile. */
  app?: string;
  className?: string;
}) {
  const skin = CHANNEL_SKINS[app] ?? CHANNEL_SKINS.imessage;
  return (
    <div
      aria-hidden
      className={cn("relative h-[591px] w-[272px] shrink-0 overflow-hidden rounded-[42px] text-[13px] leading-[1.35]", className)}
      style={{
        background: skin.bg,
        boxShadow: "0 0 0 5px #050506, 0 0 0 7px #2c2c30, 0 0 0 7.5px rgba(255,255,255,0.16), 0 30px 70px rgba(2, 6, 23, 0.55)",
        fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Arial, sans-serif',
      }}
    >
      {/* Status bar: the time and icons in the ears of the island. */}
      <div className="relative flex h-[38px] items-center justify-between px-6 pt-1.5 text-[12px] font-semibold text-white" style={{ background: skin.bar }}>
        <span>9:41</span>
        <span className="absolute left-1/2 top-2 h-[24px] w-[84px] -translate-x-1/2 rounded-full bg-black" />
        <span className="flex items-center gap-1">
          <span className="flex items-end gap-px"><i className="block h-1 w-[3px] rounded-sm bg-white" /><i className="block h-1.5 w-[3px] rounded-sm bg-white" /><i className="block h-2 w-[3px] rounded-sm bg-white" /><i className="block h-2.5 w-[3px] rounded-sm bg-white" /></span>
          <span className="ml-0.5 h-[10px] w-[20px] rounded-[3px] border border-white/90 p-px"><i className="block h-full w-[80%] rounded-[1.5px] bg-white" /></span>
        </span>
      </div>
      {/* Header: the agent as the contact, on this app. */}
      <div className="flex flex-col items-center gap-1 border-b border-white/10 px-4 pb-2.5 pt-1" style={{ background: skin.bar }}>
        <AgentAvatar agent={agent} className="size-9 rounded-lg" textClassName="text-base" />
        <span className="text-[12px] font-medium text-white">{agent.name}</span>
        <span className="-mt-0.5 text-[10.5px]" style={{ color: skin.accent }}>on {skin.app}</span>
      </div>
      {skin.style === "bubbles" ? (
        <div className="flex flex-col gap-1.5 px-3.5 pt-3">
          <p className="mb-1 text-center text-[10.5px] text-white/45">Today 9:41 AM</p>
          <p className="max-w-[80%] self-end rounded-[16px] px-3 py-1.5" style={{ background: skin.out, color: skin.outText }}>{EXCHANGE.ask}</p>
          <p className="-mt-0.5 self-end text-[10px] text-white/45">Delivered</p>
          <p className="max-w-[84%] rounded-[16px] px-3 py-1.5" style={{ background: skin.in, color: skin.inText }}>{EXCHANGE.reply}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 px-3.5 pt-3">
          <div className="flex gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-[12px] font-semibold text-white">You</span>
            <span className="min-w-0">
              <span className="flex items-baseline gap-1.5"><b className="text-[12.5px] font-semibold text-white">You</b><span className="text-[10px] text-white/45">9:41 AM</span></span>
              <span className="block" style={{ color: skin.outText }}>{EXCHANGE.ask}</span>
            </span>
          </div>
          <div className="flex gap-2.5">
            <AgentAvatar agent={agent} className="size-8 rounded-lg" textClassName="text-sm" />
            <span className="min-w-0">
              <span className="flex items-baseline gap-1.5"><b className="text-[12.5px] font-semibold text-white">{agent.name}</b><span className="text-[10px] text-white/45">9:42 AM</span></span>
              <span className="block" style={{ color: skin.inText }}>{EXCHANGE.reply}</span>
            </span>
          </div>
        </div>
      )}
      {/* Composer and home indicator hold the bottom. */}
      <div className="absolute inset-x-0 bottom-[22px] flex items-center gap-2 px-3.5">
        <span className="flex size-7 items-center justify-center rounded-full bg-white/10 text-[15px] leading-none text-white/60">+</span>
        <span className="flex h-8 flex-1 items-center rounded-full border border-white/15 px-3 text-[12px] text-white/35">{skin.composer}</span>
      </div>
      <span className="absolute bottom-2 left-1/2 h-[5px] w-[90px] -translate-x-1/2 rounded-full bg-white/40" />
    </div>
  );
}
