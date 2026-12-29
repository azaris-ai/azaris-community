"use client";

import { type CSSProperties, type ReactNode } from "react";

// Shared responsive workspace shell for Azaris Community and the hosted app.
// Owns the fixed-viewport flex container, responsive pane structure and
// visibility (< 768px single-pane flow vs >= 768px multi-pane layout), compact
// desktop rail sizing, docked side-panel row, and fullscreen takeover hiding
// (keeping the workspace tree mounted underneath so live chat state and docked
// panels survive account/cockpit detours). Its layout rules live in
// @azaris/ui/shell.css. Callers own routing, data, overlays, and inner styling.

/** Which pane is active on narrow viewports (< 768px). Desktop (>= 768px)
 * shows the sidebars and workspace pane side by side regardless of this value. */
export type WorkspaceMobilePane = "agents" | "chats" | "workspace";

/** A sidebar pane rendered as a semantic `<aside>` landmark directly inside the
 * shell container, with shared responsive visibility and desktop widths. */
export type WorkspaceSidebarPane = {
  /** Content rendered inside the `<aside>`. */
  content: ReactNode;
  /** Accessible landmark name (`aria-label`). */
  label?: string;
  /** Additional classes applied to the `<aside>` element. */
  className?: string;
};

export type WorkspaceShellProps = {
  /** Which pane is active below 768px. Defaults to `"workspace"`. */
  mobilePane?: WorkspaceMobilePane;
  /** Compact desktop rail layout (narrower agents/chats columns at >= 768px). */
  compact?: boolean;
  /** Optional explicit viewport height in pixels (e.g. `visualViewport.height`
   * while an on-screen mobile keyboard is open). */
  viewportHeight?: number | null;
  /** Fullscreen takeover (account settings, immersive Speak cockpit, etc.).
   * While present, the shell container stays mounted underneath with `hidden`
   * so live chat state, scroll positions, and docked panels survive the detour. */
  takeover?: ReactNode;
  /** Whether the takeover renders inside a shared `.az-shell-takeover` viewport
   * wrapper (default `true`). Pass `false` when the caller's takeover node owns
   * its own fullscreen viewport container (e.g. AccountPageFrame). */
  wrapTakeover?: boolean;
  /** Additional class names for the `.az-shell-takeover` wrapper (when wrapped). */
  takeoverClassName?: string;
  /** Dedicated mobile-only navigation screen (shown below 768px when
   * `mobilePane !== "workspace"`, hidden at >= 768px). */
  mobileNav?: ReactNode;
  /** Structured left agents `<aside>` pane (desktop column + mobile screen). */
  agents?: WorkspaceSidebarPane;
  /** Structured secondary chats `<aside>` pane (desktop column + mobile screen). */
  chats?: WorkspaceSidebarPane;
  /** Custom desktop sidebar slot rendered directly inside the shell container
   * (for callers that manage their own multi-layout desktop sidebar chrome). */
  sidebar?: ReactNode;
  /** Workspace pane header slot (top navigation / mobile back bar). */
  header?: ReactNode;
  /** Optional alert banners rendered between `header` and the main body row. */
  banners?: ReactNode;
  /** Main workspace content rendered inside `<main>`. */
  children?: ReactNode;
  /** Overflow behavior of `<main>`. Defaults to `"hidden"` (inner scrollers);
   * use `"auto"` when `<main>` itself scrolls its content. */
  mainScroll?: "hidden" | "auto";
  /** Optional docked side panel beside `<main>` (e.g. live browser panel). */
  sidePanel?: ReactNode;
  /** Optional bottom bar below the body row (e.g. mobile workspace tabs). */
  footer?: ReactNode;
  /** Modals, dialogs, keyboard shortcuts, and other shell-scoped overlays. */
  overlays?: ReactNode;
  /** Additional class names on the root `.az-shell` container. */
  className?: string;
  /** Additional class names on the `.az-shell-pane` container. */
  paneClassName?: string;
  /** Additional class names on the `.az-shell-body` row container. */
  bodyClassName?: string;
  /** Additional class names on the `<main>` element. */
  mainClassName?: string;
  /** Accessible label for `<main>`, if needed. */
  mainLabel?: string;
};

function join(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function WorkspaceShell({
  mobilePane = "workspace",
  compact = false,
  viewportHeight,
  takeover,
  wrapTakeover = true,
  takeoverClassName,
  mobileNav,
  agents,
  chats,
  sidebar,
  header,
  banners,
  children,
  mainScroll = "hidden",
  sidePanel,
  footer,
  overlays,
  className,
  paneClassName,
  bodyClassName,
  mainClassName,
  mainLabel,
}: WorkspaceShellProps) {
  const hasTakeover = takeover !== undefined && takeover !== null && takeover !== false;
  const hasMobileNav = mobileNav !== undefined && mobileNav !== null && mobileNav !== false;
  const viewportStyle: CSSProperties | undefined =
    typeof viewportHeight === "number" && viewportHeight > 0
      ? { height: viewportHeight }
      : undefined;

  return (
    <>
      {hasTakeover &&
        (wrapTakeover ? (
          <div
            className={join("az-shell-takeover", takeoverClassName)}
            style={viewportStyle}
          >
            {takeover}
          </div>
        ) : (
          takeover
        ))}
      <div
        className={join("az-shell", className)}
        data-mobile-pane={mobilePane}
        data-compact={compact ? "true" : undefined}
        hidden={hasTakeover || undefined}
        style={viewportStyle}
      >
        {hasMobileNav && <div className="az-shell-mobile-nav">{mobileNav}</div>}
        {agents && (
          <aside
            className={join("az-shell-agents", agents.className)}
            aria-label={agents.label}
          >
            {agents.content}
          </aside>
        )}
        {chats && (
          <aside
            className={join("az-shell-chats", chats.className)}
            aria-label={chats.label}
          >
            {chats.content}
          </aside>
        )}
        {sidebar}
        <div className={join("az-shell-pane", paneClassName)}>
          {header}
          {banners}
          <div className={join("az-shell-body", bodyClassName)}>
            <main
              className={join("az-shell-main", mainClassName)}
              data-scroll={mainScroll}
              aria-label={mainLabel}
            >
              {children}
            </main>
            {sidePanel}
          </div>
          {footer}
        </div>
        {overlays}
      </div>
    </>
  );
}
