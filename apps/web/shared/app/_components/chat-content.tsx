"use client";

import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
 type MutableRefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import {
  ArrowUp,
  Brain,
  ChevronRight,
  Copy,
  CornerDownRight,
  FileText,
  Globe,
  Image as ImageIcon,
  Bell,
  CalendarClock,
  Loader2,
  MessageCircleQuestion,
  Mic,
  Paperclip,
  Plug,
  Plus,
  Search,
  Share,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  SquareSlash,
  Square,
  Terminal,
  TextSelect,
  Trash2,
  Wrench,
  X,
} from "lucide-react";

import {
  caretOnFirstLine,
  caretOnLastLine,
  readDraft,
  readHistory,
  recordPrompt,
  stepHistory,
  writeDraft,
} from "@/lib/chat-composer-memory";
import { draftWithPrompt, promptLinkNotice, takePendingPrompt } from "@/lib/prompt-link";
import { PromptLinkNote } from "@/app/_components/prompt-link-note";
import { cn } from "@/lib/utils";
import { SecretRequestCard } from "@/app/_components/secret-request-card";
import { hasPendingSecretRequest } from "@/lib/secret-requests";
import { phoneBrowser } from "@/lib/touch";
import { copyText } from "@/lib/clipboard";
import { transcriptTimeLabel } from "@/lib/transcript-time";
import { MenuItem, MenuSurface, useLongPress } from "@/app/_components/ui/menu";
import { apiErrorMessage, uploadChatAttachment } from "@/lib/agent-files";
import { formatDictationClock } from "@/lib/dictation-clock";
import { classifyProviderError, turnErrorHeadline, type ProviderIssue } from "@/lib/agent-health";
import { isFeatureEnabled, PROD_URL } from "@/lib/features";
import { toolDisplayName, toolIcon, type ToolLucide } from "@/lib/tool-icons";
import { donePhrase, isPlumbingTool, runningPhrase, shownLabel } from "@/lib/tool-narration";
import { splitThought } from "@/lib/thinking";
import { groupTrace, splitByToolCalls, type SegmentGroup } from "@/lib/chat-segments";
import { briefWork, foldWork, formatElapsed, workSummary, type TraceItem } from "@/lib/reply-work";
import { PlanCard } from "@/app/_components/plan-card";
import { matchingCommands, type SlashCommand } from "@/lib/slash-commands";
import { Markdown, MarkdownLink } from "@/app/_components/markdown";
import { linkTokens } from "@/lib/text-links";
import { ReplyActions } from "@/app/_components/reply-actions";
import { replyActions, stripActionLines } from "@/lib/reply-actions";
import { CopyButton } from "@/app/_components/copy-button";
import { AgentImage } from "@/app/_components/agent-image";
import { HtmlRenderFrame } from "@/app/_components/html-render-frame";
import { ShimmerText } from "@/app/_components/ui/shimmer-text";
import { AgentAvatar } from "@/app/_components/shell2/agent-avatar";
import type { QueuedMessage, Thought } from "@/lib/chat-types";
import { buildChatTimeline, type ModelChangeEntry } from "@/lib/model-change-timeline";
import { useDictation, type DictationStatus } from "@/app/_hooks/use-dictation";
import { useDelayedFlag } from "@/app/_hooks/use-delayed-flag";
import { agentMediaUrl, attachedFileUrl, openAgentMedia, parseAgentMessage } from "@/app/_components/agent-media";
import { formatBytes, outputKind, outputLabel } from "@/lib/queries/outputs";
import { OUTPUT_ICONS, OutputPreview } from "@/app/app/documents/output-preview";
import type { AgentOutput } from "@/lib/types";
import { parseDecisions, type Decision } from "@/app/_components/agent-decisions";
import type {
  ApprovalChoice,
  ApprovalRequest,
  ChatMessage,
  QuestionRequest,
  ToolCall,
} from "@/lib/chat-types";
import { InvestigationProgress } from "./investigation-progress";
import { ResumedNotice } from "./chat-resume-strip";
import { ModelPicker } from "./model-picker";
import { EffortPicker } from "./effort-picker";
import { useShortcutHint, useShortcutsOn, withHint } from "@/app/_hooks/use-shortcut-hint";
import { MacApprovalCards } from "@/app/_components/mac-approvals";
import { useOptionalAppContext } from "@/app/_hooks/app-context";
import { SenderName, SenderNamesBridge } from "@/app/_components/chat-senders";
import { fileName } from "@/lib/file-name";
import { lastReplySuggestions, useSuggestedReplies } from "@/lib/suggested-replies";

// Composer attachments ride inside the message text as one marker per file —
// the agent reads the path (the file is already on its machine under
// /opt/data/uploads/), while the user's bubble renders the markers as chips
// instead of raw paths. Paths are sanitized server-side ([A-Za-z0-9._/-]), so
// the bracket-terminated regex can't be fooled by a hostile filename.
const USER_ATTACHMENT_RE = /\n?\[User attached a file saved at ([^\]\s]+)\]/g;

function userAttachmentMarker(path: string): string {
  return `[User attached a file saved at ${path}]`;
}

/** "3:07 PM" — shown on message hover. */
function formatMessageTime(at?: number): string | null {
  if (!at) return null;
  return new Date(at).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * The agent is at work and the customer should see a status: before any
 * text, while it is thinking, and while a tool runs — including a tool
 * phase that follows text, which used to leave a silent bubble for minutes.
 * Once the final text is streaming with nothing else going on, the text is
 * the status. Beside a task list the status stays put until the reply is
 * over: the list stands under the text, which leaves the end of it bare.
 */
function turnBusy(m: ChatMessage): boolean {
  if (m.role !== "assistant" || !m.streaming) return false;
  if (m.longRunning || m.notice || m.plan?.length) return true;
  if (m.content.length === 0 || m.lastEvent === "reasoning") return true;
  return (m.toolCalls ?? []).some((c) => c.status === "running");
}

/**
 * Seconds since `startAt`, ticking once a second while `running`. Only what
 * shows the clock may call it: every tick draws its caller again.
 */
function useElapsedSeconds(startAt: number | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || !startAt) return;
    setNow(Date.now());
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(clock);
  }, [running, startAt]);
  if (!running || !startAt) return 0;
  return Math.max(0, Math.floor((now - startAt) / 1000));
}

/** The status under a reply being written: "Working for 7s", or without
 * `since` just the words. The clock ticks in here, not in the bubble around
 * it, which can hold hours of steps and text. */
function StatusLine({ text, since, quiet }: { text: string; since?: number; quiet?: boolean }) {
  const elapsed = useElapsedSeconds(since, since !== undefined);
  return (
    <ShimmerText quiet={quiet}>
      {text}
      {elapsed > 0 && ` for ${formatElapsed(elapsed)}`}
    </ShimmerText>
  );
}

function splitUserAttachments(content: string): {
  text: string;
  paths: string[];
} {
  const paths: string[] = [];
  const text = content
    .replace(USER_ATTACHMENT_RE, (_, p: string) => {
      paths.push(p);
      return "";
    })
    .trim();
  return { text, paths };
}

interface ChatContentProps {
  agentName?: string;
  /** Needed to fetch images the agent produced from its machine. */
  agentId?: string;
  messages?: ChatMessage[];
  /** This session's model switches — MessageList interleaves them with
   * `messages` by time for the "Switched to X" divider. */
  modelChanges?: ModelChangeEntry[];
  /** The composer's own model picker just saved a switch: show its divider
   * instantly instead of waiting for the next transcript fetch. */
  onModelSwitched?: (label: string) => void;
  /** The open conversation: the model picker offers "This chat only" for
   * it. Without it the picker changes the agent's model only. */
  sessionKey?: string;
  isStreaming?: boolean;
  /** The reply being written is on Persistent: it can go on for hours, so the
   * chat says how long it has worked, and that the tab can be closed.
   * `startedAt` (epoch ms) is when the server started it, when known. */
  persistentRun?: { startedAt?: number } | null;
  error?: string | null;
  /** The provider outage the strip shows (a Codex outage): a failed
   * message's own line names it instead of "your key isn't working". */
  providerOutage?: ProviderIssue | null;
  /** What stands in place of a failed reply's error line, for the ones that
   * need more than a line: a way on, or a box of its own. */
  replyNote?: (message: ChatMessage) => React.ReactNode;
  /** More for the row under a finished reply, beside Copy. */
  replyExtras?: (message: ChatMessage) => React.ReactNode;
  /** The last thing in the transcript, after every message. */
  transcriptEnd?: React.ReactNode;
  /** In place of the hello while there are no messages. */
  empty?: React.ReactNode;
  /** Sends a message. When it returns a promise and that fails, the box gets
   * its text and files back; saying why is the caller's. */
  onSend?: (text: string) => unknown;
  /** Older messages the transcript doesn't hold yet: asked for as the reader
   * nears the top, which then stays where it is. */
  onLoadOlder?: () => Promise<unknown>;
  /** The unsent text, for an app that keeps it per conversation itself. By
   * default this browser keeps one per agent (lib/chat-composer-memory.ts).
   * Changes from elsewhere land in the box until something is typed. */
  draft?: ComposerDraft;
  /** More for the composer's row, after the model and effort. */
  composerExtras?: React.ReactNode;
  /** Answers a dangerous-command approval card (see ApprovalCard). */
  onApprove?: (runId: string, choice: ApprovalChoice) => void;
  /** Answers a question card (see QuestionCard). `options` are the ones
   * picked, when it takes several. */
  onAnswer?: (runId: string, questionId: string, answer: string, options?: string[]) => void;
  /** Aborts the in-flight assistant turn (shown while streaming). */
  onStop?: () => void;
  /** Messages typed while a turn was in flight, waiting their turn. */
  queued?: QueuedMessage[];
  /** Shown just above the composer (the /goal strip). */
  aboveComposer?: React.ReactNode;
  onUnqueue?: (id: string) => void;
  /** Stop the current turn and send this queued message now. */
  onSteer?: (id: string) => void;
  /** Disables the input (e.g. no agent selected). */
  disabled?: boolean;
  /** Why the input is disabled, said inside the box ("Restarting agent..."). */
  disabledReason?: string;
  /** Slash commands offered by the composer when the input starts with "/". */
  commands?: SlashCommand[];
  /** The conversation being opened is still on its way from the server.
   * Once the wait passes LOADING_DELAY_MS, a thin bar sweeps under the
   * header, and while there is nothing to show the agent's avatar breathes
   * in the middle (a quicker load goes straight to the messages). Leave it
   * off for a new or known-empty conversation: there is nothing to load. */
  loading?: boolean;
  /** Whose conversation it is, for the avatar while it loads. */
  agent?: LoadingAgent;
  /** The agent was just created and is booting: show a "creating" line where
   * the typing dots will appear, until its first greeting streams in. */
  creating?: boolean;
  /**
   * Speak: lets the voice layer take the composer's ready attachments and
   * fold them into a spoken turn, exactly as a typed send does. Set by this
   * component; read by the route shell's voice transport.
   */
  composerHandle?: MutableRefObject<ComposerHandle | null>;
  /**
   * Speak: told the uploaded attachments' paths whenever they change, so fast
   * voice, which runs the turn on the server, can hold them for the next one.
   */
  onReadyAttachments?: (paths: string[]) => void;
  /**
   * Speak: a composer that keeps out of the way. The same controls in a
   * smaller footprint, so the cockpit is not half message box.
   */
  composerCompact?: boolean;
  /**
   * The dictation mic beside Send (on by default, behind the dictation
   * flag). Speak turns it off: it is already listening, and a second
   * microphone would fight it.
   */
  allowDictation?: boolean;
  /**
   * The call button beside the mic (speakCall): talk to the agent right
   * here, the conversation filling in as you go. Absent, no button.
   */
  onStartCall?: () => void;
  /** False until the agent's voice path is known: the press has to start the
   * microphone and audio itself (Safari), so it waits rather than start late. */
  callReady?: boolean;
  /**
   * What the customer is saying on a call right now, before it is sent: a
   * live bubble at the end of the transcript that the sent message replaces.
   */
  liveSpeech?: string;
}

export interface ComposerDraft {
  text: string;
  onChange: (text: string) => void;
  /** A line over the text saying where it came from. */
  note?: string;
  onDismissNote?: () => void;
}

export interface ComposerHandle {
  /** Ready attachment markers (cleared from the composer), or uploading=true to say wait. */
  takeAttachments: () => { markers: string; uploading: boolean };
  /** Ready attachment markers, cleared; uploads still in flight stay. Fast voice's server already sent them. */
  takeReady: () => string;
}

