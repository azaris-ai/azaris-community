"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

// Workspace navigation shared by the Community app and the hosted product:
// the desktop header's page tabs with their ⋯ overflow menu, a menu button,
// and the phone's row of page chips.
//
// The package draws structure, selection, keyboard and pointer behaviour
// only. It holds no routes, page catalog, icons, analytics or storage:
// callers pass display values (labels, icon nodes, signal badges), decide
// what is selected, render links through `renderLink` (a Next.js <Link>, a
// router button, a plain <a>), and own what a pick or a right-click does.
// Styling is the caller's: every element takes a class from `classNames`.

/** One page or action in a strip, chip row or menu. */
export type NavItem<Id extends string = string> = {
  id: Id;
  label: string;
  /** Drawn before the label (an icon element sized by the caller). */
  icon?: ReactNode;
  /** A link target. Without one the item is a button. */
  href?: string;
  /** Tooltip. */
  title?: string;
  /** Accessible name when it should differ from the visible text. */
  ariaLabel?: string;
  /** Drawn after the label: a count badge or a dot. */
  signal?: ReactNode;
  /** Set when choosing the item opens a dialog instead of navigating. */
  hasPopup?: "dialog" | "menu";
  disabled?: boolean;
  /** Runs instead of the strip's `onSelect` for this item (a menu action
   * such as a theme switch). */
  onSelect?: () => void;
};

/** What a link renderer receives; spread it onto the anchor. */
export type NavLinkProps<Id extends string = string> = {
  item: NavItem<Id>;
  href: string;
  className?: string;
  title?: string;
  "aria-label"?: string;
  "aria-current"?: "page";
  "data-nav-item": "";
  onClick: (event: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void;
  onFocus?: (event: FocusEvent<HTMLElement>) => void;
  onPointerEnter?: () => void;
  children: ReactNode;
};

export type RenderNavLink<Id extends string = string> = (
  props: NavLinkProps<Id>,
) => ReactNode;

const defaultLink = <Id extends string>({ item: _item, ...props }: NavLinkProps<Id>) => (
  <a {...props} />
);

const cx = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(" ") || undefined;

/** A class, or one chosen by whether the element is selected (for utility
 * classes that must not both apply, e.g. two text colours). */
export type ActiveClass = string | ((active: boolean) => string | undefined);

const pick = (value: ActiveClass | undefined, active: boolean) =>
  typeof value === "function" ? value(active) : value;

/** Where a selection came from, for routing and analytics. */
export type NavSource = "bar" | "menu" | "chip";

type ItemHandlers<Id extends string> = {
  activeId?: Id | null;
  onSelect?: (item: NavItem<Id>, source: NavSource) => void;
  /** Hover or focus: the moment to prefetch the item's page. */
  onItemIntent?: (item: NavItem<Id>) => void;
  renderLink?: RenderNavLink<Id>;
};

// ── Roving focus ─────────────────────────────────────────────────────────

const ITEM = "[data-nav-item]";

/** Left/Right (and Home/End) move focus along a row of items. Every item
 * stays in the Tab order too, so nothing changes for Tab users. */
function onRowKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(event.key) || event.altKey || event.metaKey || event.ctrlKey) return;
  const row = event.currentTarget;
  const items = [...row.querySelectorAll<HTMLElement>(ITEM)].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.closest('[role="menu"]') === null,
  );
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0 || items.length === 0) return;
  event.preventDefault();
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : (at + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
  items[next].focus();
}

// ── Item ─────────────────────────────────────────────────────────────────

function NavEntry<Id extends string>({
  item,
  active,
  className,
  source,
  onSelect,
  onItemIntent,
  onContextMenu,
  renderLink = defaultLink,
}: {
  item: NavItem<Id>;
  active: boolean;
  className?: string;
  source: NavSource;
  onContextMenu?: (item: NavItem<Id>, el: HTMLElement, event: ReactMouseEvent<HTMLElement>) => void;
} & Omit<ItemHandlers<Id>, "activeId">) {
  const select = () => (item.onSelect ? item.onSelect() : onSelect?.(item, source));
  const intent = onItemIntent ? () => onItemIntent(item) : undefined;
  const content = (
    <>
      {item.icon}
      {item.label}
      {item.signal}
    </>
  );
  const common = {
    className,
    title: item.title,
    "aria-label": item.ariaLabel,
    "aria-current": active ? ("page" as const) : undefined,
    "data-nav-item": "" as const,
    onContextMenu: onContextMenu
      ? (e: ReactMouseEvent<HTMLElement>) => onContextMenu(item, e.currentTarget, e)
      : undefined,
    onFocus: intent,
    onPointerEnter: intent,
  };
  if (item.href !== undefined && !item.onSelect) {
    return (
      <Fragment>
        {renderLink({ ...common, item, href: item.href, onClick: select, children: content })}
      </Fragment>
    );
  }
  return (
    <button
      type="button"
      {...common}
      aria-haspopup={item.hasPopup}
      disabled={item.disabled}
      onClick={select}
    >
      {content}
    </button>
  );
}

