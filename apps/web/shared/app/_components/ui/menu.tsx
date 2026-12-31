"use client";

import * as React from "react";

import { cn } from "@/lib/utils";
import { Overlay, OverlaysOnBody } from "./overlay-host";

// Anchored popover menu, in the house style of the hand-rolled flyouts
// (agent-dropdown, the sidebar Advanced flyout): a bg-card sheet with a
// border, closed by clicking outside or pressing Escape. Unlike those, the
// surface is `position: fixed` and measured against an anchor rect, so it can
// open from rows inside an overflow-y-auto container (the agent list) without
// being clipped. Scroll/resize close the menu rather than repositioning it.

type Side = "top" | "bottom" | "right";
type Align = "start" | "end";

type Point = { x: number; y: number };

const VIEWPORT_MARGIN = 8;

function surfacePosition(
  anchor: DOMRect,
  size: { width: number; height: number },
  side: Side,
  align: Align,
): Point {
  let x: number;
  let y: number;
  if (side === "right") {
    x = anchor.right + 8;
    y = align === "end" ? anchor.bottom - size.height : anchor.top;
  } else {
    x = align === "end" ? anchor.right - size.width : anchor.left;
    y = side === "top" ? anchor.top - size.height - 6 : anchor.bottom + 6;
  }
  return clampToViewport({ x, y }, size);
}

function clampToViewport(
  point: Point,
  size: { width: number; height: number },
): Point {
  const maxX = window.innerWidth - size.width - VIEWPORT_MARGIN;
  const maxY = window.innerHeight - size.height - VIEWPORT_MARGIN;
  return {
    x: Math.min(Math.max(point.x, VIEWPORT_MARGIN), Math.max(maxX, VIEWPORT_MARGIN)),
    y: Math.min(Math.max(point.y, VIEWPORT_MARGIN), Math.max(maxY, VIEWPORT_MARGIN)),
  };
}

// Stack of open surfaces so Escape only closes the topmost one (a kebab menu
// inside the History popover must not take the popover down with it).
const openSurfaces: object[] = [];

interface MenuSurfaceProps {
  /** Viewport point to anchor at (already side/align-resolved for anchors). */
  at?: Point;
  /** Anchor element rect — used with side/align when `at` is not given. */
  anchorRect?: DOMRect;
  /**
   * The trigger element. Mousedowns on it don't close the menu (its own
   * onClick toggle is the closer — without this exclusion the document
   * handler closes on mousedown and the click reopens, so the trigger could
   * never dismiss its menu), and scrolls close the menu only when they can
   * actually move this element.
   */
  anchorEl?: HTMLElement | null;
  side?: Side;
  align?: Align;
  onClose: () => void;
  className?: string;
  children: React.ReactNode;
  /** "listbox" for a select-style picker, "dialog" for a small card of
   * text and buttons (the trial popover); the default is a command menu. */
  role?: "menu" | "listbox" | "dialog";
  id?: string;
  "aria-label"?: string;
  /** Size the surface to its anchor, the way a select's list sits under its trigger. */
  matchAnchorWidth?: boolean;
}

/**
 * The positioned card itself. Renders invisibly for one frame to measure its
 * own size, then places itself clamped to the viewport.
 */
function MenuSurface({
  at,
  anchorRect,
  anchorEl,
  side = "bottom",
  align = "start",
  onClose,
  className,
  children,
  role = "menu",
  id,
  "aria-label": ariaLabel,
  matchAnchorWidth = false,
}: MenuSurfaceProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [point, setPoint] = React.useState<Point | null>(null);

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    if (at) {
      setPoint(clampToViewport(at, size));
    } else if (anchorRect) {
      setPoint(surfacePosition(anchorRect, size, side, align));
    }
  }, [at, anchorRect, side, align]);

  // Latest-ref the callbacks so the listener effect is mount-only: if it
  // re-ran per render (onClose is usually an inline arrow), nested surfaces
  // would re-push their stack tokens child-before-parent on shared re-renders
  // and scramble the Escape ordering.
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  const anchorElRef = React.useRef<HTMLElement | null>(anchorEl ?? null);
  anchorElRef.current = anchorEl ?? null;

  React.useEffect(() => {
    const token = {};
    openSurfaces.push(token);
    function handleMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      if (ref.current && ref.current.contains(target)) return;
      // The trigger toggles the menu itself; closing here too would make the
      // subsequent click reopen it.
      const anchor = anchorElRef.current;
      if (anchor && anchor.contains(target)) return;
      onCloseRef.current();
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // Only the topmost surface responds, so nested menus unwind one at a
      // time.
      if (openSurfaces[openSurfaces.length - 1] === token) onCloseRef.current();
    }
    // Capture-phase scroll catches scrolls inside nested containers (the
    // fixed-position surface would visually detach from its anchor). Two
    // deliberate exceptions: the surface's own scrollable list, and scroll
    // containers that don't contain the anchor — those can't move the anchor,
    // and closing on them would let unrelated programmatic scrolls (the chat
    // transcript's streaming autoscroll) dismiss every open menu.
    const handleScroll = (e: Event) => {
      const target = e.target;
      if (ref.current && target instanceof Node && ref.current.contains(target)) {
        return;
      }
      const anchor = anchorElRef.current;
      if (
        anchor &&
        target instanceof Node &&
        !(target instanceof Document) &&
        !target.contains(anchor)
      ) {
        return;
      }
      onCloseRef.current();
    };
    const close = () => onCloseRef.current();
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", close);
    return () => {
      const i = openSurfaces.indexOf(token);
      if (i !== -1) openSurfaces.splice(i, 1);
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", close);
    };
  }, []);

  // Drawn on the body, the items don't follow the trigger for the Tab key. So
  // there a menu takes the focus as it opens, the arrows move through it, and
  // the trigger gets the focus back when it is dismissed. Not when an item is
  // chosen: that may open a dialog.
  const takesFocus = React.useContext(OverlaysOnBody) && role === "menu";
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])];
  React.useLayoutEffect(() => {
    if (!takesFocus) return;
    // Without scrolling, which would close it.
    items()[0]?.focus({ preventScroll: true });
  }, [takesFocus]);
  function moveFocus(e: React.KeyboardEvent) {
    if (e.key === "Tab" || e.key === "Escape") {
      anchorElRef.current?.focus({ preventScroll: true });
      // The document hears Escape and closes the topmost one.
      if (e.key === "Escape") return;
      e.preventDefault();
      onClose();
      return;
    }
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined || all.length === 0) return;
    e.preventDefault();
    all[(to + all.length) % all.length].focus({ preventScroll: true });
  }

  return (
    <Overlay>
      <div
        ref={ref}
        onKeyDown={takesFocus ? moveFocus : undefined}
        role={role}
        id={id}
        aria-label={ariaLabel}
        style={{
          position: "fixed",
          left: point?.x ?? 0,
          top: point?.y ?? 0,
          // Not visibility: a hidden field can't take the focus as it opens.
          opacity: point ? undefined : 0,
          width: matchAnchorWidth && anchorRect ? anchorRect.width : undefined,
        }}
        className={cn(
          "tw z-50 min-w-44 rounded-xl border border-border bg-card p-1.5 shadow-xl shadow-black/20",
          className,
        )}
      >
        {children}
      </div>
    </Overlay>
  );
}