/**
 * Stateful chat shell wired to a streaming hook by the route shell. The hook
 * owns conversation state; this component renders the list + input.
 */
export function ChatContent({
  agentName = "Agent",
  agentId,
  messages = [],
  modelChanges = [],
  onModelSwitched,
  sessionKey,
  isStreaming = false,
  persistentRun = null,
  error = null,
  providerOutage = null,
  replyNote,
  replyExtras,
  transcriptEnd,
  empty,
  onSend,
  onLoadOlder,
  draft,
  composerExtras,
  onApprove,
  onAnswer,
  onStop,
  queued = [],
  aboveComposer,
  onUnqueue,
  onSteer,
  disabled = false,
  disabledReason,
  commands = [],
  loading = false,
  agent,
  creating = false,
  composerHandle,
  composerCompact = false,
  onReadyAttachments,
  allowDictation = true,
  onStartCall,
  callReady = true,
  liveSpeech = "",
}: ChatContentProps) {
  const hasMessages = messages.length > 0;
  // For the buttons that send: only the composer gives a failed message back.
  const sendNow = onSend && ((text: string) => void Promise.resolve(onSend(text)).catch(() => undefined));
  // The bar while the conversation is on its way, over whatever copy is
  // showing; the avatar only while nothing is. Each waits LOADING_DELAY_MS
  // and then stays LOADING_MIN_SHOWN_MS, holding the messages back that
  // long rather than blink.
  const showBar = useDelayedFlag(loading, LOADING_DELAY_MS, LOADING_MIN_SHOWN_MS);
  const showAvatar =
    useDelayedFlag(loading && !hasMessages, LOADING_DELAY_MS, LOADING_MIN_SHOWN_MS) && !creating;
  // Messages that replace the avatar fade in; ones that arrive any other
  // way (a send in a new chat, a saved copy) just appear.
  const [fadeIn, setFadeIn] = useState(false);
  useEffect(() => {
    if (showAvatar) setFadeIn(true);
    else if (!hasMessages) setFadeIn(false);
  }, [showAvatar, hasMessages]);
  // A pending question keeps the composer open mid-turn: typing answers it.
  const questionPending = messages.some((m) =>
    (m.questions ?? []).some((q) => q.status === "pending"),
  );
  // Suggested replies under the finished reply (lib/suggested-replies.ts):
  // not while anything is in flight or waiting, nor in Speak.
  const suggestedRepliesOn = useSuggestedReplies();
  const suggestions = lastReplySuggestions(messages);
  const showSuggestions =
    suggestedRepliesOn && suggestions.length > 0 && !!onSend && !isStreaming && !disabled &&
    !questionPending && !composerCompact && queued.length === 0 && !liveSpeech.trim();
  const scrollRef = useRef<HTMLDivElement>(null);
  // Only auto-follow new tokens when the user is already near the bottom, so
  // scrolling up to read history isn't yanked back down mid-stream.
  const stickRef = useRef(true);

  // A finger on the transcript holds it still, as on the iPhone: new
  // tokens never scroll the words out from under a thumb.
  const fingerDown = useRef(false);
  // How tall the transcript was when the finger landed, and when it last
  // scrolled (momentum keeps scrolling after the finger lifts).
  const heightAtTouch = useRef(0);
  const lastScrollAt = useRef(0);
  const lastTop = useRef(0);
  // How tall it was when older messages were asked for; 0 when none are.
  const heightBefore = useRef(0);

  const following = useCallback(() => stickRef.current && !fingerDown.current, []);

  const toEnd = useCallback((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, []);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    lastScrollAt.current = performance.now();
    // Only going up leaves the end. Content that grew meanwhile doesn't.
    stickRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 120 ||
      (stickRef.current && el.scrollTop >= lastTop.current);
    lastTop.current = el.scrollTop;
    if (onLoadOlder && el.scrollTop < 200 && !heightBefore.current) {
      heightBefore.current = el.scrollHeight;
      onLoadOlder().catch(() => {
        heightBefore.current = 0;
      });
    }
  }, [onLoadOlder]);

  // Older messages arrive above: what is being read stays where it is.
  const oldest = messages[0]?.id;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && heightBefore.current) el.scrollTop += el.scrollHeight - heightBefore.current;
    heightBefore.current = 0;
  }, [oldest]);

  // Every conversation opens at its latest message: having scrolled up in
  // the last one says nothing about this one.
  useLayoutEffect(() => {
    stickRef.current = true;
  }, [sessionKey]);

  // Persistent's second line takes room under the last message.
  const persistent = persistentRun !== null;
  // showAvatar too: the messages that replace the avatar can land while it
  // still holds the transcript (it stays a minimum time), and the scroll then
  // only reached the avatar's foot, leaving the chat at its first message.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickRef.current || fingerDown.current) return;
    toEnd(el);
  }, [messages, isStreaming, persistent, liveSpeech, showAvatar, sessionKey, toEnd]);

  // A picture takes its room only once it has loaded: someone at the latest
  // message stays there.
  const onPicture = useCallback((e: React.SyntheticEvent) => {
    const el = scrollRef.current;
    if (!el || !(e.target instanceof HTMLImageElement) || !stickRef.current || fingerDown.current) return;
    toEnd(el);
  }, [toEnd]);

  // Dragging the transcript with a finger puts the keyboard away, as the
  // iPhone app does, so what's being read gets the whole screen. A drag,
  // not a scroll event: the reply streaming in scrolls too, and must never
  // close the keyboard under someone typing. A tap moves less than this.
  const dragFrom = useRef<number | null>(null);
  const onTouchStart = useCallback((e: React.TouchEvent) => {
    dragFrom.current = e.touches[0]?.clientY ?? null;
    fingerDown.current = true;
    heightAtTouch.current = scrollRef.current?.scrollHeight ?? 0;
  }, []);
  // Once the transcript comes to rest after the finger lifts, catch up with
  // what arrived under it, if the reader was following the end. Nothing
  // arrived: leave them where they scrolled to.
  const onTouchEnd = useCallback((e: React.TouchEvent) => {
    if (e.touches.length > 0) return;
    fingerDown.current = false;
    const settle = () => {
      const el = scrollRef.current;
      if (!el || fingerDown.current) return;
      if (performance.now() - lastScrollAt.current < SCROLL_REST_MS) {
        requestAnimationFrame(settle);
        return;
      }
      if (stickRef.current && el.scrollHeight > heightAtTouch.current) toEnd(el);
    };
    requestAnimationFrame(settle);
  }, [toEnd]);
  const onTouchMove = useCallback((e: React.TouchEvent) => {
    const from = dragFrom.current;
    const y = e.touches[0]?.clientY;
    if (from === null || y === undefined || Math.abs(y - from) < DRAG_BLUR_PX) return;
    dragFrom.current = null; // once per drag
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.closest("[data-composer]")) focused.blur();
  }, []);

  return (
    <div
      /* Flat token, no tint: the old radial wash put a faintly bluer shade
         right under the topic bar, so the two read as different greys. */
      className="relative flex flex-1 flex-col min-w-0 min-h-0 overflow-x-hidden bg-background"
    >
      {showBar && (
        <div
          aria-hidden
          className="chat-load-bar pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden animate-fade-in"
        />
      )}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onLoadCapture={onPicture}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        data-transcript
        /* The top mask fades messages out through the headroom as they
           scroll up, so they read as sliding behind the topic bar instead
           of hard-clipping at its border line. A phone keeps 12px of it,
           as the iPhone app does, so the conversation starts near the top. */
        className="relative flex-1 overflow-y-auto pt-3 pb-4 mask-[linear-gradient(to_bottom,transparent_0,black_12px)] md:pt-12 md:mask-[linear-gradient(to_bottom,transparent_0,black_48px)]"
      >
        {showAvatar ? (
          <ChatLoading agent={agent ?? { id: agentId, name: agentName }} />
        ) : hasMessages ? (
          <div className={cn(fadeIn && "animate-fade-in motion-reduce:animate-none")}>
            <FollowingContext.Provider value={following}>
              <MessageList
                agentName={agentName}
                agentId={agentId}
                messages={messages}
                modelChanges={modelChanges}
                persistentRun={persistentRun}
                error={error}
                providerOutage={providerOutage}
                replyNote={replyNote}
                replyExtras={replyExtras}
                transcriptEnd={transcriptEnd}
                onSend={sendNow}
                onApprove={onApprove}
                onAnswer={onAnswer}
              />
            </FollowingContext.Provider>
          </div>
        ) : creating ? (
          <div className="mx-auto w-full max-w-5xl px-4 pt-2 md:px-6">
            <ShimmerText>Creating your agent</ShimmerText>
          </div>
        ) : empty ? (
          empty
        ) : !loading && !composerCompact ? (
          // An empty chat says what to do, as the apps do. Not while the
          // conversation may still be on its way, and not in Speak, which
          // is voice first.
          <p className="px-4 pt-20 text-center text-[13px] text-muted-foreground/60">
            Say hello to {agentName}.
          </p>
        ) : null}
        {liveSpeech.trim() && <LiveSpeechBubble text={liveSpeech} spaced={hasMessages} />}
      </div>

      {agentId && <MacApprovalCards agentId={agentId} />}

      {aboveComposer}

      {showSuggestions && <SuggestedReplies items={suggestions} onPick={sendNow} />}

      {queued.length > 0 && (
        <QueuedList
          queued={queued}
          streaming={isStreaming}
          onUnqueue={onUnqueue}
          onSteer={onSteer}
        />
      )}

      <MessageInput
        agentName={agentName}
        agentId={agentId}
        commands={commands}
        onSend={onSend}
        onStop={onStop}
        streaming={isStreaming}
        questionPending={questionPending}
        ghostReply={showSuggestions ? suggestions[0] : undefined}
        disabled={disabled}
        disabledReason={disabledReason}
        composerHandle={composerHandle}
        compact={composerCompact}
        onReadyAttachments={onReadyAttachments}
        allowDictation={allowDictation}
        onModelSwitched={onModelSwitched}
        sessionKey={sessionKey}
        onStartCall={onStartCall}
        callReady={callReady}
        savedDraft={draft}
        extras={composerExtras}
      />
    </div>
  );
}

/** The owner's own words, as typed, with any address they pasted a link:
 * into Azaris in place, anywhere else in a new tab, as a reply's links. */
function LinkedText({ text }: { text: string }) {
  return linkTokens(text).map((token, i) =>
    token.kind === "url" ? (
      <MarkdownLink key={i} href={token.href}>
        {token.text}
      </MarkdownLink>
    ) : (
      token.text
    ),
  );
}

/** A call's words as they are heard, in the user's slot, until they send. */
function LiveSpeechBubble({ text, spaced }: { text: string; spaced: boolean }) {
  return (
    <div className={cn("mx-auto flex w-full max-w-5xl justify-end px-4 md:px-6", spaced && "pt-5")} data-testid="live-speech">
      <div className="flex max-w-[85%] items-start gap-2 rounded-xl border border-dashed border-primary/30 bg-primary/5 px-3.5 py-2 text-[15px] leading-relaxed whitespace-pre-wrap wrap-break-word text-foreground/70">
        <span aria-hidden className="mt-[9px] size-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse" />
        <span className="min-w-0">{text}</span>
      </div>
    </div>
  );
}

/** A capability read, not state: nothing to subscribe to. */
const noSubscription = () => () => undefined;

/** How far a finger drags the transcript before the keyboard goes away. */
const DRAG_BLUR_PX = 10;
/** A transcript that hasn't scrolled for this long has come to rest. */
const SCROLL_REST_MS = 120;

/** How long a conversation may take to load before the chat says it is
 * loading. Under this the wait reads as instant (the empty chat shows, then
 * the messages), so a placeholder would only flicker. */
export const LOADING_DELAY_MS = 300;
/** Once shown, the loading state stays at least this long, so a load that
 * lands just after it appeared doesn't make it blink. */
export const LOADING_MIN_SHOWN_MS = 400;
/** When the avatar's line says whose conversation is opening, and when it
 * admits the wait is long (both counted from the start of the load). */
const LOADING_CAPTION_MS = 1500;
const LOADING_LATE_MS = 8000;

type LoadingAgent = Parameters<typeof AgentAvatar>[0]["agent"];

/** A conversation still on its way with nothing to show yet: the agent's
 * avatar breathing in the middle of the chat, its line after a moment, and
 * a word if the wait runs long. */
