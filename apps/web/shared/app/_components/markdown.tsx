"use client";

import { createContext, memo, useCallback, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import ReactMarkdown, { type Components } from "react-markdown";

import { cn } from "@/lib/utils";
import { appLink } from "@/lib/app-links";
import { linkAction } from "@/lib/reply-actions";
import { isFeatureEnabled, PROD_URL } from "@/lib/features";
import { repairPipeTables } from "@/lib/markdown-tables";
import { CopyButton } from "@/app/_components/copy-button";
import { LinkedPicture } from "@/app/_components/linked-picture";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";

import "highlight.js/styles/github-dark.css";

// Whether this markdown has a row of action buttons under it (a chat reply,
// chat-content.tsx). Only then may an action link give up its link: the
// Files view, a routine's transcript and other pages render the
// same component with no row, and a link there must stay a link.
const ActionsBelow = createContext(false);

// A link. One that points inside the app opens in place (an agent's link
// used to open a second tab); in a chat reply, one that stands for an
// action (a panel or a card, lib/reply-actions.ts) reads as plain words,
// its button in the row under the reply, and a bare address of one says
// nothing at all. Everything else is a link to another site, in a new tab.
// The owner's own chat bubbles link their bare addresses with it too.
export function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const actionsBelow = useContext(ActionsBelow);
  const link = appLink(href, typeof window === "undefined" ? PROD_URL : window.location.origin);
  if (actionsBelow && linkAction(link)) {
    return typeof children === "string" && /^https?:\/\//.test(children) ? null : <>{children}</>;
  }
  // A path on the agent's own computer goes nowhere from here.
  if (!link && !/^(https?:\/\/|mailto:|tel:)/i.test(href ?? "")) return <>{children}</>;
  if (!link) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        className="text-primary underline underline-offset-2 hover:text-primary/80"
      >
        {children}
      </a>
    );
  }
  return (
    <Link
      href={link.href}
      prefetch={false}
      className="text-primary underline underline-offset-2 hover:text-primary/80"
    >
      {children}
    </Link>
  );
}

// A footnote's number, or the arrow back from the note. Another reply can
// have a note 1 too, so look only in this text.
function NoteLink({ href, id, label, children }: { href: string; id?: string; label?: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      id={id}
      aria-label={label}
      className="text-primary hover:text-primary/80"
      onClick={(e) => {
        e.preventDefault();
        const wanted = decodeURIComponent(href.slice(1));
        const places = e.currentTarget.closest("[data-markdown]")?.querySelectorAll("[id]") ?? [];
        [...places].find((el) => el.id === wanted)?.scrollIntoView({ block: "center" });
      }}
    >
      {children}
    </a>
  );
}