// ── Tab strip scrolling ──────────────────────────────────────────────────

const FADE = "24px";

/** The tab strip is the part of a header that gives when the window
 * narrows: it scrolls sideways, fades just the edges with tabs hidden past
 * them, turns a mouse wheel's vertical scroll into a sideways one, and
 * brings the selected item into view when `currentKey` changes. */
export function useTabStripScroll<T extends HTMLElement = HTMLElement>(currentKey: unknown) {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft > 1;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A native listener: React's wheel handler is passive and could not
    // keep the page from scrolling too.
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("wheel", wheel, { passive: false });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(el);
    update();
    return () => {
      el.removeEventListener("scroll", update);
      el.removeEventListener("wheel", wheel);
      observer?.disconnect();
    };
  }, [update]);

  useEffect(() => {
    const el = ref.current;
    const current = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !current) return;
    // The strip is position: relative, so offsetLeft is in its own
    // (scroll-independent) coordinates.
    const left = current.offsetLeft;
    const right = left + current.offsetWidth;
    if (left < el.scrollLeft) el.scrollTo?.({ left, behavior: "smooth" });
    else if (right > el.scrollLeft + el.clientWidth) {
      el.scrollTo?.({ left: right - el.clientWidth, behavior: "smooth" });
    }
  }, [currentKey]);

  const mask =
    edges.start || edges.end
      ? `linear-gradient(to right, ${edges.start ? "transparent" : "#000"}, #000 ${FADE}, #000 calc(100% - ${FADE}), ${edges.end ? "transparent" : "#000"})`
      : undefined;

  return {
    ref,
    edges,
    update,
    fadeStyle: mask ? ({ maskImage: mask, WebkitMaskImage: mask } as CSSProperties) : undefined,
  };
}

// ── Menu ─────────────────────────────────────────────────────────────────

const MARGIN = 8;

export type WorkspaceMenuProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The trigger. Presses on it are left to its own toggle, focus returns
   * to it on Escape, and the menu is placed against it. */
  anchorRef: RefObject<HTMLElement | null>;
  side?: "bottom" | "top";
  align?: "start" | "end";
  /** Accessible name of the menu. */
  label?: string;
  className?: string;
  /** Which item takes focus on open: the first (default), the last, or none. */
  initialFocus?: "first" | "last" | "none";
  /** True while a surface nested inside the menu is open (a right-click
   * menu on an item): Escape and outside presses are left to it. */
  nestedOpen?: boolean;
  children: ReactNode;
};