function ChatLoading({ agent }: { agent: LoadingAgent }) {
  const [captioned, setCaptioned] = useState(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    // Mounted LOADING_DELAY_MS into the load.
    const caption = setTimeout(() => setCaptioned(true), LOADING_CAPTION_MS - LOADING_DELAY_MS);
    const long = setTimeout(() => setLate(true), LOADING_LATE_MS - LOADING_DELAY_MS);
    return () => {
      clearTimeout(caption);
      clearTimeout(long);
    };
  }, []);
  return (
    <div
      role="status"
      aria-label={`Opening your chat with ${agent.name}`}
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 animate-fade-in motion-reduce:animate-none"
    >
      <AgentAvatar
        agent={agent}
        className="h-11 w-11 rounded-xl animate-chat-load-breathe"
        textClassName="text-base"
      />
      <p
        aria-hidden
        className={cn(
          "text-center text-[13px] text-muted-foreground transition-opacity duration-300",
          captioned ? "opacity-75" : "opacity-0",
        )}
      >
        Opening your chat with {agent.name}
      </p>
      <p aria-hidden className="h-4 text-xs text-muted-foreground/60">
        {late ? "Still loading…" : ""}
      </p>
    </div>
  );
}

function MessageList({
  agentName,
  agentId,
  messages,
  modelChanges,
  persistentRun,
  error,
  providerOutage,
  replyNote,
  replyExtras,
  transcriptEnd,
  onSend,
  onApprove,
  onAnswer,
}: {
  agentName: string;
  agentId?: string;
  messages: ChatMessage[];
  modelChanges?: ModelChangeEntry[];
  persistentRun: { startedAt?: number } | null;
  error: string | null;
  providerOutage: ProviderIssue | null;
  replyNote?: (message: ChatMessage) => React.ReactNode;
  replyExtras?: (message: ChatMessage) => React.ReactNode;
  transcriptEnd?: React.ReactNode;
  onSend?: (text: string) => void;
  onApprove?: (runId: string, choice: ApprovalChoice) => void;
  onAnswer?: (runId: string, questionId: string, answer: string, options?: string[]) => void;
}) {
  const timeline = buildChatTimeline(messages, modelChanges);
  // Sender names (Business seats) come from the app's team query, so only
  // inside the app shell.
  const inApp = useOptionalAppContext() !== null;
  const list = (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 md:px-6">
      {timeline.map((item) =>
        item.kind === "model-change" ? (
          <ModelChangeDivider key={`switch-${item.at}-${item.label}`} label={item.label} />
        ) : (
          <MessageBubble
            key={item.message.id}
            message={item.message}
            agentName={agentName}
            agentId={agentId}
            persistentRun={item.message.streaming ? persistentRun : null}
            providerOutage={providerOutage}
            replyNote={replyNote}
            replyExtras={replyExtras}
            onSend={onSend}
            onApprove={onApprove}
            onAnswer={onAnswer}
          />
        ),
      )}
      {transcriptEnd}
      {/* The pill is for an error no message carries (a Stop that didn't
          go through): a failed reply already says its own under it. */}
      {error && !messages.some((m) => m.error === error) && (
        <div className="self-center rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-[13px] text-red-400">
          {displayError(error)}
        </div>
      )}
    </div>
  );
  return inApp ? <SenderNamesBridge>{list}</SenderNamesBridge> : list;
}

/**
 * "Switched to Claude Fable 5" — a quiet, centered divider marking the point
 * in a conversation where the model changed, in the fold's muted
 * system-row style rather than a bubble.
 */
function ModelChangeDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 py-1 text-[11px] text-muted-foreground/60">
      <div className="h-px flex-1 bg-border" />
      <span className="shrink-0">Switched to {label}</span>
      <div className="h-px flex-1 bg-border" />
    </div>
  );
}

// Raw provider errors are JSON blobs that read like an Azaris crash; when the
// classifier recognizes one, show its plain-English headline instead (the
// pinned banner carries the full explanation and fix).
function displayError(raw: string): string {
  return classifyProviderError(raw)?.headline ?? raw;
}