interface MenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Element the menu opens from (the trigger button, a row, …). */
  anchorRef: React.RefObject<HTMLElement | null>;
  side?: Side;
  align?: Align;
  className?: string;
  children: React.ReactNode;
  role?: MenuSurfaceProps["role"];
  id?: string;
  "aria-label"?: string;
  matchAnchorWidth?: boolean;
}

/** Controlled anchored menu: `<Menu open anchorRef={btnRef}>…</Menu>`. */
function Menu({
  open,
  onOpenChange,
  anchorRef,
  side,
  align,
  className,
  children,
  role,
  id,
  "aria-label": ariaLabel,
  matchAnchorWidth,
}: MenuProps) {
  const [rect, setRect] = React.useState<DOMRect | null>(null);

  React.useLayoutEffect(() => {
    if (open && anchorRef.current) {
      setRect(anchorRef.current.getBoundingClientRect());
    } else {
      setRect(null);
    }
  }, [open, anchorRef]);

  if (!open || !rect) return null;
  return (
    <MenuSurface
      anchorRect={rect}
      anchorEl={anchorRef.current}
      side={side}
      align={align}
      onClose={() => onOpenChange(false)}
      className={className}
      role={role}
      id={id}
      aria-label={ariaLabel}
      matchAnchorWidth={matchAnchorWidth}
    >
      {children}
    </MenuSurface>
  );
}

interface MenuItemProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: React.ReactNode;
  destructive?: boolean;
  onSelect?: () => void;
}

function MenuItem({
  icon,
  destructive = false,
  onSelect,
  className,
  children,
  ...props
}: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium transition-colors",
        destructive
          ? "text-red-400 hover:bg-red-500/10"
          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
        className,
      )}
      {...props}
    >
      {icon && <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

function MenuLabel({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("px-2.5 py-1.5", className)}>
      <span className="text-[10px] font-medium uppercase tracking-[0.15em] text-muted-foreground/60">
        {children}
      </span>
    </div>
  );
}

function MenuSeparator({ className }: { className?: string }) {
  return <div className={cn("mx-1 my-1 border-t border-border", className)} />;
}

/**
 * Right-click support: spread `props` onto the target element and render a
 * `<MenuSurface at={position} …>` while `open` is true.
 *
 *   const ctx = useContextMenu();
 *   <div {...ctx.props}>…</div>
 *   {ctx.open && <MenuSurface at={ctx.position} onClose={ctx.close}>…</MenuSurface>}
 */
function useContextMenu() {
  const [position, setPosition] = React.useState<Point | null>(null);

  const onContextMenu = React.useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setPosition({ x: e.clientX, y: e.clientY });
  }, []);

  /** For a press and hold, which raises no contextmenu on an iPhone. */
  const openAt = React.useCallback((x: number, y: number) => setPosition({ x, y }), []);

  const close = React.useCallback(() => setPosition(null), []);

  return {
    props: { onContextMenu },
    openAt,
    open: position !== null,
    position: position ?? { x: 0, y: 0 },
    close,
  };
}

/** Press and hold: iPhone and iPad Safari fire no contextmenu, so a held
 * touch opens the element's menu itself. A drift of more than a few pixels
 * is a scroll, not a hold; the tap that ends a hold should not also act
 * (check `held` in the click handler). */
function useLongPress(onHold: (x: number, y: number) => void) {
  const timer = React.useRef<number | null>(null);
  const origin = React.useRef<{ x: number; y: number } | null>(null);
  const held = React.useRef(false);
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  };
  return {
    held,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        if (e.pointerType === "mouse") return;
        held.current = false;
        cancel();
        const { clientX: x, clientY: y } = e;
        origin.current = { x, y };
        timer.current = window.setTimeout(() => {
          held.current = true;
          timer.current = null;
          onHold(x, y);
        }, 450);
      },
      onPointerMove: (e: React.PointerEvent) => {
        const o = origin.current;
        if (o && Math.hypot(e.clientX - o.x, e.clientY - o.y) > 8) cancel();
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
    },
  };
}

export { Menu, MenuSurface, MenuItem, MenuLabel, MenuSeparator, useContextMenu, useLongPress };