const menuItems = (menu: HTMLElement) =>
  [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(
    (el) => el.closest('[role="menu"]') === menu && !(el as HTMLButtonElement).disabled,
  );

/** An anchored menu. It is `position: fixed`, so it can open from inside a
 * scrolling or masked strip without being clipped (render it outside any
 * mask: a mask clips fixed descendants too). It closes on a press outside,
 * Escape, Tab, a resize, or a scroll that can move its anchor (not on
 * unrelated scrolls such as a streaming chat). Up/Down, Home/End move
 * between its items. */
export function WorkspaceMenu({
  open,
  onOpenChange,
  anchorRef,
  side = "bottom",
  align = "end",
  label,
  className,
  initialFocus = "first",
  nestedOpen = false,
  children,
}: WorkspaceMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ onOpenChange, nestedOpen });
  latest.current = { onOpenChange, nestedOpen };

  useLayoutEffect(() => {
    const menu = ref.current;
    const anchor = anchorRef.current;
    if (!open || !menu || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const x = align === "end" ? a.right - w : a.left;
    const y = side === "top" ? a.top - h - 6 : a.bottom + 6;
    const clamp = (v: number, max: number) => Math.min(Math.max(v, MARGIN), Math.max(max, MARGIN));
    menu.style.left = clamp(x, window.innerWidth - w - MARGIN) + "px";
    menu.style.top = clamp(y, window.innerHeight - h - MARGIN) + "px";
    menu.style.visibility = "visible";
    if (initialFocus !== "none") {
      const items = menuItems(menu);
      items[initialFocus === "last" ? items.length - 1 : 0]?.focus({ preventScroll: true });
    }
  }, [open, anchorRef, side, align, initialFocus]);

  useEffect(() => {
    if (!open) return;
    const close = () => latest.current.onOpenChange(false);
    const down = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchorRef.current?.contains(target)) return;
      if (!latest.current.nestedOpen) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || latest.current.nestedOpen) return;
      close();
      anchorRef.current?.focus();
    };
    const scroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Node && ref.current?.contains(target)) return;
      const anchor = anchorRef.current;
      if (anchor && target instanceof Node && !(target instanceof Document) && !target.contains(anchor)) return;
      close();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", close);
    };
  }, [open, anchorRef]);

  if (!open) return null;
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = ref.current;
    if (!menu) return;
    if (e.key === "Tab") {
      onOpenChange(false);
      return;
    }
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, Home: 0, End: 0 };
    if (!(e.key in moves)) return;
    const items = menuItems(menu);
    if (items.length === 0) return;
    // A nested surface's keys are its own.
    if ((e.target as Element).closest?.('[role="menu"]') !== menu) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : at < 0
            ? e.key === "ArrowDown" ? 0 : items.length - 1
            : (at + moves[e.key] + items.length) % items.length;
    items[next].focus();
  };
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      aria-orientation="vertical"
      className={className}
      onKeyDown={onKeyDown}
      style={{ position: "fixed", left: 0, top: 0, visibility: "hidden" }}
    >
      {children}
    </div>
  );
}

/** Opens a menu from its trigger: click toggles, Down/Up (and Enter/Space,
 * natively a click) open it with the first or last item focused. */
export function useMenuTrigger<T extends HTMLElement = HTMLButtonElement>(
  open: boolean,
  setOpen: (open: boolean) => void,
) {
  const ref = useRef<T>(null);
  const [focus, setFocus] = useState<"first" | "last">("first");
  return {
    ref,
    focus,
    props: {
      "aria-haspopup": "menu" as const,
      "aria-expanded": open,
      onClick: () => {
        setFocus("first");
        setOpen(!open);
      },
      onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        setFocus(e.key === "ArrowUp" ? "last" : "first");
        setOpen(true);
      },
    },
  };
}

export type NavMenuClassNames = {
  /** The menu surface. */
  menu?: string;
  item?: ActiveClass;
  /** Added to the item for the selected page. */
  itemActive?: string;
  /** Wraps the item's icon. */
  itemIcon?: string;
  /** Wraps the item's label and signal. */
  itemLabel?: string;
};

/** The items of a menu: one `role="menuitem"` button each. */
export function NavMenuItems<Id extends string>({
  items,
  activeId,
  classNames = {},
  onPick,
  onItemIntent,
  onItemContextMenu,
}: {
  items: readonly NavItem<Id>[];
  activeId?: Id | null;
  classNames?: NavMenuClassNames;
  onPick: (item: NavItem<Id>) => void;
  onItemIntent?: (item: NavItem<Id>) => void;
  onItemContextMenu?: (item: NavItem<Id>, el: HTMLElement, event: ReactMouseEvent<HTMLElement>) => void;
}) {
  return (
    <>
      {items.map((item) => {
        const active = activeId != null && item.id === activeId;
        const intent = onItemIntent ? () => onItemIntent(item) : undefined;
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            title={item.title}
            aria-label={item.ariaLabel}
            aria-current={active ? "page" : undefined}
            aria-haspopup={item.hasPopup}
            disabled={item.disabled}
            className={cx(pick(classNames.item, active), active && classNames.itemActive)}
            onClick={() => onPick(item)}
            onFocus={intent}
            onPointerEnter={intent}
            onContextMenu={
              onItemContextMenu ? (e) => onItemContextMenu(item, e.currentTarget, e) : undefined
            }
          >
            {item.icon !== undefined &&
              (classNames.itemIcon ? <span className={classNames.itemIcon}>{item.icon}</span> : item.icon)}
            {classNames.itemLabel ? (
              <span className={classNames.itemLabel}>
                {item.label}
                {item.signal}
              </span>
            ) : (
              <>
                {item.label}
                {item.signal}
              </>
            )}
          </button>
        );
      })}
    </>
  );
}

// ── Desktop tabs ─────────────────────────────────────────────────────────

export type WorkspaceTabsClassNames = NavMenuClassNames & {
  nav?: string;
  tab?: ActiveClass;
  /** Added to the selected tab (and to ⋯ when the selected page is in it). */
  tabActive?: string;
  /** The ⋯ trigger, in addition to `tab`. */
  more?: ActiveClass;
};