function MessageBubble({
  message,
  agentName,
  agentId,
  persistentRun,
  providerOutage,
  replyNote,
  replyExtras,
  onSend,
  onApprove,
  onAnswer,
}: {
  message: ChatMessage;
  agentName: string;
  agentId?: string;
  /** Set on the reply being written while it is on Persistent. */
  persistentRun: { startedAt?: number } | null;
  providerOutage: ProviderIssue | null;
  replyNote?: (message: ChatMessage) => React.ReactNode;
  replyExtras?: (message: ChatMessage) => React.ReactNode;
  onSend?: (text: string) => void;
  onApprove?: (runId: string, choice: ApprovalChoice) => void;
  onAnswer?: (runId: string, questionId: string, answer: string, options?: string[]) => void;
}) {
  // On Persistent the text that streams in is not the status: it can stop for
  // an hour, and the reply is far from done.
  const busy = turnBusy(message) || persistentRun !== null;
  // Local command output (/help, /skills): not part of the agent conversation.
  if (message.role === "info") {
    return (
      <div className="flex w-full gap-3">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted/40 text-muted-foreground/70">
          <SquareSlash className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1 rounded-xl border border-border/60 bg-muted/15 px-3.5 py-2.5 text-[13px]">
          <Markdown>{message.content}</Markdown>
        </div>
      </div>
    );
  }

  const isUser = message.role === "user";
  const planned = !!message.plan?.length;
  // The agent looking up its own instructions (tool_search, skill_view…)
  // is left out of the trace and the status line alike.
  const shownCalls = (message.toolCalls ?? []).filter((c) => !isPlumbingTool(c.tool));
  // Split the agent's MEDIA: markers out of the prose so the customer sees the
  // picture rather than a filesystem path.
  const { text: mediaProse, mediaPaths, attachmentPaths, htmlRenders } = parseAgentMessage(
    message.content,
  );
  // Decision markers are ALWAYS stripped from the prose (so raw JSON never
  // shows, flag on or off); buttons render only when the feature is enabled.
  const decisionsEnabled = isFeatureEnabled("chatDecisionButtons");
  const { decisions, text: decisionProse } = parseDecisions(mediaProse);
  const actions = message.streaming
    ? []
    : replyActions(decisionProse, typeof window === "undefined" ? PROD_URL : window.location.origin);
  // Keep a status visible while the agent is at work: "Thinking" with the
  // clock while it reasons (the live Thinking block above already shows
  // the words), the tool
  // it is on while a tool runs, "Working" otherwise.
  const waitingWord = (() => {
    if (isUser || !busy) return null;
    if (message.notice) return message.notice;
    // Show when the run is waiting for the user to respond.
    if ((message.approvals ?? []).some((a) => a.status === "pending")) {
      return "Waiting for your approval";
    }
    if ((message.questions ?? []).some((q) => q.status === "pending")) {
      return "Waiting for your answer";
    }
    if (hasPendingSecretRequest(message.secretRequests)) return "Waiting for you";
    return null;
  })();
  const workingWord = (() => {
    if (isUser || !busy || waitingWord) return null;
    // Hours in, "Searching the web for 3h" would say it of the one search.
    if (persistentRun) return "Working";
    const runningTasks = message.tasks?.filter((t) => t.status === "running").length ?? 0;
    if (runningTasks > 0) return `${runningTasks} investigation${runningTasks === 1 ? "" : "s"} running`;
    // Beside a task list the open steps say what it is on, so this is the
    // whole reply's clock.
    if (planned) return "Working";
    if (message.lastEvent === "reasoning") return "Thinking";
    return runningPhrase(shownCalls) || "Working";
  })();
  const statusWord = waitingWord ?? workingWord;
  // The turn in the order it happened: a line of narration, the tool calls
  // it announced, the next line, and so on. Each text run is stripped of
  // MEDIA/DECISION markers on its own; the media, attachments and buttons
  // they name render once, after the last run, exactly as before.
  const segments = isUser
    ? []
    : splitByToolCalls(message.content, shownCalls, message.approvals, message.questions, message.thoughts);

  if (isUser) {
    const { text: userText, paths: userAttachments } = splitUserAttachments(
      message.content,
    );
    const userTime = formatMessageTime(message.at);
    return (
      <div className="group flex w-full justify-end">
        <div className="flex max-w-[85%] flex-col items-end gap-1.5">
          <SenderName senderId={message.senderId} />
          {userAttachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-1.5">
              {userAttachments.map((p) =>
                agentId && /\.(png|jpe?g|gif|webp)$/i.test(p) ? (
                  <AgentImage key={p} agentId={agentId} filePath={p} />
                ) : (
                  <a
                    key={p}
                    href={agentId && attachedFileUrl(agentId, p)}
                    download={fileName(p)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[12px] text-muted-foreground transition-colors [&[href]]:hover:border-primary/30 [&[href]]:hover:text-foreground"
                  >
                    <Paperclip className="size-3.5 shrink-0" />
                    <span className="max-w-56 truncate">
                      {fileName(p)}
                    </span>
                  </a>
                ),
              )}
            </div>
          )}
          {userText.length > 0 && (
            <MessageMenu text={userText} at={message.at}>
              {/* wrap-anywhere, not wrap-break-word: the bubble is sized to
                  its content, and only "anywhere" lets an unbroken link or
                  token count as breakable when it's measured, so a pasted
                  URL wraps inside the bubble instead of running off the
                  left edge. */}
              <div className="rounded-xl bg-primary/10 px-3.5 py-2 text-[15px] leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
                <LinkedText text={userText} />
              </div>
            </MessageMenu>
          )}
          {/* Hover reveals it at a desk; a phone has no hover, so there it
              stays, as the reply's row does. */}
          <div className="flex h-5 items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
            {userTime && (
              <span className="text-[11px] text-muted-foreground/50">
                {userTime}
              </span>
            )}
            {userText.length > 0 && <CopyButton text={userText} />}
          </div>
        </div>
      </div>
    );
  }

  const renderGroup = (group: SegmentGroup, i: number) => {
    if (group.kind === "trace") {
      const first = group.items[0];
      return (
        <LiveWork
          key={`trace-${first.kind === "thought" ? first.thought.id : first.calls[0].id}`}
          items={group.items}
          message={message}
          planned={planned}
          past={planned && group !== lastTrace}
        />
      );
    }
    const seg = group.segment;
    if (seg.kind === "approval") {
      // Anchored where the run paused; stays put once answered.
      return (
        <ApprovalCard key={seg.approval.id} approval={seg.approval} agentName={agentName} onApprove={onApprove} />
      );
    }
    if (seg.kind === "question") {
      return <QuestionCard key={seg.question.id} question={seg.question} onAnswer={onAnswer} />;
    }
    if (seg.kind !== "text") return null; // trace segments were grouped above
    const text = stripActionLines(
      parseDecisions(parseAgentMessage(seg.text).text).text,
      typeof window === "undefined" ? PROD_URL : window.location.origin,
    );
    if (!text.trim()) return null;
    return (
      <MessageMenu key={`text-${i}`} text={message.copyText ?? message.content} at={message.at} className="min-w-0 pt-0.5">
        <Markdown className="text-[15px]" actionsBelow>{text}</Markdown>
      </MessageMenu>
    );
  };
  const groups = groupTrace(segments);
  const lastTrace = groups.filter((g) => g.kind === "trace").at(-1);
  // Settled, the steps fold into one line above the answer; while the agent
  // works they stay open on the rail (reply-work.ts).
  const fold = message.streaming ? null : foldWork(groups);
  // The task list stands under the work while it goes on, above a question
  // that holds it up, and above the answer once there is one.
  const plan = planned && (
    <PlanCard
      plan={message.plan!}
      state={!message.streaming ? (message.cutOff ? "cut" : "over") : waitingWord && !message.notice ? "waiting" : "working"}
    />
  );
  const asks = groups.findIndex((g) => g.kind === "one" &&
    ((g.segment.kind === "approval" && g.segment.approval.status === "pending") ||
      (g.segment.kind === "question" && g.segment.question.status === "pending")));
  const planAt = !message.streaming ? 0 : asks < 0 ? groups.length : asks;

  if (
    !message.streaming &&
    !message.content &&
    !message.toolCalls?.length &&
    !message.tasks?.length &&
    !planned &&
    !message.approvals?.length &&
    !message.questions?.length &&
    !message.secretRequests?.length &&
    !message.error
  ) {
    return null;
  }

  return (
    <div role="article" aria-label={agentName} className="group flex w-full gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {message.source && (
          <ProactiveHeader
            source={message.source}
            routineName={message.routineName}
            firedAt={message.firedAt}
            agentName={agentName}
          />
        )}
        {message.resumed && <ResumedNotice text={message.resumed} />}
        {!!message.tasks?.length && <InvestigationProgress tasks={message.tasks} />}
        {fold ? (
          <>
            {fold.before.map(renderGroup)}
            <FoldedWork summary={workSummary(fold.items, message.workedSeconds)}>
              <TraceRail items={fold.items} message={message} />
            </FoldedWork>
            {plan}
            {fold.after.map((group, i) => renderGroup(group, fold.before.length + 1 + i))}
          </>
        ) : (
          <>
            {groups.slice(0, planAt).map(renderGroup)}
            {plan}
            {groups.slice(planAt).map((group, i) => renderGroup(group, planAt + i))}
          </>
        )}
        {message.secretRequests?.map((r) => (
          <SecretRequestCard key={r.requestId} agentId={agentId} request={r} />
        ))}

        {(message.content.length > 0 || statusWord) && (
          <div className="min-w-0 pt-0.5">
            {statusWord ? (
              // The waiting-for-user statuses stay clockless: the agent isn't running.
              <>
                <StatusLine
                  text={statusWord}
                  since={workingWord ? (persistentRun?.startedAt ?? message.at) : undefined}
                  quiet={(persistentRun !== null || planned) && workingWord !== null}
                />
                {persistentRun && workingWord && (
                  <p role="status" className="text-[12px] leading-5 text-muted-foreground/80">
                    You can close this tab. Your agent keeps working, and the reply will be here.
                  </p>
                )}
              </>
            ) : (
              <>
                {/* Images the agent produced. Rendered only once the turn has
                    settled: a MEDIA: marker can be half-written mid-stream,
                    which would fetch a truncated path and 404. */}
                {!message.streaming &&
                  agentId &&
                  mediaPaths.map((p) => (
                    <AgentImage key={p} agentId={agentId} filePath={p} />
                  ))}
                {!message.streaming &&
                  agentId &&
                  attachmentPaths.map((p) => (
                    <AgentAttachment key={p} agentId={agentId} filePath={p} />
                  ))}
                {/* RENDER_HTML pages (lib/html-render.ts), once settled. */}
                {!message.streaming &&
                  agentId &&
                  isFeatureEnabled("htmlRender") &&
                  htmlRenders.map((r) => <HtmlRenderFrame key={r.id} agentId={agentId} render={r} />)}
                {/* Decision buttons render only once the turn has settled —
                    a DECISION: marker can be half-written mid-stream (same
                    guard as MEDIA above). answered comes from the transcript:
                    a later user message means the customer already chose. */}
                {/* The reply's actions: one button per place its links
                    point, once the turn has settled (lib/reply-actions.ts). */}
                {!message.streaming && <ReplyActions actions={actions} agentId={agentId} />}
                {!message.streaming &&
                  decisionsEnabled &&
                  decisions.length > 0 &&
                  onSend && (
                    <DecisionButtons decisions={decisions} onSend={onSend} />
                  )}
                {message.streaming && (
                  <span className="ml-0.5 inline-block h-3.5 w-[2px] translate-y-0.5 animate-pulse bg-muted-foreground/60" />
                )}
                {/* Hover reveals the row on a desktop; a phone has no hover,
                    so there it stays visible or the customer can't copy. */}
                {!message.streaming && (message.copyText ?? message.content).length > 0 && (
                  <div className="mt-1 flex h-5 items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                    <CopyButton text={message.copyText ?? message.content} />
                    {replyExtras?.(message)}
                    {formatMessageTime(message.at) && (
                      <span className="text-[11px] text-muted-foreground/50">
                        {formatMessageTime(message.at)}
                      </span>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {message.error &&
          (replyNote?.(message) ?? (
            <span role="alert" className="text-[12px] text-red-400">
              {turnErrorHeadline(message.error, providerOutage)}
            </span>
          ))}
      </div>
    </div>
  );
}

// The line above a message the platform wrote for the agent (agent
// updates): which routine produced it and when it fired, or that the agent
// sent it as a note (MESSAGE_OWNER channel=azaris).
function ProactiveHeader({
  source,
  routineName,
  firedAt,
  agentName,
}: {
  source: string;
  routineName?: string;
  firedAt?: number;
  agentName: string;
}) {
  const routine = source === "routine";
  const when = formatMessageTime(firedAt);
  return (
    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
      {routine ? <CalendarClock className="size-3" /> : <Bell className="size-3" />}
      <span className="font-medium">
        {routine ? routineName || "Routine" : `Update from ${agentName}`}
      </span>
      {routine && <span>· routine</span>}
      {when && <span>· {when}</span>}
    </div>
  );
}

// A categorized icon for a tool call — provider logo or category glyph, with
// the raw emoji as fallback. See lib/tool-icons.
function ToolIconView({ tool, emoji }: { tool: string; emoji?: string }) {
  const icon = toolIcon(tool);
  if (icon.kind === "provider") {
    if (!icon.src) return <Plug className="size-3.5 text-muted-foreground/70" aria-label={icon.label} />;
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={icon.src} alt={icon.label} title={icon.label} className="size-3.5 rounded-[3px]" />
    );
  }
  const L: Record<ToolLucide, typeof Globe> = {
    globe: Globe,
    terminal: Terminal,
    file: FileText,
    brain: Brain,
    image: ImageIcon,
    search: Search,
    wrench: Wrench,
  };
  const Cmp = L[icon.name];
  // wrench with no better match: prefer the event's own emoji if it has one.
  if (icon.name === "wrench" && emoji) return <span className="text-center">{emoji}</span>;
  return <Cmp className="size-3.5 text-muted-foreground/70" aria-label={icon.label} />;
}

const APPROVAL_LABELS: Record<ApprovalChoice, string> = {
  once: "Allow once",
  session: "Allow this session",
  always: "Always allow",
  deny: "Deny",
};

const APPROVAL_ANSWERED: Record<ApprovalChoice, string> = {
  once: "Allowed once",
  session: "Allowed for this session",
  always: "Always allowed",
  deny: "Denied",
};

// What a pending card says when no plain-words line could be written.
const APPROVAL_FALLBACK = "It wants to run a command on its computer, and its safety check asks you first.";

// Hermes paused the run on a command its safety check flagged. The card
// says in plain words what the agent wants to do (the platform's line, see
// cmdexplain) and keeps the command, with the safety check's own words,
// behind "Show the command": most owners can't read shell. It posts the answer to the run; the hook locks the card
// optimistically, and approval.responded locks it when the answer came
// from elsewhere (another tab, a timeout). Answered, it folds to one line
// (AnsweredApproval).
function ApprovalCard({
  approval,
  agentName,
  onApprove,
}: {
  approval: ApprovalRequest;
  agentName: string;
  onApprove?: (runId: string, choice: ApprovalChoice) => void;
}) {
  const [open, setOpen] = useState(!!approval.unclear);
  const noun = approval.noun ?? "command";
  if (approval.status !== "pending") return <AnsweredApproval approval={approval} />;
  const said = approval.explanation?.trim() || (approval.command ? APPROVAL_FALLBACK : approval.description);
  return (
    <div
      className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-3.5 py-3 text-[13px]"
      role="group"
      aria-label="Approval request"
      data-needs-you
    >
      <div className="flex items-center gap-2 font-medium">
        <ShieldAlert className="size-4 shrink-0 text-amber-500" aria-hidden />
        <span>{agentName} needs your OK</span>
      </div>
      {said && <p className="leading-relaxed">{said}</p>}
      {approval.command && (
        <div className="flex flex-col">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="flex min-h-5 items-center gap-1 self-start text-[12.5px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronRight
              className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
              aria-hidden
            />
            {open ? `Hide the ${noun}` : `Show the ${noun}`}
          </button>
          {open && (
            <div className="mt-2 flex flex-col gap-2">
              <pre className="overflow-x-auto rounded-lg bg-background/80 px-3 py-2 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-all">
                {approval.command}
              </pre>
              {approval.description && (
                <p className="text-[12.5px] text-muted-foreground">Safety check: {approval.description}</p>
              )}
            </div>
          )}
        </div>
      )}
      {approval.error && (
        <p className="text-red-400">{approval.error} — try again.</p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {approval.choices.map((c, i) => (
          <button
            key={c}
            type="button"
            disabled={!onApprove}
            onClick={() => onApprove?.(approval.runId, c)}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-40",
              i === 0
                ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                : c === "deny"
                  ? "border-red-500/30 text-red-400 hover:bg-red-500/10"
                  : "border-border text-foreground hover:bg-muted/40",
            )}
          >
            {APPROVAL_LABELS[c]}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * An answered approval as one line — "Always allowed · script execution via
 * heredoc" — that opens onto the command. Left open, the whole script sat
 * over the answer long after it mattered.
 */
function AnsweredApproval({ approval }: { approval: ApprovalRequest }) {
  const [open, setOpen] = useState(false);
  const answer = approval.choice ? APPROVAL_ANSWERED[approval.choice] : approval.unanswered ? "Not answered" : "Answered";
  const what = approval.explanation?.trim() || approval.description || approval.command.split("\n")[0];
  const Icon = approval.choice === "deny" || approval.unanswered ? ShieldX : ShieldCheck;
  return (
    <div className="flex min-w-0 flex-col py-0.5" role="group" aria-label="Approval request">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={!approval.command}
        aria-expanded={approval.command ? open : undefined}
        className="flex min-h-5 max-w-full min-w-0 items-center gap-1.5 self-start text-left text-[12.5px] leading-5 text-muted-foreground transition-colors enabled:hover:text-foreground"
      >
        <Icon className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
        <span className="min-w-0 truncate">
          {answer}
          {what && ` · ${what}`}
        </span>
        {approval.command && (
          <ChevronRight
            className={cn("h-3 w-3 shrink-0 text-muted-foreground/40 transition-transform", open && "rotate-90")}
          />
        )}
      </button>
      {open && (
        <pre className="mt-2 overflow-x-auto rounded-lg bg-muted/20 px-3 py-2 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-all">
          {approval.command}
        </pre>
      )}
    </div>
  );
}

// The agent asked the customer something (Hermes clarify tool, bridged on
// the API-server platform). Choices become buttons (toggles when the agent
// allows several); a text field always exists for "other" and for
// open-ended questions. The composer answers it too (useChatStream.send).
function QuestionCard({
  question,
  onAnswer,
}: {
  question: QuestionRequest;
  onAnswer?: (runId: string, questionId: string, answer: string, options?: string[]) => void;
}) {
  const pending = question.status === "pending";
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const submit = (answer: string, options?: string[]) => {
    const a = answer.trim();
    if (!a || !onAnswer) return;
    onAnswer(question.runId, question.questionId, a, options);
  };
  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-xl border px-3.5 py-3 text-[13px]",
        pending ? "border-primary/40 bg-primary/5" : "border-border bg-muted/20",
      )}
      role="group"
      aria-label="Question from the agent"
      data-needs-you={pending || undefined}
    >
      <div className="flex items-center gap-2 font-medium">
        <MessageCircleQuestion
          className={cn("size-4 shrink-0", pending ? "text-primary" : "text-muted-foreground/70")}
          aria-hidden
        />
        <span>{pending ? "The agent has a question" : "Question"}</span>
      </div>
      <p className="whitespace-pre-wrap">{question.question}</p>
      {question.error && (
        <p className="text-red-400">{question.error} — try again.</p>
      )}
      {pending ? (
        <>
          {question.options.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {question.options.map((o, i) => {
                const on = picked.includes(o);
                return (
                  <button
                    key={o}
                    type="button"
                    disabled={!onAnswer}
                    aria-pressed={question.multiSelect ? on : undefined}
                    onClick={() => {
                      if (question.multiSelect) {
                        setPicked((prev) => (on ? prev.filter((x) => x !== o) : [...prev, o]));
                      } else {
                        submit(o);
                      }
                    }}
                    className={cn(
                      "rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-40",
                      on || (!question.multiSelect && i === 0)
                        ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                        : "border-border text-foreground hover:bg-muted/40",
                    )}
                  >
                    {o}
                  </button>
                );
              })}
              {question.multiSelect && (
                <button
                  type="button"
                  disabled={!onAnswer || picked.length === 0}
                  onClick={() => submit(picked.join(", "), picked)}
                  className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-[13px] font-medium text-primary hover:bg-primary/15 disabled:opacity-40"
                >
                  Send selection
                </button>
              )}
            </div>
          )}
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              submit(text);
            }}
          >
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={question.options.length > 0 ? "Or type another answer…" : "Type your answer…"}
              className="min-w-0 flex-1 rounded-lg border border-border bg-background/80 px-3 py-1.5 text-[13px] outline-none focus:border-primary/40"
              aria-label="Your answer"
            />
            <button
              type="submit"
              disabled={!onAnswer || text.trim().length === 0}
              className="rounded-lg border border-border px-3 py-1.5 text-[13px] font-medium hover:bg-muted/40 disabled:opacity-40"
            >
              Answer
            </button>
          </form>
        </>
      ) : (
        <p className="text-muted-foreground/80">
          {question.status === "expired"
            ? "The agent stopped waiting for an answer — send it as a new message."
            : question.answer
              ? `You answered: ${question.answer}`
              : "Answered"}
        </p>
      )}
    </div>
  );
}

// Approval / choice buttons the agent requested via a DECISION: marker. Picking
// an option sends its text back as the next turn; once picked, the group locks
// (a stored transcript re-render must not re-fire, and double-clicks are noise).
function DecisionButtons({
  decisions,
  onSend,
}: {
  decisions: Decision[];
  onSend: (text: string) => void;
}) {
  const [answered, setAnswered] = useState(false);
  return (
    <div className="mt-2 flex flex-col gap-2">
      {decisions.map((d, di) => (
        <div key={di} className="flex flex-col gap-1.5">
          {d.prompt && (
            <p className="text-[13px] text-muted-foreground">{d.prompt}</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            {d.options.map((o, oi) => (
              <button
                key={oi}
                type="button"
                disabled={answered}
                onClick={() => {
                  if (answered) return;
                  setAnswered(true);
                  onSend(o.send);
                }}
                className={cn(
                  "rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-40",
                  oi === 0
                    ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                    : "border-border text-foreground hover:bg-muted/40",
                )}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Thoughts and tool batches on one rail: the work as a timeline, not a
 * stack of cards. Live, it stands where the work happened; settled, it is
 * what FoldedWork opens onto.
 */
function TraceRail({
  items,
  message,
  brief = false,
  onHand,
}: {
  items: TraceItem[];
  message: ChatMessage;
  /** A long run of steps shows its latest calls, the rest behind a button. */
  brief?: boolean;
  /** The reader opened or closed something in here. */
  onHand?: (open: boolean) => void;
}) {
  const [all, setAll] = useState(false);
  const latest = message.thoughts?.[message.thoughts.length - 1];
  const { shown, hidden } = briefWork(items, brief && !all);
  const firstTools = shown.find((seg) => seg.kind === "tools");
  return (
    <div className="flex flex-col py-0.5">
      {shown.map((seg, j) => {
        const last = j === shown.length - 1;
        if (seg.kind === "tools") {
          return (
            <ToolActivity
              key={`tools-${seg.calls[0].id}`}
              calls={seg.calls}
              hidden={hidden}
              last={last}
              onToggle={onHand}
              onShowAll={
                hidden.size > 0 && seg === firstTools
                  ? () => {
                      setAll(true);
                      onHand?.(true);
                    }
                  : undefined
              }
            />
          );
        }
        const live = !!message.streaming && message.lastEvent === "reasoning" && latest?.id === seg.thought.id;
        return <ThoughtBlock key={seg.thought.id} thought={seg.thought} live={live} last={last} onToggle={onHand} />;
      })}
    </div>
  );
}

/** Whether the transcript is following the end right now. */
const FollowingContext = createContext<() => boolean>(() => true);

/**
 * One run of steps in a reply being written. Beside a task list only the
 * latest run stays open; one the agent has moved on from folds to a line.
 * It never folds with a call still running, when the reader opened something
 * in it, or while they are scrolled up: that would move the words they are
 * reading.
 */
function LiveWork({
  items,
  message,
  planned,
  past,
}: {
  items: TraceItem[];
  message: ChatMessage;
  planned: boolean;
  past: boolean;
}) {
  const following = useContext(FollowingContext);
  const [kept, setKept] = useState(false);
  const [folded, setFolded] = useState(false);
  const calls = items.flatMap((item) => (item.kind === "tools" ? item.calls : []));
  const mayFold = past && !kept && !calls.some((c) => c.status === "running");
  // On every update, not only when mayFold turns: a reader who was scrolled
  // up then may be back at the end now.
  useLayoutEffect(() => {
    if (mayFold && !folded && following()) setFolded(true);
  });
  const rail = <TraceRail items={items} message={message} brief={planned} onHand={setKept} />;
  if (!folded) return rail;
  return (
    <FoldedWork summary={calls.length > 0 ? `${workSummary(items)} · ${calls.length}` : workSummary(items)}>{rail}</FoldedWork>
  );
}

/**
 * Steps as one line; a settled reply's stand above its answer — "Worked for 42s ·
 * checked your email" — that opens onto the rail they streamed on. Scrolling
 * back read as a log, each answer under a dozen steps.
 */
function FoldedWork({ summary, children }: { summary: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col py-0.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-5 items-center gap-1.5 self-start text-left text-[12.5px] leading-5 text-muted-foreground transition-colors hover:text-foreground"
      >
        <span>{summary}</span>
        <ChevronRight
          className={cn("h-3 w-3 shrink-0 text-muted-foreground/40 transition-transform", open && "rotate-90")}
        />
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

/**
 * One step of the activity trace. The state lives in the mark on the rail
 * (a spinner while the step runs, a quiet dot once it is done: the spinner
 * earns its place, a column of green checks didn't) and
 * nowhere else; the title folds the detail, which is open by default — the
 * customer asked to see the work, not to click for it.
 * `last` ends the rail under this step.
 */
function TraceBlock({
  done,
  tone,
  title,
  titleStyle = "headline",
  count,
  last,
  onToggle,
  children,
}: {
  done: boolean;
  tone: "thought" | "tool";
  /** A thought's own headline (its content) or a tool batch's receipt line. */
  title: string;
  /** "text": the title IS the thought (no headline), set like prose. */
  titleStyle?: "headline" | "text";
  count?: number;
  last: boolean;
  onToggle?: (open: boolean) => void;
  /** The detail to fold; none = the title row is the whole step. */
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const foldable = children !== null && children !== undefined && children !== false;
  const titleRow = (
    <>
      <span
        className={cn(
          titleStyle === "text"
            ? "max-w-[72ch] leading-relaxed text-muted-foreground"
            : "font-medium",
          titleStyle !== "text" && (tone === "thought" ? "text-foreground/90" : "text-muted-foreground"),
        )}
      >
        {title}
      </span>
      {typeof count === "number" && (
        <span className="text-muted-foreground/50">· {count}</span>
      )}
    </>
  );
  return (
    <div className="flex gap-2.5">
      <div className="flex w-4 shrink-0 flex-col items-center">
        <span className="flex h-5 w-4 shrink-0 items-center justify-center">
          {done ? (
            <span className="size-1.5 rounded-full bg-muted-foreground/40" />
          ) : (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
          )}
        </span>
        {!last && <span className="mt-1 w-px flex-1 bg-border" />}
      </div>
      <div className={cn("min-w-0 flex-1", !last && "pb-3")}>
        {foldable ? (
          <button
            type="button"
            onClick={() => {
              setOpen(!open);
              onToggle?.(!open);
            }}
            aria-expanded={open}
            className="flex min-h-5 items-center gap-1.5 text-left text-[12.5px] leading-5 transition-colors hover:text-foreground"
          >
            {titleRow}
            <ChevronRight
              className={cn(
                "h-3 w-3 shrink-0 text-muted-foreground/40 transition-transform",
                open && "rotate-90",
              )}
            />
          </button>
        ) : (
          <div className="flex min-h-5 items-center gap-1.5 text-[12.5px] leading-5">{titleRow}</div>
        )}
        {foldable && open && <div className="mt-1">{children}</div>}
      </div>
    </div>
  );
}

/**
 * One burst of the model's reasoning, titled by its own headline ("Adding
 * eight items") with the rest folded under it; an untitled thought is its
 * text on the title row and nothing to fold. No fixed label: "Thought
 * process" over the model's own summary said nothing.
 */
function ThoughtBlock({
  thought,
  live,
  last,
  onToggle,
}: {
  thought: Thought;
  live: boolean;
  last: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const { title, body } = splitThought(thought.text);
  return (
    <TraceBlock
      done={!live}
      tone="thought"
      title={title || (live ? "Thinking" : "Thought")}
      titleStyle={body || !title ? "headline" : "text"}
      last={last}
      onToggle={onToggle}
    >
      {body ? (
        <div className="max-w-[72ch] text-[12.5px] leading-relaxed text-muted-foreground [&_p]:my-1 [&_strong]:font-medium [&_strong]:text-foreground/90">
          <Markdown className="text-[12.5px]">{body}</Markdown>
        </div>
      ) : null}
    </TraceBlock>
  );
}

function ToolActivity({
  calls,
  hidden,
  last,
  onToggle,
  onShowAll,
}: {
  calls: ToolCall[];
  /** Ids of the calls that aren't shown. The title still counts them. */
  hidden: Set<string>;
  last: boolean;
  onToggle?: (open: boolean) => void;
  /** Set on the batch that carries the button for the hidden calls. */
  onShowAll?: () => void;
}) {
  const running = calls.some((c) => c.status === "running");
  // While a call runs the title says what it is doing for the customer
  // ("Checking your calendar"); settled, the same line in the past tense
  // is the receipt ("Checked your calendar").
  const title = running ? (runningPhrase(calls) ?? "Working on it") : donePhrase(calls);
  return (
    <TraceBlock done={!running} tone="tool" title={title} count={calls.length} last={last} onToggle={onToggle}>
      <div className="flex flex-col gap-1">
        {onShowAll && (
          <button
            type="button"
            onClick={onShowAll}
            className="h-5 self-start text-[12px] text-muted-foreground transition-colors hover:text-foreground"
          >
            Show {hidden.size} earlier calls
          </button>
        )}
        {calls.filter((call) => !hidden.has(call.id)).map((call) => (
          <div key={call.id} className="flex h-5 items-center gap-2 text-[12px]">
            <span className="flex w-4 shrink-0 items-center justify-center">
              {isFeatureEnabled("toolCallIcons") ? (
                <ToolIconView tool={call.tool} emoji={call.emoji} />
              ) : (
                <span className="text-center">{call.emoji ?? "🔧"}</span>
              )}
            </span>
            {/* Flag on: "Google Workspace · Fetch emails", not the mcp slug —
                the readable name IS the feature; the icon alone wasn't it. */}
            {isFeatureEnabled("toolCallIcons") ? (
              <span className="shrink-0 text-foreground/85">{toolDisplayName(call.tool)}</span>
            ) : (
              <span className="shrink-0 font-mono text-foreground/85">{call.tool}</span>
            )}
            {shownLabel(call.tool, call.label) && (
              <span className="truncate text-muted-foreground/70">{shownLabel(call.tool, call.label)}</span>
            )}
            {call.failed && <span className="shrink-0 text-muted-foreground/70">· failed</span>}
          </div>
        ))}
      </div>
    </TraceBlock>
  );
}

// A non-image file the agent produced (MEDIA: marker). A click asks the
// endpoint first: a file over 25 MB streams off the agent's machine before
// it can open, so the chip says "Saving…" until it's kept. Then the
// file opens in the in-app preview, where the customer can look and close
// it or download it, or the chip says why it couldn't.
// With no kept copy to preview (no bucket), it downloads as before.
type AttachmentChipState =
  | { kind: "idle"; size?: number }
  | { kind: "checking" }
  | { kind: "saving" }
  | { kind: "failed"; error: string };

function AgentAttachment({
  agentId,
  filePath,
}: {
  agentId: string;
  filePath: string;
}) {
  const name = fileName(filePath);
  const href = agentMediaUrl(agentId, filePath);
  const [chip, setChip] = useState<AttachmentChipState>({ kind: "idle" });
  const [viewing, setViewing] = useState<AgentOutput | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const busy = chip.kind === "checking" || chip.kind === "saving";
  const Icon = OUTPUT_ICONS[outputKind(name)];

  const startDownload = () => {
    const a = document.createElement("a");
    a.href = href;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const onClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    if (busy) return;
    setChip({ kind: "checking" });
    const found = await openAgentMedia(agentId, filePath, {
      onSaving: () => {
        if (!gone.current) setChip({ kind: "saving" });
      },
      cancelled: () => gone.current,
    });
    if (gone.current) return;
    if (found.state === "failed") {
      setChip({ kind: "failed", error: found.error });
      return;
    }
    setChip({ kind: "idle", size: found.size });
    if (found.output) setViewing(found.output);
    else startDownload();
  };

  return (
    <div className="flex w-fit max-w-full flex-col gap-1">
      {/* Still a link to the file, so the browser's own Save Link As works;
          a click opens the preview instead. */}
      <a
        href={href}
        download={name}
        onClick={onClick}
        aria-busy={busy}
        aria-haspopup="dialog"
        className={cn(
          "flex w-fit max-w-full items-center gap-2 rounded-lg border border-border bg-card/50 px-3 py-2 text-[13px] text-foreground transition-colors hover:border-primary/30 hover:bg-muted/40",
          busy && "cursor-progress",
        )}
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="max-w-64 truncate">{name}</span>
        <span className="shrink-0 text-[12px] text-muted-foreground">
          {outputLabel(name)}
          {chip.kind === "idle" && chip.size ? ` · ${formatBytes(chip.size)}` : null}
        </span>
        {busy && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground/70" />}
      </a>
      {chip.kind === "saving" && (
        <span className="text-[12px] text-muted-foreground">
          Saving it from your agent&apos;s computer. Large files take a minute; it opens when it&apos;s ready.
        </span>
      )}
      {chip.kind === "failed" && (
        <span role="alert" className="text-[12px] text-destructive">
          {chip.error}
        </span>
      )}
      {viewing && (
        <OutputPreview key={viewing.id} output={viewing} onClose={() => setViewing(null)} />
      )}
    </div>
  );
}


interface MessageInputProps {
  agentName: string;
  agentId?: string;
  /** Slash commands offered when the input starts with "/". */
  commands?: SlashCommand[];
  onSend?: (text: string) => unknown;
  onStop?: () => void;
  /** A turn is streaming: input is locked, action button becomes Stop. */
  streaming?: boolean;
  /** A question card is open: keep the composer enabled to answer it. */
  questionPending?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  composerHandle?: MutableRefObject<ComposerHandle | null>;
  /**
   * Speak's composer: attachments only. The cockpit is voice-first, and a
   * message box is both the wrong invitation and the thing crowding the
   * stage — typing lives one tab away in Chat. The "+" stays, because a
   * file has to reach the agent somehow, and the files it collects ride
   * the next spoken turn.
   */
  compact?: boolean;
  /** Told the uploaded attachments' paths whenever they change (fast voice). */
  onReadyAttachments?: (paths: string[]) => void;
  allowDictation?: boolean;
  /** The composer's own model picker just saved a switch. */
  onModelSwitched?: (label: string) => void;
  /** The open conversation, for the picker's "This chat only". */
  sessionKey?: string;
  /** Shows the call button beside the mic while the box is empty. */
  onStartCall?: () => void;
  callReady?: boolean;
  /** The first suggested reply, shown greyed in the empty box on a desk:
   * Tab writes it in, typing anything else covers it. */
  ghostReply?: string;
  /** See ChatContent's draft. */
  savedDraft?: ComposerDraft;
  extras?: React.ReactNode;
}

// Messages typed while the agent was still answering, shown above the
// composer the way ChatGPT shows its queue: each waits its
// turn, or Steer stops the current reply and sends it now. Same column and
// outer padding as the composer box so the two read as one control.
/** What the owner might say next, as buttons above the message box. A
 * press sends it as typed, so each shows its whole text, wrapped, never
 * cut short. */
function SuggestedReplies({ items, onPick }: { items: string[]; onPick?: (text: string) => void }) {
  return (
    <div className="mx-auto w-full max-w-5xl px-3">
      <div role="group" aria-label="Suggested replies" className="mb-2 flex flex-wrap gap-1.5">
        {items.map((text) => (
          <button
            key={text}
            type="button"
            onClick={() => onPick?.(text)}
            className="max-w-full whitespace-normal break-words rounded-2xl border text-left border-border bg-card/40 px-3 py-1 text-[13px] text-foreground/85 transition-colors hover:border-primary/40 hover:bg-muted/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function QueuedList({
  queued,
  streaming,
  onUnqueue,
  onSteer,
}: {
  queued: QueuedMessage[];
  streaming: boolean;
  onUnqueue?: (id: string) => void;
  onSteer?: (id: string) => void;
}) {
  return (
    <div className="mx-auto w-full max-w-5xl px-3">
      <div className="mb-2 overflow-hidden rounded-xl border border-border bg-card/40">
        {queued.map((q) => (
          <div
            key={q.id}
            className="flex items-center gap-2.5 border-b border-border/50 px-3 py-2 text-[13px] last:border-b-0"
          >
            <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground/60" />
            <span className="min-w-0 flex-1 truncate text-foreground/90">
              {q.text}
            </span>
            <button
              type="button"
              onClick={() => onSteer?.(q.id)}
              disabled={!onSteer}
              title={
                streaming
                  ? "Stop the current reply and send this now"
                  : "Send this now"
              }
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:opacity-40"
            >
              <CornerDownRight className="size-3.5" />
              Steer
            </button>
            <button
              type="button"
              onClick={() => onUnqueue?.(q.id)}
              disabled={!onUnqueue}
              title="Remove"
              aria-label="Remove queued message"
              className="rounded-md p-1 text-muted-foreground/70 transition-colors hover:bg-muted/50 hover:text-foreground disabled:opacity-40"
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** One composer attachment: uploading the moment it's picked/pasted, so send
 * only has to wait when the user beats the upload. */
interface PendingAttachment {
  id: string;
  name: string;
  size: number;
  status: "uploading" | "ready" | "error";
  /** Runtime path on the agent's machine, once uploaded. */
  path?: string;
  error?: string;
  /** Images: a local object URL for the chip's thumbnail (revoked when the
   * chip goes), plus the pixel size once the browser has decoded it. */
  previewUrl?: string;
  width?: number;
  height?: number;
}

const attachmentMaxBytes = 25 << 20;

/** A thumbnail source for image files; nothing for anything else. The chip
 * shows WHAT was attached, not just that something was. */
function attachmentPreviewUrl(file: File): string | undefined {
  return file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
}

function revokePreviews(list: PendingAttachment[]) {
  for (const a of list) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
}

/** A drag carrying files (as opposed to text or a link being dragged). */
function draggingFiles(dt: DataTransfer): boolean {
  return Array.from(dt.types).includes("Files");
}

function MessageInput({
  agentName,
  agentId,
  commands = [],
  onSend,
  onStop,
  streaming = false,
  questionPending = false,
  disabled = false,
  disabledReason,
  composerHandle,
  compact = false,
  onReadyAttachments,
  allowDictation = true,
  onModelSwitched,
  sessionKey,
  onStartCall,
  callReady = true,
  ghostReply,
  savedDraft,
  extras,
}: MessageInputProps) {
  const [text, setText] = useState("");
  // A phone has no Tab key, and its buttons above say the same thing.
  // Decided after mount, so the server render and the first paint agree.
  const [onPhone, setOnPhone] = useState(true);
  useEffect(() => setOnPhone(phoneBrowser()), []);
  const ghost = !onPhone && ghostReply && !text ? ghostReply : undefined;
  // A prompt link's note (lib/prompt-link.ts): hidden characters removed.
  const [promptLinkNote, setPromptLinkNote] = useState<{ agentId: string; text: string } | null>(null);
  // Arrow-key history: -1 is the live draft, 0 the most recent prompt. The
  // stash is whatever was typed when browsing began, restored on the way
  // back down. Draft and history live in localStorage per agent, so
  // leaving for another tab and returning finds the box as it was.
  const [historyIndex, setHistoryIndex] = useState(-1);
  const historyStash = useRef("");
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  // Mirror for the unmount cleanup: object URLs outlive React state.
  const attachmentsRef = useRef<PendingAttachment[]>([]);
  attachmentsRef.current = attachments;
  useEffect(() => () => revokePreviews(attachmentsRef.current), []);
  // Drag-and-drop onto the composer box. Depth-counted
  // because dragenter/dragleave fire for every child the pointer crosses.
  // The browser hands the files over only on DROP — during the hover
  // dataTransfer.files is empty by design — so the drop is what attaches.
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);
  // Escape closes the command menu until the input changes again.
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Keyboard shortcuts (lib/shortcuts.ts): Esc leaving the box, and the
  // keys the buttons' tooltips name.
  const shortcutsOn = useShortcutsOn();
  const attachHint = useShortcutHint("attach");
  const stopHint = useShortcutHint("stop");
  const attachIdRef = useRef(0);
  // The composer stays live mid-turn: a pending question routes what the
  // customer types as its answer, and anything else queues for the next turn
  // (useChatStream.send decides which). Only "no agent" locks it.
  const inputDisabled = disabled;

  const fitTextarea = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "22px";
    el.style.height = Math.min(el.scrollHeight, 140) + "px";
  };

  // Restore the agent's saved draft whenever the box mounts or the agent
  // changes; persist on every keystroke (below) rather than in an effect,
  // so the restore can never be overwritten by the empty initial state.
  const ownDraft = !!savedDraft;
  // Once something is typed, the box is ahead of any copy of it.
  const touched = useRef(false);
  const keepDraft = (next: string) => {
    if (savedDraft) savedDraft.onChange(next);
    else if (agentId) writeDraft(agentId, next);
  };
  useEffect(() => {
    if (savedDraft === undefined || touched.current) return;
    setText(savedDraft.text);
    requestAnimationFrame(fitTextarea);
    // Only what it holds matters, not who hands it over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedDraft?.text]);
  useEffect(() => {
    if (!agentId || ownDraft) return;
    // A prompt link's text waits for the first chat to open (lib/prompt-link.ts):
    // it becomes this agent's draft, never sent.
    const linked = !compact && isFeatureEnabled("promptLinks") ? takePendingPrompt() : null;
    let saved = readDraft(agentId);
    if (linked) {
      // An unsent draft stays; the link's text goes after it.
      const merged = draftWithPrompt(saved, linked.text);
      saved = merged.text;
      writeDraft(agentId, saved);
      setPromptLinkNote({ agentId, text: promptLinkNotice(linked, merged.afterDraft) });
    }
    setText(saved);
    setHistoryIndex(-1);
    requestAnimationFrame(fitTextarea);
  }, [agentId, compact, ownDraft]);

  // Dictation: a mic beside Send whose words stream into
  // the draft instead of a voice note, and the customer sends them like
  // typed text. It stays after the first take, so a message can be
  // dictated in several goes: each one is added after what is there. Never in the compact
  // (Speak) composer, which has no box to write into.
  const dictation = useDictation({
    agentId,
    enabled: allowDictation && !compact && isFeatureEnabled("dictation"),
    onText: (next) => {
      touched.current = true;
      setText(next);
      keepDraft(next);
      requestAnimationFrame(() => {
        fitTextarea();
        const el = textareaRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    },
    // A tidied take (Tidy up dictation) lands only on the draft the
    // mic left: never over anything typed or recalled since.
    currentText: () => textareaRef.current?.value ?? "",
  });

  const updateText = (next: string) => {
    // Typing takes the box back from dictation, keeping what it wrote, so
    // the two never fight over the draft.
    dictation.stop();
    touched.current = true;
    setText(next);
    keepDraft(next);
  };

  // After swapping the text in from history: refit the box and put the
  // caret at the end, once React has painted the new value.
  const settleAfterHistory = () => {
    requestAnimationFrame(() => {
      fitTextarea();
      const el = textareaRef.current;
      if (el) el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  const addFiles = useCallback(
    (files: Iterable<File>) => {
      if (!agentId) return;
      for (const file of files) {
        const id = `att-${++attachIdRef.current}`;
        // Pasted screenshots arrive as "image.png"; keep names distinct so
        // two pastes don't look identical in the chip row.
        const name =
          file.name && file.name !== "image.png"
            ? file.name
            : `pasted-${attachIdRef.current}.png`;
        const previewUrl = attachmentPreviewUrl(file);
        if (file.size > attachmentMaxBytes) {
          setAttachments((prev) => [
            ...prev,
            { id, name, size: file.size, status: "error", error: "over the 25MB limit", previewUrl },
          ]);
          continue;
        }
        setAttachments((prev) => [
          ...prev,
          { id, name, size: file.size, status: "uploading", previewUrl },
        ]);
        if (previewUrl) {
          // Pixel size next to the name, once decoded — cheap reassurance
          // that the right screenshot went in.
          const img = new Image();
          img.onload = () => {
            setAttachments((prev) =>
              prev.map((a) =>
                a.id === id ? { ...a, width: img.naturalWidth, height: img.naturalHeight } : a,
              ),
            );
          };
          img.src = previewUrl;
        }
        void uploadChatAttachment(agentId, new File([file], name, { type: file.type }))
          .then((up) => {
            setAttachments((prev) =>
              prev.map((a) =>
                a.id === id ? { ...a, status: "ready", path: up.path } : a,
              ),
            );
          })
          .catch((err) => {
            setAttachments((prev) =>
              prev.map((a) =>
                a.id === id
                  ? {
                      ...a,
                      status: "error",
                      error: apiErrorMessage(err, "upload failed"),
                    }
                  : a,
              ),
            );
          });
      }
    },
    [agentId],
  );

  const handlePaste = (e: React.ClipboardEvent<HTMLElement>) => {
    const files: File[] = [];
    for (const item of e.clipboardData.items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      addFiles(files);
    }
  };

  const readyAttachments = attachments.filter((a) => a.status === "ready");
  // Speak's voice layer takes ready attachments the way a typed send does;
  // uploads still in flight ask it to wait.
  useEffect(() => {
    if (!composerHandle) return;
    composerHandle.current = {
      takeAttachments: () => {
        const current = attachmentsRef.current;
        const uploading = current.some((a) => a.status === "uploading");
        const ready = current.filter((a) => a.status === "ready");
        if (uploading || ready.length === 0) return { markers: "", uploading };
        revokePreviews(current);
        setAttachments([]);
        return { markers: ready.map((a) => userAttachmentMarker(a.path ?? "")).join("\n"), uploading: false };
      },
      takeReady: () => {
        const ready = attachmentsRef.current.filter((a) => a.status === "ready");
        if (ready.length === 0) return "";
        revokePreviews(ready);
        setAttachments((prev) => prev.filter((a) => a.status !== "ready"));
        return ready.map((a) => userAttachmentMarker(a.path ?? "")).join("\n");
      },
    };
    return () => {
      composerHandle.current = null;
    };
  }, [composerHandle]);
  const uploading = attachments.some((a) => a.status === "uploading");
  // Fast voice holds the uploaded set on the server for the next turn; tell
  // it whenever the set changes (an upload lands, a chip is removed).
  const onReadyRef = useRef(onReadyAttachments);
  onReadyRef.current = onReadyAttachments;
  const readyKey = readyAttachments.map((a) => a.path ?? "").join("\n");
  useEffect(() => {
    onReadyRef.current?.(readyKey ? readyKey.split("\n") : []);
  }, [readyKey]);

  const menu = useMemo(
    () =>
      inputDisabled || menuDismissed ? [] : matchingCommands(text, commands),
    [text, commands, inputDisabled, menuDismissed],
  );
  const menuOpen = menu.length > 0;
  // Clamp instead of resetting state so the highlight survives list updates.
  const selected = Math.min(menuIndex, menu.length - 1);

  const handleSend = () => {
    // The last words may still be on their way into the box.
    if (dictation.active && dictation.settle) void dictation.settle().then(sendText);
    else sendText(text);
  };

  const sendText = (whole: string) => {
    const trimmed = whole.trim();
    if (inputDisabled || uploading) return;
    if (!trimmed && readyAttachments.length === 0) return;
    const markers = readyAttachments
      .map((a) => userAttachmentMarker(a.path ?? ""))
      .join("\n");
    const body = [trimmed, markers].filter(Boolean).join("\n\n");
    dictation.stop();
    touched.current = true;
    const sent = onSend?.(body);
    if (agentId) recordPrompt(agentId, trimmed);
    keepDraft("");
    setText("");
    setHistoryIndex(-1);
    setAttachments([]);
    Promise.resolve(sent).then(
      () => revokePreviews(attachments),
      () => {
        // It didn't go: the box gets it back, before anything typed since.
        const since = textareaRef.current?.value ?? "";
        const back = [trimmed, since].filter(Boolean).join("\n\n");
        setText(back);
        keepDraft(back);
        setAttachments((prev) => [...attachments, ...prev]);
        requestAnimationFrame(fitTextarea);
      },
    );
    setMenuIndex(0);
    if (textareaRef.current) {
      textareaRef.current.style.height = "22px";
      // On a phone, sending is the end of typing: drop the keyboard so the
      // reply has the screen. A tablet or a desk keeps the caret for the
      // next message.
      if (phoneBrowser()) textareaRef.current.blur();
    }
  };

  // Stop keeps the words and hands the box back, focused with the caret at
  // the end, to edit or send. Nothing is ever sent by itself.
  const stopDictating = () => {
    dictation.finish();
    textareaRef.current?.focus();
    settleAfterHistory();
  };
  // A phone puts its keyboard away while you talk, as the iPhone app does:
  // the words need no keys, and tapping the box brings it back. A tablet
  // or a desk keeps the caret in the box.
  const startDictating = () => {
    if (phoneBrowser()) textareaRef.current?.blur();
    dictation.start(text);
  };
  const boxEmpty = !text.trim() && attachments.length === 0;
  const showMic = dictation.supported;
  // The call takes Send's place beside the mic, as Grok's and ChatGPT's
  // voice buttons do: an empty box offers to talk, a written one to send.
  const showCall = Boolean(onStartCall) && boxEmpty && !dictation.active;
  // Send, unless the mic or the call already fills an empty box's slot.
  const showSend = !showCall && !(showMic && boxEmpty);

  // Completes the highlighted command into the input (ready for arguments).
  const applyCommand = (cmd: SlashCommand) => {
    updateText(`/${cmd.name} `);
    setMenuIndex(0);
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Mid-composition (Hindi, Japanese, Chinese input methods), Enter and
    // the arrows pick the IME's candidate: none of them are ours.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // ⌘+Enter (Ctrl+Enter) sends on every device, whatever the box holds:
    // on a phone, where plain Enter adds a line (below), a keyboard attached
    // to it still has a key that sends.
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      handleSend();
      return;
    }
    // Tab writes the greyed suggestion into the empty box, caret at the
    // end, ready to send or change. Without one Tab moves focus as usual.
    if (e.key === "Tab" && ghost && !menuOpen && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      setHistoryIndex(-1);
      updateText(ghost);
      settleAfterHistory();
      return;
    }
    if (menuOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMenuIndex((selected + 1) % menu.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMenuIndex((selected - 1 + menu.length) % menu.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuDismissed(true);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        applyCommand(menu[selected]);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        // Enter sends once the typed token is exactly the highlighted
        // command; before that it autocompletes (Discord-style).
        if (text.trim().toLowerCase() === `/${menu[selected].name.toLowerCase()}`) {
          handleSend();
        } else {
          applyCommand(menu[selected]);
        }
        return;
      }
    }
    // With shortcuts on, Esc with nothing to close leaves the box, so the
    // G-then-letter pages work from here (lib/shortcuts.ts). Dictation keeps
    // its own Esc (stop, keeping the words).
    if (e.key === "Escape" && !e.shiftKey && shortcutsOn && !dictation.active) {
      e.currentTarget.blur();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      // On a phone Enter is the keyboard's return key: it starts a new line
      // and the button sends, as in Messages and the Azaris apps. A tablet
      // or a desk sends with Enter; Shift+Enter breaks the line. The
      // command menu above keeps Enter everywhere.
      if (phoneBrowser()) return;
      e.preventDefault();
      handleSend();
      return;
    }
    // Shell-style history: Up on the first line (or an empty box) walks
    // back through sent prompts; Down on the last line walks forward and
    // finally returns the draft that was there. Modified arrows are left
    // to the browser.
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && agentId) {
      const el = e.currentTarget;
      const caret = el.selectionStart ?? text.length;
      const older = e.key === "ArrowUp";
      if (older ? !caretOnFirstLine(text, caret) : !(historyIndex >= 0 && caretOnLastLine(text, caret))) return;
      const step = stepHistory(readHistory(agentId), historyIndex, older ? "older" : "newer", historyStash.current);
      if (!step) return;
      e.preventDefault();
      if (historyIndex === -1) historyStash.current = text;
      setHistoryIndex(step.index);
      updateText(step.text);
      settleAfterHistory();
    }
  };

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    updateText(e.target.value);
    setHistoryIndex(-1);
    setMenuDismissed(false);
    const el = e.target;
    el.style.height = "22px";
    el.style.height = Math.min(el.scrollHeight, 140) + "px";
  };

  useEffect(() => {
    if (textareaRef.current) textareaRef.current.style.height = "22px";
  }, []);

  return (
    <div
      data-composer
      className={cn(
        "relative mx-auto w-full max-w-5xl",
        compact ? "px-2 pb-2" : "px-3 pb-3 md:pb-4",
      )}
    >
      {menuOpen && (
        <CommandMenu
          commands={menu}
          selected={selected}
          onHighlight={setMenuIndex}
          onPick={applyCommand}
        />
      )}
      <div
        onDragEnter={(e) => {
          if (!draggingFiles(e.dataTransfer)) return;
          e.preventDefault();
          dragDepth.current += 1;
          setDragOver(true);
        }}
        onDragOver={(e) => {
          if (!draggingFiles(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragOver(false);
        }}
        onDrop={(e) => {
          if (!draggingFiles(e.dataTransfer)) return;
          e.preventDefault();
          dragDepth.current = 0;
          setDragOver(false);
          addFiles(e.dataTransfer.files);
        }}
        onPaste={compact ? handlePaste : undefined}
        className={cn(
          "overflow-hidden rounded-xl border border-border bg-card/50 transition-all focus-within:border-primary/25",
          dragOver && "border-primary/60 bg-primary/5",
          disabled && "opacity-60",
        )}
      >
        {savedDraft?.note && text !== "" && (
          <PromptLinkNote text={savedDraft.note} onDismiss={() => savedDraft.onDismissNote?.()} />
        )}
        {promptLinkNote && promptLinkNote.agentId === agentId && promptLinkNote.text && text !== "" && (
          <PromptLinkNote text={promptLinkNote.text} onDismiss={() => setPromptLinkNote(null)} />
        )}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
            {attachments.map((a) => (
              <span
                key={a.id}
                title={a.status === "error" ? a.error : a.name}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[12px]",
                  a.status === "error"
                    ? "border-red-500/30 bg-red-500/10 text-red-400"
                    : "border-border bg-muted/40 text-muted-foreground",
                )}
              >
                {a.previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={a.previewUrl}
                    alt=""
                    className="size-5 shrink-0 rounded object-cover"
                  />
                ) : a.status === "uploading" ? (
                  <Loader2 className="size-3 shrink-0 animate-spin" />
                ) : (
                  <Paperclip className="size-3 shrink-0" />
                )}
                <span className="max-w-48 truncate">{a.name}</span>
                {a.width && a.height ? (
                  <span className="shrink-0 tabular-nums text-muted-foreground/60">
                    {a.width}×{a.height}
                  </span>
                ) : null}
                {a.previewUrl && a.status === "uploading" && (
                  <Loader2 className="size-3 shrink-0 animate-spin" />
                )}
                {/* The reason, inline: a tooltip alone left "why is it red"
                    unanswered. */}
                {a.status === "error" && a.error && (
                  <span className="max-w-64 truncate text-red-400/80">
                    · {a.error}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
                    setAttachments((prev) => prev.filter((x) => x.id !== a.id));
                  }}
                  className="ml-0.5 rounded p-0.5 transition-colors hover:bg-muted/60 hover:text-foreground"
                  title="Remove"
                  aria-label={`Remove ${a.name}`}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className={compact ? "flex items-center gap-2.5 px-2.5 py-2" : ""}>
        {!compact && (
        <div className="px-3 py-2.5">
          <textarea
            ref={textareaRef}
            data-composer
            rows={1}
            value={text}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            // The on-screen keyboard's key reads "return", not "send": on a
            // phone it adds a line and the button sends.
            enterKeyHint="enter"
            aria-label="Message"
            disabled={inputDisabled}
            placeholder={
              inputDisabled
                ? (disabledReason ?? `Waiting for ${agentName}...`)
                : questionPending
                  ? `Answer ${agentName}...`
                  : ghost
                    ? `${ghost}   Tab ⇥`
                  : streaming
                    ? `Message ${agentName}... (sends when it finishes)`
                    : `Message ${agentName}...`
            }
            // A lock's reason is the message, so it reads at full strength;
            // the box's own dimming already says the field is off.
            // 16px on phones: iOS Safari zooms the page into any focused
            // field smaller than that, and the shell never fits again.
            className={cn(
              "w-full resize-none wrap-break-word bg-transparent leading-normal text-foreground outline-none",
              inputDisabled && disabledReason
                ? "placeholder:text-muted-foreground"
                : ghost
                  ? "placeholder:text-muted-foreground/60"
                  : "placeholder:text-muted-foreground/35 disabled:opacity-50",
              compact ? "text-[14px] md:text-[13px]" : "text-[16px] md:text-[14px]",
            )}
            style={{ minHeight: "22px", maxHeight: "140px" }}
          />
        </div>
        )}

        <div className={cn(compact ? "contents" : "flex items-center justify-between px-2 py-1")}>
          <div className={cn("flex min-w-0 items-center gap-0", compact && "order-1")}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={inputDisabled || !agentId}
              onClick={() => fileInputRef.current?.click()}
              title={withHint("Attach files", attachHint)}
              aria-label="Attach files"
              data-shortcut="attach"
              className={cn(
                "flex items-center justify-center rounded-full bg-muted-foreground/10 text-muted-foreground transition-colors hover:bg-muted-foreground/20 hover:text-foreground disabled:opacity-50",
                compact ? "h-6 w-6" : "h-8 w-8",
              )}
            >
              <Plus className={compact ? "h-4 w-4" : "h-[18px] w-[18px]"} />
            </button>
            {!compact && agentId && isFeatureEnabled("modelPicker") && (
              <ModelPicker agentId={agentId} sessionKey={sessionKey} disabled={inputDisabled} onSwitched={onModelSwitched} />
            )}
            {!compact && agentId && sessionKey && isFeatureEnabled("modelPicker") && (
              <EffortPicker agentId={agentId} sessionKey={sessionKey} disabled={inputDisabled} />
            )}
            {!compact && extras}
            {!dictation.active && dictation.error ? (
              <span role="alert" className="ml-2 text-[12px] leading-snug text-red-400">
                {dictation.error}
              </span>
            ) : null}
          </div>

          {compact ? (
            <span className="order-2 min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
              {uploading
                ? "Uploading…"
                : readyAttachments.length > 0
                  ? `${readyAttachments.length} file${readyAttachments.length > 1 ? "s" : ""} will go with your next spoken turn`
                  : "Add a file for this conversation"}
            </span>
          ) : streaming ? (
            <div className={cn("flex items-center gap-1.5", compact && "order-3")}>
              {/* A queued turn can start mid-dictation: its Stop must not
                  take the only way to stop listening. */}
              {dictation.active && (
                <>
                  <DictationIndicator status={dictation.status} since={dictation.listeningSince} />
                  <DictationButton listening onClick={stopDictating} />
                </>
              )}
              {!dictation.active && dictation.tidying && <TidyingIndicator />}
              {/* Queue with the mouse too; Enter does the same. Muted, so
                  Stop stays the obvious button while a reply streams. */}
              {(text.trim() || readyAttachments.length > 0) && (
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={inputDisabled || uploading}
                  className="flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:opacity-25"
                  title={questionPending ? "Send your answer" : "Queue — sends when the current reply finishes"}
                >
                  <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.5} />
                  {questionPending ? "Answer" : "Queue"}
                </button>
              )}
              <button
                type="button"
                onClick={onStop}
                disabled={!onStop}
                className={cn(
                  "flex items-center justify-center rounded bg-foreground text-background transition-all hover:bg-foreground/85 disabled:opacity-25",
                  compact ? "h-6 w-6" : "h-7 w-7",
                )}
                title={withHint("Stop", stopHint)}
                aria-label="Stop"
                data-shortcut="stop"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            </div>
          ) : (
            // The dot and the clock sit with Stop, as on the iPhone and Mac.
            <div className={cn("flex items-center gap-2", compact && "order-3")}>
              {dictation.active && <DictationIndicator status={dictation.status} since={dictation.listeningSince} />}
              {!dictation.active && dictation.tidying && <TidyingIndicator />}
              {showMic && (
                <DictationButton
                  listening={dictation.active}
                  disabled={inputDisabled}
                  onClick={dictation.active ? stopDictating : startDictating}
                />
              )}
              {showCall && <CallButton disabled={inputDisabled || !callReady} onClick={() => onStartCall?.()} />}
              {showSend && (
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={
                    (!text.trim() && readyAttachments.length === 0) ||
                    inputDisabled ||
                    uploading
                  }
                  className={cn(
                    "flex items-center justify-center rounded-full bg-primary text-primary-foreground transition-all hover:bg-primary/90 disabled:opacity-25",
                    compact ? "h-6 w-6" : "h-7 w-7",
                  )}
                  title="Send"
                  aria-label="Send"
                >
                  <ArrowUp className={compact ? "h-3.5 w-3.5" : "h-4 w-4"} strokeWidth={2.5} />
                </button>
              )}
            </div>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A message's menu on a phone, as the apps have it: press and hold, and a
 * menu headed by when the message was written offers Copy, Share (the
 * system's share sheet, where the browser has one) and Select text, which
 * hands the message back to the browser's own selection until it is
 * dismissed. A link keeps the browser's own menu. Tablets and desks keep
 * everything native: selection, the link menu, right-click and the hover
 * row.
 */
function MessageMenu({
  text,
  at,
  className,
  children,
}: {
  text: string;
  at?: number;
  className?: string;
  children: React.ReactNode;
}) {
  // False while hydrating, so the server's markup matches.
  const phone = useSyncExternalStore(noSubscription, phoneBrowser, () => false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const press = useLongPress((x, y) => setMenuAt({ x, y }));
  const close = () => setMenuAt(null);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const onLink = (target: EventTarget) => target instanceof Element && target.closest("a") !== null;

  // Select text lasts until the selection is dismissed: collapsed, or moved
  // out of this message.
  useEffect(() => {
    if (!selecting) return;
    const onChange = () => {
      const sel = document.getSelection();
      const box = boxRef.current;
      const inside = sel && !sel.isCollapsed && box && sel.anchorNode && box.contains(sel.anchorNode);
      if (!inside) setSelecting(false);
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, [selecting]);

  if (!phone) return <div className={className}>{children}</div>;
  const holds = !selecting;
  return (
    <>
      <div
        ref={boxRef}
        onPointerDown={(e) => {
          // A link keeps the browser's menu (Copy Link, the preview).
          if (holds && !onLink(e.target)) press.handlers.onPointerDown(e);
        }}
        onPointerMove={press.handlers.onPointerMove}
        onPointerUp={press.handlers.onPointerUp}
        onPointerCancel={press.handlers.onPointerCancel}
        onContextMenu={(e) => {
          // Android's long-press fires contextmenu as well: outside a link,
          // and unless the text is being selected, the menu is this one.
          if (!holds || onLink(e.target)) return;
          e.preventDefault();
          setMenuAt({ x: e.clientX, y: e.clientY });
        }}
        onTouchEnd={(e) => {
          // The finger lifting after a hold is not a tap: no click under
          // it, and no mousedown to close the menu it just opened.
          if (press.held.current) e.preventDefault();
        }}
        onClickCapture={(e) => {
          if (!press.held.current) return;
          press.held.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}
        data-selecting={selecting || undefined}
        className={cn(
          // Holding opens this menu, not the browser's selection, except on
          // a link or once Select text has handed the text back.
          holds && "select-none [-webkit-touch-callout:none] [&_a]:select-text [&_a]:[-webkit-touch-callout:default]",
          className,
        )}
      >
        {children}
      </div>
      {/* On the page, not in the transcript: the transcript's top fade would
          mask it, and its taps would bubble through the hold's handlers. */}
      {menuAt &&
        createPortal(
          <MenuSurface at={menuAt} onClose={close} aria-label="Message">
            {at ? (
              <div className="px-2.5 pb-1 pt-1.5 text-[12px] text-muted-foreground/70">
                {transcriptTimeLabel(at)}
              </div>
            ) : null}
            <MenuItem
              icon={<Copy />}
              onSelect={() => {
                void copyText(text);
                close();
              }}
            >
              Copy
            </MenuItem>
            {canShare && (
              <MenuItem
                icon={<Share />}
                onSelect={() => {
                  close();
                  void navigator.share({ text }).catch(() => undefined);
                }}
              >
                Share
              </MenuItem>
            )}
            <MenuItem
              icon={<TextSelect />}
              onSelect={() => {
                // Selectable first (a browser won't select select-none
                // text), then the whole message, selected inside the tap,
                // for the owner to narrow with the browser's handles.
                flushSync(() => {
                  close();
                  setSelecting(true);
                });
                const box = boxRef.current;
                if (box) document.getSelection()?.selectAllChildren(box);
              }}
            >
              Select text
            </MenuItem>
          </MenuSurface>,
          document.body,
        )}
    </>
  );
}

/** The mic beside Send, and its Stop while listening: Send's size and
 * shape, muted when idle because typing stays the main way in. */
function DictationButton({
  listening,
  disabled = false,
  onClick,
}: {
  listening: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const label = listening ? "Stop dictating" : "Dictate a message";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      data-shortcut="dictate"
      className={cn(
        "flex h-7 w-7 items-center justify-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-25",
        listening
          ? "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/90"
          : "border-border text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground",
      )}
    >
      {listening ? <Square className="h-3 w-3 fill-current" /> : <Mic className="h-4 w-4" />}
    </button>
  );
}

/** Starts a call with the agent (speakCall): Speak, in the chat. A white
 * circle with a waveform, as Grok's voice button is, one size up from the dictation mic beside it so
 * the two never read as the same button. Its bars sway under the pointer. */
function CallButton({ disabled = false, onClick }: { disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label="Speak with your agent"
      title="Speak — talk it through out loud, the conversation fills in as you go"
      data-testid="call-button"
      data-shortcut="call"
      className="group flex h-8 w-8 items-center justify-center rounded-full bg-foreground text-background transition-colors hover:bg-foreground/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-25"
    >
      <WaveformIcon className="h-[18px] w-[18px]" />
    </button>
  );
}

// Five rounded bars, tallest in the middle; the sway is globals.css's
// call-wave (hover and keyboard focus only, and never with reduced motion).
const WAVE_BARS = [
  { x: 3.5, h: 6 },
  { x: 7.75, h: 12 },
  { x: 12, h: 18 },
  { x: 16.25, h: 12 },
  { x: 20.5, h: 6 },
];

function WaveformIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      {WAVE_BARS.map((bar, i) => (
        <rect
          key={bar.x}
          className="call-wave-bar"
          style={{ animationDelay: `${i * 110}ms` }}
          x={bar.x - 1.25}
          y={12 - bar.h / 2}
          width={2.5}
          height={bar.h}
          rx={1.25}
        />
      ))}
    </svg>
  );
}

/** The red dot and the clock while dictating; its own component so the
 * once-a-second tick re-renders only this. */
function DictationIndicator({ status, since }: { status: DictationStatus; since?: number }) {
  const listening = status === "listening";
  const seconds = useElapsedSeconds(since, listening);
  return (
    <span className="flex items-center gap-1.5 text-[12px] tabular-nums text-muted-foreground">
      <span
        aria-hidden
        className={cn(
          "size-2 rounded-full",
          listening ? "bg-destructive motion-safe:animate-pulse" : "bg-muted-foreground/40",
        )}
      />
      {/* The clock is for eyes; a screen reader hears the state once, not
          a number every second. */}
      <span aria-hidden>{listening ? formatDictationClock(seconds) : "Starting…"}</span>
      <span role="status" className="sr-only">
        {listening ? "Listening" : "Starting dictation"}
      </span>
    </span>
  );
}

/** Where the clock was, while a stopped take is tidied (Tidy up dictation).
 * The words as heard are already in the box: typing or sending keeps them. */
function TidyingIndicator() {
  return (
    <span role="status" className="text-[12px] text-muted-foreground motion-safe:animate-pulse">
      Tidying…
    </span>
  );
}

/** Popover listing slash commands above the composer while one is typed. */
function CommandMenu({
  commands,
  selected,
  onHighlight,
  onPick,
}: {
  commands: SlashCommand[];
  selected: number;
  onHighlight: (index: number) => void;
  onPick: (cmd: SlashCommand) => void;
}) {
  return (
    <div className="absolute bottom-full left-3 right-3 z-20 mb-2 overflow-hidden rounded-xl border border-border bg-popover shadow-xl md:left-6 md:right-6">
      <div className="border-b border-border/60 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/60">
        Commands
      </div>
      <div className="max-h-64 overflow-y-auto py-1">
        {commands.map((cmd, i) => (
          <button
            key={cmd.name}
            type="button"
            // mousedown (not click) so the textarea never loses focus.
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(cmd);
            }}
            onMouseEnter={() => onHighlight(i)}
            className={cn(
              "flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-[13px] transition-colors",
              i === selected ? "bg-muted/50" : undefined,
            )}
          >
            <span className="shrink-0 font-mono text-foreground">
              /{cmd.name}
            </span>
            {cmd.kind === "skill" && (
              <span className="shrink-0 rounded bg-emerald-500/10 px-1 py-px text-[10px] text-emerald-400 ring-1 ring-emerald-500/20">
                skill
              </span>
            )}
            <span className="truncate text-[12px] text-muted-foreground/70">
              {cmd.description}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