// Tailwind-styled element overrides so markdown matches the chat surface
// instead of relying on a prose plugin we don't ship.
const components: Components = {
  p: ({ children }) => <p className="my-2.5 first:mt-0 last:mb-0">{children}</p>,
  a: ({ children, href, id, "aria-label": label }) =>
    href?.startsWith("#user-content-fn") ? (
      <NoteLink href={href} id={id} label={label}>{children}</NoteLink>
    ) : (
      <MarkdownLink href={href}>{children}</MarkdownLink>
    ),
  img: ({ src, alt }) => (
    <LinkedPicture key={String(src)} src={typeof src === "string" ? src : undefined} alt={alt} />
  ),
  // Lists: a little air between items, tighter for nested lists, and the
  // paragraph a list item may wrap its text in adds no extra margin.
  ul: ({ children }) => (
    <ul className="my-2.5 list-disc space-y-1 pl-5 marker:text-muted-foreground/70 [&_ol]:my-1 [&_ul]:my-1 [&_ul]:list-[circle]">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2.5 list-decimal space-y-1 pl-5 marker:text-muted-foreground/80 [&_ol]:my-1 [&_ul]:my-1">
      {children}
    </ol>
  ),
  li: ({ children, id }) => (
    <li id={id} className="pl-0.5 leading-relaxed [&>p]:my-0 [&>p+p]:mt-1.5">{children}</li>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,
  h1: ({ children }) => (
    <h1 className="mt-4 mb-2 text-[17px] font-semibold tracking-tight first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-4 mb-1.5 text-[16px] font-semibold tracking-tight first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-3 mb-1 text-[15px] font-semibold first:mt-0">{children}</h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-2.5 mb-1 text-[14px] font-semibold first:mt-0">{children}</h4>
  ),
  // remark-gfm task lists render a disabled checkbox per item.
  input: ({ checked, type }) =>
    type === "checkbox" ? (
      <input
        type="checkbox"
        checked={Boolean(checked)}
        readOnly
        aria-label={checked ? "Done" : "Not done"}
        className="mr-1.5 size-3.5 translate-y-px accent-primary"
      />
    ) : null,
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-2 border-border pl-3 text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3 border-border" />,
  code: ({ className, children, ...props }) => {
    const isBlock = /\blanguage-/.test(className ?? "");
    if (isBlock) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className="rounded bg-muted/60 px-1 py-0.5 font-mono text-[12.5px] text-foreground"
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  // Tables: one rounded frame around the whole thing, a shaded header row,
  // hairlines between rows only; wide tables scroll inside the frame.
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-[13px]">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-muted/40">{children}</thead>,
  tr: ({ children }) => (
    <tr className="border-b border-border last:border-b-0">{children}</tr>
  ),
  th: ({ children }) => (
    <th className="px-3 py-1.5 text-left font-semibold text-foreground">{children}</th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-1.5 align-top text-foreground/90">{children}</td>
  ),
};

// chatMarkdownV2: headings sized relative to the message text
// (the fixed h3 matched 15px chat text, so ### headings barely stood out),
// roomier list items for bold-label bullets, table text a size up with
// aligned digits.
const componentsV2: Components = {
  ...components,
  ul: ({ children }) => (
    <ul className="my-3 list-disc space-y-1.5 pl-5 marker:text-muted-foreground/70 [&_ol]:my-1 [&_ul]:my-1 [&_ul]:list-[circle]">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-3 list-decimal space-y-1.5 pl-5 marker:text-muted-foreground/80 [&_ol]:my-1 [&_ul]:my-1">
      {children}
    </ol>
  ),
  h1: ({ children }) => (
    <h1 className="mt-6 mb-2.5 text-[1.3em] leading-snug font-semibold tracking-tight first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-5 mb-2 text-[1.18em] leading-snug font-semibold tracking-tight first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-5 mb-1.5 text-[1.07em] leading-snug font-semibold first:mt-0">{children}</h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-4 mb-1 text-[1em] font-semibold first:mt-0">{children}</h4>
  ),
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-[14px] tabular-nums">{children}</table>
    </div>
  ),
};

// A fenced block with its own copy button. The text is read from the DOM
// at press time, so it is exactly what the customer sees regardless of
// how the highlighter split it into spans. The button shows on hover and
// focus, and always where hover does not exist.
function CodeBlock({ children }: { children?: React.ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const getText = useCallback(() => (ref.current?.textContent ?? "").replace(/\n$/, ""), []);
  return (
    <div className="group/code relative my-2">
      <pre
        ref={ref}
        className="overflow-x-auto rounded-lg border border-border bg-[#0b0f17] p-3 pr-10 text-[12.5px] leading-relaxed [&>code]:bg-transparent [&>code]:p-0"
      >
        {children}
      </pre>
      <CopyButton
        iconOnly
        label="Copy code"
        getText={getText}
        className="absolute top-1.5 right-1.5 bg-[#0b0f17]/80 opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
      />
    </div>
  );
}

// Syntax highlighting (rehype-highlight with highlight.js's common grammars,
// about 90 KB gzipped) loads the first time a text has a fenced code block,
// instead of with every chat page. The block shows plain
// for that moment, then highlighted; every later one is highlighted at once.
type HighlightPlugin = typeof import("rehype-highlight").default;
let highlightPlugin: HighlightPlugin | null = null;
let highlightLoading: Promise<void> | null = null;
const highlightListeners = new Set<() => void>();

function loadHighlight() {
  highlightLoading ??= import("rehype-highlight")
    .then((m) => {
      highlightPlugin = m.default;
      highlightListeners.forEach((notify) => notify());
    })
    .catch(() => {
      // Offline or a failed chunk: code stays plain, and the next block tries again.
      highlightLoading = null;
    });
}

function subscribeHighlight(onChange: () => void) {
  highlightListeners.add(onChange);
  return () => highlightListeners.delete(onChange);
}

const FENCE = /```|~~~/;

function useHighlight(text: string): HighlightPlugin | null {
  const plugin = useSyncExternalStore(subscribeHighlight, () => highlightPlugin, () => null);
  const needed = FENCE.test(text);
  useEffect(() => {
    if (needed && !plugin) loadHighlight();
  }, [needed, plugin]);
  return needed ? plugin : null;
}

function MarkdownImpl({
  children,
  className,
  actionsBelow = false,
}: {
  children: string;
  /** Overrides on the wrapper — e.g. the chat passes a larger text size. */
  className?: string;
  /** A row of action buttons sits under this text (a chat reply): action
   * links read as plain words, the row says them. */
  actionsBelow?: boolean;
}) {
  const v2 = isFeatureEnabled("chatMarkdownV2");
  const highlight = useHighlight(children);
  return (
    <ActionsBelow.Provider value={actionsBelow}>
    <div data-markdown className={cn("text-[14px] leading-relaxed wrap-break-word", className)}>
      {/* remarkBreaks: agents separate lines with single \n, which standard
          markdown collapses into one paragraph (soft break = space). Render
          them as <br> like every chat UI. Code blocks/tables are unaffected. */}
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={highlight ? [highlight] : []}
        components={v2 ? componentsV2 : components}
      >
        {v2 ? repairPipeTables(children) : children}
      </ReactMarkdown>
    </div>
    </ActionsBelow.Provider>
  );
}

// Memoized: streaming re-renders the same growing string frequently.
export const Markdown = memo(MarkdownImpl);