export type WorkspaceTabsProps<Id extends string = string> = ItemHandlers<Id> & {
  /** The strip's accessible name, e.g. "Agent pages". */
  label: string;
  /** Pages on the bar, in order. */
  items: readonly NavItem<Id>[];
  /** Pages and actions in ⋯, in order. No ⋯ when empty. */
  more?: readonly NavItem<Id>[];
  classNames?: WorkspaceTabsClassNames;
  /** ⋯'s content (an icon, plus a dot for what waits inside). */
  moreContent?: ReactNode;
  /** ⋯'s accessible name. Default "More pages". */
  moreLabel?: string;
  moreTitle?: string;
  /** Controlled ⋯; uncontrolled when omitted. */
  menuOpen?: boolean;
  onMenuOpenChange?: (open: boolean) => void;
  menuAlign?: "start" | "end";
  /** Right-click on a tab. Call `event.preventDefault()` (or leave it, for
   * the browser's own menu) and draw your menu at the element. */
  onItemContextMenu?: (item: NavItem<Id>, el: HTMLElement, event: ReactMouseEvent<HTMLElement>) => void;
  /** Right-click on an item in ⋯. */
  onMenuItemContextMenu?: (item: NavItem<Id>, el: HTMLElement, event: ReactMouseEvent<HTMLElement>) => void;
  /** Drawn inside the ⋯ surface after its items (a nested right-click menu,
   * so pressing it doesn't count as a press outside ⋯). */
  menuExtra?: ReactNode;
  /** True while `menuExtra` holds an open surface. */
  menuNestedOpen?: boolean;
  /** Brings the selected tab into view when it changes. Default `activeId`. */
  scrollKey?: unknown;
};

/** A header's page tabs: a sideways-scrolling strip of links or buttons,
 * the selected one marked `aria-current="page"`, and ⋯ for the rest. */
export function WorkspaceTabs<Id extends string = string>({
  label,
  items,
  more = [],
  activeId,
  onSelect,
  onItemIntent,
  renderLink,
  classNames = {},
  moreContent = "⋯",
  moreLabel = "More pages",
  moreTitle,
  menuOpen,
  onMenuOpenChange,
  menuAlign = "end",
  onItemContextMenu,
  onMenuItemContextMenu,
  menuExtra,
  menuNestedOpen,
  scrollKey,
}: WorkspaceTabsProps<Id>) {
  const strip = useTabStripScroll<HTMLElement>(scrollKey === undefined ? activeId : scrollKey);
  const [ownOpen, setOwnOpen] = useState(false);
  const open = (menuOpen ?? ownOpen) && more.length > 0;
  const setOpen = (next: boolean) => {
    if (menuOpen === undefined) setOwnOpen(next);
    onMenuOpenChange?.(next);
  };
  const trigger = useMenuTrigger<HTMLButtonElement>(open, setOpen);
  const moreActive = activeId != null && more.some((t) => t.id === activeId);
  const tabClass = (active: boolean, extra?: ActiveClass) =>
    cx(pick(classNames.tab, active), pick(extra, active), active && classNames.tabActive);

  return (
    <>
      <nav
        ref={strip.ref}
        aria-label={label}
        className={classNames.nav}
        style={strip.fadeStyle}
        data-left={strip.edges.start}
        data-right={strip.edges.end}
        onKeyDown={onRowKeyDown}
      >
        {items.map((item) => (
          <NavEntry
            key={item.id}
            item={item}
            source="bar"
            active={activeId != null && item.id === activeId}
            className={tabClass(activeId != null && item.id === activeId)}
            onSelect={onSelect}
            onItemIntent={onItemIntent}
            onContextMenu={onItemContextMenu}
            renderLink={renderLink}
          />
        ))}
        {more.length > 0 && (
          <button
            ref={trigger.ref}
            type="button"
            data-nav-item=""
            {...trigger.props}
            aria-label={moreLabel}
            title={moreTitle}
            aria-current={moreActive ? "page" : undefined}
            className={tabClass(moreActive, classNames.more)}
          >
            {moreContent}
          </button>
        )}
      </nav>
      {/* Outside the strip: its fade is a mask, and a mask clips fixed
          descendants too. */}
      <WorkspaceMenu
        open={open}
        onOpenChange={setOpen}
        anchorRef={trigger.ref}
        align={menuAlign}
        label={moreLabel}
        className={classNames.menu}
        initialFocus={trigger.focus}
        nestedOpen={menuNestedOpen}
      >
        <NavMenuItems
          items={more}
          activeId={activeId}
          classNames={classNames}
          onItemIntent={onItemIntent}
          onItemContextMenu={onMenuItemContextMenu}
          onPick={(item) => {
            setOpen(false);
            if (item.onSelect) item.onSelect();
            else onSelect?.(item, "menu");
          }}
        />
        {menuExtra}
      </WorkspaceMenu>
    </>
  );
}

// ── Menu button ──────────────────────────────────────────────────────────

export type WorkspaceMenuButtonProps<Id extends string = string> = {
  /** Accessible name of the trigger and its menu. */
  label: string;
  /** The trigger's content. */
  trigger: ReactNode;
  items: readonly NavItem<Id>[];
  activeId?: Id | null;
  onSelect?: (item: NavItem<Id>) => void;
  /** Marks the trigger `aria-current="page"` (a selected page is inside). */
  active?: boolean;
  title?: string;
  align?: "start" | "end";
  side?: "bottom" | "top";
  classNames?: NavMenuClassNames & { root?: string; trigger?: ActiveClass; triggerActive?: string };
  /** Drawn in the menu after the items (a note, a nested surface). */
  children?: ReactNode;
};

/** A button that opens a menu of pages or actions. */
export function WorkspaceMenuButton<Id extends string = string>({
  label,
  trigger: content,
  items,
  activeId,
  onSelect,
  active = false,
  title,
  align = "end",
  side = "bottom",
  classNames = {},
  children,
}: WorkspaceMenuButtonProps<Id>) {
  const [open, setOpen] = useState(false);
  const trigger = useMenuTrigger<HTMLButtonElement>(open, setOpen);
  return (
    <div className={classNames.root}>
      <button
        ref={trigger.ref}
        type="button"
        data-nav-item=""
        {...trigger.props}
        aria-label={label}
        title={title ?? label}
        aria-current={active ? "page" : undefined}
        className={cx(pick(classNames.trigger, active), active && classNames.triggerActive)}
      >
        {content}
      </button>
      <WorkspaceMenu
        open={open}
        onOpenChange={setOpen}
        anchorRef={trigger.ref}
        align={align}
        side={side}
        label={label}
        className={classNames.menu}
        initialFocus={trigger.focus}
      >
        <NavMenuItems
          items={items}
          activeId={activeId}
          classNames={classNames}
          onPick={(item) => {
            setOpen(false);
            if (item.onSelect) item.onSelect();
            else onSelect?.(item);
          }}
        />
        {children}
      </WorkspaceMenu>
    </div>
  );
}

// ── Phone chips ──────────────────────────────────────────────────────────

const CHIP_FADE = "linear-gradient(to right, #000 calc(100% - 24px), transparent)";

export type WorkspaceChipsProps<Id extends string = string> = ItemHandlers<Id> & {
  /** The row's accessible name. */
  label: string;
  items: readonly NavItem<Id>[];
  /** Fixed at the row's end, outside the scrolling strip (a More button). */
  trailing?: ReactNode;
  /** Fade the strip into `trailing` (default on). */
  fade?: boolean;
  onItemContextMenu?: (item: NavItem<Id>, el: HTMLElement, event: ReactMouseEvent<HTMLElement>) => void;
  classNames?: { nav?: string; strip?: string; chip?: ActiveClass; chipActive?: string };
};

/** The phone's pages: one sideways-scrolling row of chips, with an
 * optional fixed trailing control. */
export function WorkspaceChips<Id extends string = string>({
  label,
  items,
  trailing,
  fade = true,
  activeId,
  onSelect,
  onItemIntent,
  renderLink,
  onItemContextMenu,
  classNames = {},
}: WorkspaceChipsProps<Id>) {
  return (
    <nav aria-label={label} className={classNames.nav} onKeyDown={onRowKeyDown}>
      <div
        className={classNames.strip}
        style={fade ? { maskImage: CHIP_FADE, WebkitMaskImage: CHIP_FADE } : undefined}
      >
        {items.map((item) => {
          const active = activeId != null && item.id === activeId;
          return (
            <NavEntry
              key={item.id}
              item={item}
              source="chip"
              active={active}
              className={cx(pick(classNames.chip, active), active && classNames.chipActive)}
              onSelect={onSelect}
              onItemIntent={onItemIntent}
              onContextMenu={onItemContextMenu}
              renderLink={renderLink}
            />
          );
        })}
      </div>
      {trailing}
    </nav>
  );
}
