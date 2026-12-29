"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  type LucideIcon,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  List,
  Loader2,
  MoreHorizontal,
  PanelLeft,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import {
  DOCUMENT_ACCEPT,
  MAX_FOLDER_DEPTH,
  MAX_UPLOAD_FILES,
  documentFolder,
  folderUploads,
  type DocumentUpload,
} from "@/lib/document-library";
import {
  canOpenReferenceFile,
  existingFolder,
  folderItems,
  initialFolderHistory,
  navigateFolder,
  nextFinderIndex,
  reconcileFolderHistory,
  stepFolderHistory,
  type DocumentFolder,
  type FinderFile,
  type FinderItem,
} from "@/lib/document-finder";
import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";
import { folderSlug } from "@/lib/document-names";
import { originalKind, originalLabel } from "@/lib/document-original";
import { cn } from "@/lib/utils";
import { FinderDialog } from "./finder-dialog";

const focus =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset";
const button = `inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-35 ${focus}`;
const iconButton = `${button} w-8 px-0`;

/** A rail entry beside the library: a list of files by where they
 * came from, shown in place of the folder grid. */
export interface FinderView {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Shown after the label; omitted while unknown. */
  count?: number;
  /** The page title while it's open; the label when unset. */
  title?: string;
}

interface FinderProps {
  agentName: string;
  folders: DocumentFolder[];
  files: FinderFile[];
  loading: boolean;
  available: boolean;
  busy: boolean;
  unavailable: string | null;
  uploadStatus: string | null;
  canShareAll: boolean;
  scope: "agent" | "all";
  onScope: (scope: "agent" | "all") => void;
  /** folder: where the drop or pick landed. skipped: for a dropped
   * folder, the files in it the library can't take (left out of files). */
  onUpload: (
    files: DocumentUpload[],
    folder: string | null,
    skipped?: string[],
  ) => void;
  onCreate: (folder: string) => Promise<string>;
  onDelete: (item: FinderItem) => Promise<void>;
  onOpen: (file: FinderFile) => void;
  onError: (message: string) => void;
  /** Beside the title: the agent's handed-over files (agent-outputs.tsx). */
  titleAccessory?: ReactNode;
  /** Rail entries under Reference Documents; activeView is the open one
   * (null = the library), viewPane its content. */
  views?: FinderView[];
  activeView?: string | null;
  onView?: (id: string | null) => void;
  viewPane?: ReactNode;
}

export function DocumentFinder(props: FinderProps) {
  const {
    agentName,
    folders,
    files,
    loading,
    available,
    busy,
    unavailable,
    uploadStatus,
    canShareAll,
    scope,
    onScope,
    onUpload,
    onCreate,
    onDelete,
    onOpen,
    onError,
    titleAccessory,
    views = [],
    activeView = null,
    onView,
    viewPane,
  } = props;
  const active = views.find((v) => v.id === activeView) ?? null;
  const [history, setHistory] = useState(initialFolderHistory);
  const current = history.paths[history.index];
  const [view, setView] = useState<"icons" | "list">("icons");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<FinderItem | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    item: FinderItem | null;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Where the files picked next go: the open folder, or the one whose menu
  // asked for them.
  const uploadInto = useRef<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // How the last press on a row began. A finger or a pen opens a folder in
  // one tap: a phone has no double-click, and it never fires the long press
  // a context menu needs on iOS Safari, so each row also has a ⋯ button.
  const pointerType = useRef("mouse");
  const items = useMemo(
    () => folderItems(folders, files, current, query),
    [folders, files, current, query],
  );
  const allItems = useMemo(
    () => folderItems(folders, files, current, ""),
    [folders, files, current],
  );
  const selected = items.find((item) => item.id === selection) ?? null;
  const canCreate =
    available &&
    !busy &&
    (current === null || current.split("/").length < MAX_FOLDER_DEPTH);
  const location = current?.split("/").pop() ?? "Reference Documents";

  useEffect(() => {
    if (!available || loading || busy) return;
    setHistory((previous) => reconcileFolderHistory(previous, folders));
  }, [available, loading, busy, folders]);

  useEffect(() => {
    setSelection(null);
    setQuery("");
    setSidebarOpen(false);
    setCollapsed(
      (previous) =>
        new Set(
          [...previous].filter(
            (path) => current !== path && !current?.startsWith(path + "/"),
          ),
        ),
    );
  }, [current]);

  useEffect(() => {
    if (!menu) return;
    menuRef.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [menu]);

  const navigate = (path: string | null) => {
    if (busy) return;
    if (active) onView?.(null);
    setHistory((previous) =>
      navigateFolder(previous, existingFolder(path, folders)),
    );
    setSidebarOpen(false);
    setMenu(null);
  };
  const step = (direction: -1 | 1) => {
    if (!busy) setHistory((previous) => stepFolderHistory(previous, direction));
  };
  const open = (item: FinderItem) => {
    if (busy) return;
    if (item.kind === "folder") navigate(item.path);
    else onOpen(item);
  };
  const canOpen = (item: FinderItem) =>
    item.kind === "folder" || canOpenReferenceFile(item);
  const pickFiles = (folder: string | null) => {
    uploadInto.current = folder;
    inputRef.current?.click();
  };
  const startFolder = () => {
    if (!canCreate) return;
    setFolderName("");
    setDialogError(null);
    setCreating(true);
    setMenu(null);
  };
  const startDelete = (item: FinderItem) => {
    setDeleting(item);
    setDialogError(null);
    setMenu(null);
  };
  const upload = (incoming: Dropped, folder: string | null) => {
    if ("files" in incoming) {
      if (incoming.files.length === 0) return;
      navigate(folder);
      onUpload(
        incoming.files.map((file) => ({ file, folder })),
        folder,
      );
      return;
    }
    folderUploads(incoming.entries, folder).then(
      ({ uploads, skipped }) => {
        if (uploads.length === 0) {
          onError(
            skipped.length > 0
              ? "Nothing in that folder can be added: documents can be PDF, Word, Markdown, text, or CSV, up to 30 MB each."
              : "That folder is empty.",
          );
          return;
        }
        navigate(folder);
        onUpload(uploads, folder, skipped);
      },
      (error) =>
        onError(
          error instanceof Error ? error.message : "Couldn't read that folder.",
        ),
    );
  };
  const showMenu = (event: MouseEvent, item: FinderItem | null) => {
    event.preventDefault();
    event.stopPropagation();
    setSelection(item?.id ?? null);
    setMenu({
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 208)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 210)),
      item,
    });
  };
  /** The row's ⋯: the same menu as a right-click, under the button. */
  const showMenuAt = (anchor: DOMRect, item: FinderItem) => {
    setSelection(item.id);
    setMenu({
      x: Math.max(8, Math.min(anchor.right - 192, window.innerWidth - 208)),
      y: Math.max(8, Math.min(anchor.bottom + 4, window.innerHeight - 210)),
      item,
    });
  };
  const itemKeys = (
    event: KeyboardEvent<HTMLButtonElement>,
    item: FinderItem,
    index: number,
  ) => {
    if (
      [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
      ].includes(event.key) &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      const columns =
        view === "list"
          ? 1
          : Math.max(
              1,
              getComputedStyle(gridRef.current!).gridTemplateColumns.split(" ")
                .length,
            );
      const next = nextFinderIndex(index, event.key, items.length, columns);
      setSelection(items[next]?.id ?? null);
      gridRef.current
        ?.querySelectorAll<HTMLButtonElement>("[data-finder-item]")
        [next]?.focus();
    } else if ((event.key === "Enter" || event.key === " ") && canOpen(item)) {
      event.preventDefault();
      open(item);
    }
  };

  const sideFolder = (folder: DocumentFolder) => {
    const children = folders.filter(
      (child) => documentFolder(child.path) === folder.path,
    );
    const expanded = !collapsed.has(folder.path);
    return (
      <li key={folder.path}>
        <DropTarget
          disabled={!available || busy}
          onFiles={(incoming) => upload(incoming, folder.path)}
          className="rounded-md"
        >
          {(over) => (
            <div
              onContextMenu={(event) =>
                showMenu(event, {
                  ...folder,
                  kind: "folder",
                  id: `folder:${folder.path}`,
                })
              }
              className={cn(
                "flex items-center rounded-md",
                current === folder.path && !active
                  ? "bg-primary/15 text-foreground"
                  : "text-muted-foreground",
                over && "bg-primary/20 ring-1 ring-inset ring-primary/40",
              )}
            >
              {children.length > 0 ? (
                <button
                  type="button"
                  aria-label={`${expanded ? "Collapse" : "Expand"} ${folder.name}`}
                  aria-expanded={expanded}
                  onClick={() =>
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      expanded
                        ? next.add(folder.path)
                        : next.delete(folder.path);
                      return next;
                    })
                  }
                  className={cn(
                    "flex h-8 w-5 shrink-0 items-center justify-center rounded",
                    focus,
                  )}
                >
                  {expanded ? (
                    <ChevronDown className="size-3" />
                  ) : (
                    <ChevronRight className="size-3" />
                  )}
                </button>
              ) : (
                <span className="w-5 shrink-0" />
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => navigate(folder.path)}
                aria-current={current === folder.path && !active ? "page" : undefined}
                title={folder.path}
                className={cn(
                  "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md pr-2 text-left text-[13px] hover:text-foreground",
                  focus,
                )}
              >
                <Folder
                  className="size-4 shrink-0 fill-primary/15 text-primary"
                  strokeWidth={1.6}
                />
                <span className="truncate">{folder.name}</span>
              </button>
            </div>
          )}
        </DropTarget>
        {expanded && children.length > 0 && (
          <ul className="ml-3">{children.map(sideFolder)}</ul>
        )}
      </li>
    );
  };

  return (
    <section
      aria-label="Document browser"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      onKeyDown={(event) => {
        if (
          active ||
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLSelectElement ||
          creating ||
          deleting ||
          menu
        )
          return;
        if (
          (event.metaKey || event.ctrlKey) &&
          event.shiftKey &&
          event.key.toLowerCase() === "n"
        ) {
          event.preventDefault();
          startFolder();
        } else if (
          (event.altKey || event.metaKey) &&
          event.key === "ArrowUp" &&
          current
        ) {
          event.preventDefault();
          navigate(documentFolder(current) || null);
        } else if (event.altKey && event.key === "ArrowLeft") {
          event.preventDefault();
          step(-1);
        } else if (event.altKey && event.key === "ArrowRight") {
          event.preventDefault();
          step(1);
        } else if (
          (event.metaKey || event.ctrlKey) &&
          event.key === "Backspace" &&
          selected &&
          !busy
        ) {
          event.preventDefault();
          startDelete(selected);
        } else if (event.key === "Escape") setSelection(null);
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card/60 px-3 py-2.5 sm:px-4">
        <button
          type="button"
          onClick={() => setSidebarOpen((value) => !value)}
          aria-label="Toggle folders"
          aria-expanded={sidebarOpen}
          aria-controls="finder-folders"
          className={cn(iconButton, "sm:hidden")}
        >
          <PanelLeft className="size-4" />
        </button>
        <h1 className="min-w-0 flex-1 basis-48 truncate px-1 text-sm font-semibold text-foreground">
          {active ? (active.title ?? active.label) : "Reference Documents"}
        </h1>
        <div className="ml-auto flex items-center gap-1.5">
          {!active && titleAccessory}
          {!active && (
          <>
          <button
            type="button"
            disabled={!canCreate}
            onClick={startFolder}
            title={
              current && current.split("/").length >= MAX_FOLDER_DEPTH
                ? `Open the enclosing folder to add another folder; folders go ${MAX_FOLDER_DEPTH} levels deep.`
                : "New folder"
            }
            className={cn(button, "border border-border bg-background/40")}
          >
            <FolderPlus className="size-4" /> New folder
          </button>
          <button
            type="button"
            disabled={!available || busy}
            onClick={() => pickFiles(current)}
            title={`PDF, Word, Markdown, text, or CSV. Up to 30 MB per file, ${MAX_UPLOAD_FILES} files per upload. To add a folder, drag it in. The same name replaces an existing file.`}
            className={cn(button, "border border-border bg-background/40")}
          >
            <Upload className="size-4" /> Upload files
          </button>
          </>
          )}
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {sidebarOpen && (
          <button
            type="button"
            aria-label="Close folders"
            onClick={() => setSidebarOpen(false)}
            className="absolute inset-0 z-10 bg-black/30 sm:hidden"
          />
        )}
        <aside
          id="finder-folders"
          aria-label="Folders and views"
          className={cn(
            "shrink-0 overflow-y-auto border-r border-border bg-card p-2.5 sm:static sm:block sm:w-52 sm:bg-card/30 sm:shadow-none md:w-56",
            sidebarOpen
              ? "absolute inset-y-0 left-0 z-20 block w-52 shadow-xl"
              : "hidden",
          )}
        >
          <DropTarget
            disabled={!available || busy}
            onFiles={(incoming) => upload(incoming, null)}
            className="rounded-md"
          >
            {(over) => (
              <button
                type="button"
                onClick={() => navigate(null)}
                disabled={busy}
                aria-current={current === null && !active ? "page" : undefined}
                className={cn(
                  "flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] font-medium",
                  focus,
                  (current === null && !active) || over
                    ? "bg-primary/15 text-foreground"
                    : "text-muted-foreground hover:bg-muted/50",
                )}
              >
                <FolderOpen className="size-4 shrink-0 text-primary" />{" "}
                Reference Documents
              </button>
            )}
          </DropTarget>
          {views.length > 0 && (
            <ul className="mt-0.5 space-y-0.5">
              {views.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onView?.(v.id);
                      setSidebarOpen(false);
                      setMenu(null);
                    }}
                    aria-current={active?.id === v.id ? "page" : undefined}
                    title={v.title ?? v.label}
                    className={cn(
                      "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px]",
                      focus,
                      active?.id === v.id
                        ? "bg-primary/15 text-foreground"
                        : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                    )}
                  >
                    <v.icon className="size-4 shrink-0" strokeWidth={1.6} />
                    <span className="min-w-0 truncate">{v.label}</span>
                    {v.count !== undefined && (
                      <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground/70">
                        {v.count}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="px-2 pb-2 pt-5 text-xs font-medium text-muted-foreground">
            Folders
          </p>
          <ul className="space-y-0.5">
            {folders
              .filter((folder) => !documentFolder(folder.path))
              .map(sideFolder)}
          </ul>
          {folders.length === 0 && (
            <p className="px-2 text-xs leading-5 text-muted-foreground">
              Your folders will appear here.
            </p>
          )}
        </aside>

        {active ? (
          <div className="flex min-w-0 flex-1 flex-col">{viewPane}</div>
        ) : (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <div
              role="group"
              aria-label="View"
              className="flex rounded-md bg-muted/40 p-0.5"
            >
              <button
                type="button"
                onClick={() => setView("icons")}
                aria-label="Icon view"
                title="Icon view"
                aria-pressed={view === "icons"}
                className={cn(
                  iconButton,
                  "h-7",
                  view === "icons" && "bg-background text-foreground shadow-sm",
                )}
              >
                <LayoutGrid className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setView("list")}
                aria-label="List view"
                title="List view"
                aria-pressed={view === "list"}
                className={cn(
                  iconButton,
                  "h-7",
                  view === "list" && "bg-background text-foreground shadow-sm",
                )}
              >
                <List className="size-4" />
              </button>
            </div>
            {selected && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!canOpen(selected) || busy}
                  onClick={() => open(selected)}
                  className={button}
                >
                  {selected.kind === "folder" ? "Open folder" : "Open"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => startDelete(selected)}
                  title="Delete selected item"
                  aria-label={`Delete ${selected.name}`}
                  className={cn(
                    iconButton,
                    "text-muted-foreground hover:text-destructive",
                  )}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            )}
            <div className="relative ml-auto min-w-0 flex-1 basis-36 sm:max-w-52">
              <Search className="pointer-events-none absolute left-2 top-2 size-3.5 text-muted-foreground" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search this folder"
                aria-label="Search this folder"
                className={cn(
                  "h-8 w-full rounded-md border border-border bg-background/40 pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground",
                  focus,
                )}
              />
            </div>
          </div>

          <DropTarget
            disabled={!available || busy}
            onFiles={(incoming) => upload(incoming, current)}
            className="relative flex min-h-0 flex-1 flex-col"
          >
            {(dropping) => (
              <>
                {dropping && (
                  <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/90">
                    <div className="text-center">
                      <Upload className="mx-auto mb-3 size-8 text-primary" />
                      <p className="text-sm font-medium text-foreground">
                        Drop files into {location}
                      </p>
                    </div>
                  </div>
                )}
                <div
                  className="min-h-0 flex-1 overflow-y-auto"
                  onContextMenu={(event) => showMenu(event, null)}
                  onClick={(event) => {
                    if (event.target === event.currentTarget)
                      setSelection(null);
                  }}
                >
                  {loading && !available ? (
                    <FinderSkeleton view={view} />
                  ) : unavailable ? (
                    <div
                      role="status"
                      className="mx-auto max-w-md px-6 py-12 text-center text-sm leading-6 text-muted-foreground"
                    >
                      {unavailable}
                    </div>
                  ) : items.length === 0 ? (
                    <div className="flex h-full min-h-64 flex-col items-center justify-center px-6 py-10 text-center">
                      {query ? (
                        <Search
                          className="mb-3 size-8 text-muted-foreground/60"
                          strokeWidth={1.3}
                        />
                      ) : (
                        <FolderOpen
                          className="mb-3 size-10 fill-primary/10 text-primary/60"
                          strokeWidth={1.2}
                        />
                      )}
                      <p className="text-sm font-medium text-foreground">
                        {query ? "No matching items" : "This folder is empty"}
                      </p>
                      <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
                        {query
                          ? "Try another name or clear your search."
                          : "Drop files or folders here, or use New folder and Upload files above."}
                      </p>
                      {query && (
                        <button
                          type="button"
                          onClick={() => setQuery("")}
                          className={cn(button, "mt-3")}
                        >
                          Clear search
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      {view === "list" && (
                        <div
                          aria-hidden="true"
                          className="sticky top-0 z-[1] grid grid-cols-[minmax(0,1fr)_6rem] border-b border-border bg-background px-5 py-2 text-xs text-muted-foreground md:grid-cols-[minmax(0,1fr)_7rem_5rem]"
                        >
                          <span>Name</span>
                          <span className="hidden md:block">Kind</span>
                          <span className="text-right">Size</span>
                        </div>
                      )}
                      <div
                        ref={gridRef}
                        role="listbox"
                        aria-label={`Contents of ${location}`}
                        onClick={(event) => {
                          if (event.target === event.currentTarget)
                            setSelection(null);
                        }}
                        className={
                          view === "icons"
                            ? "grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] content-start gap-x-2 gap-y-4 p-4"
                            : "p-1.5"
                        }
                      >
                        {items.map((item, index) => (
                          <DropTarget
                            key={item.id}
                            disabled={
                              !available || busy || item.kind !== "folder"
                            }
                            onFiles={(incoming) => upload(incoming, item.path)}
                            passthrough={item.kind !== "folder"}
                          >
                            {(over) => (
                              <div className="group relative">
                              <button
                                type="button"
                                role="option"
                                aria-selected={selected?.id === item.id}
                                data-finder-item
                                tabIndex={
                                  selected?.id === item.id ||
                                  (!selected && index === 0)
                                    ? 0
                                    : -1
                                }
                                onPointerDown={(event) => {
                                  pointerType.current = event.pointerType;
                                }}
                                onClick={(event) => {
                                  setSelection(item.id);
                                  if (
                                    item.kind === "file" &&
                                    event.detail < 2 &&
                                    canOpen(item)
                                  )
                                    open(item);
                                  if (
                                    item.kind === "folder" &&
                                    pointerType.current !== "mouse" &&
                                    event.detail < 2 &&
                                    !busy
                                  )
                                    open(item);
                                }}
                                onDoubleClick={() => {
                                  if (item.kind === "folder" && !busy)
                                    open(item);
                                }}
                                onKeyDown={(event) =>
                                  itemKeys(event, item, index)
                                }
                                onContextMenu={(event) => showMenu(event, item)}
                                title={`${item.name}\n${item.kind === "folder" ? documentCount(item.count) : fileStatus(item)}`}
                                className={cn(
                                  "w-full rounded-md text-foreground",
                                  focus,
                                  view === "icons"
                                    ? "flex min-h-28 flex-col items-center px-2 py-3 text-center"
                                    : "grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-2 py-2 pl-3 pr-11 text-left md:grid-cols-[minmax(0,1fr)_7rem_5rem]",
                                  selected?.id === item.id || over
                                    ? "bg-primary/15"
                                    : "hover:bg-muted/35",
                                  over && "ring-1 ring-inset ring-primary/50",
                                )}
                              >
                                {view === "icons" ? (
                                  <>
                                    <ItemIcon item={item} large />
                                    <span
                                      className={cn(
                                        "mt-2 line-clamp-2 max-w-full break-words rounded px-1.5 py-0.5 text-[13px] leading-[18px]",
                                        selected?.id === item.id &&
                                          "bg-primary text-primary-foreground",
                                      )}
                                    >
                                      {item.name}
                                    </span>
                                    <span className="mt-1 text-[11px] leading-4 text-muted-foreground">
                                      {item.kind === "folder"
                                        ? documentCount(item.count)
                                        : (fileNote(item) ??
                                          formatBytes(item.entry.size))}
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <span className="flex min-w-0 items-center gap-2.5">
                                      <ItemIcon item={item} />
                                      <span className="min-w-0">
                                        <span className="block truncate text-[13px]">
                                          {item.name}
                                        </span>
                                        {item.kind === "file" &&
                                          fileNote(item) && (
                                            <span className="block truncate text-[11px] text-muted-foreground">
                                              {fileNote(item)}
                                            </span>
                                          )}
                                      </span>
                                    </span>
                                    <span className="hidden truncate text-xs text-muted-foreground md:block">
                                      {item.kind === "folder"
                                        ? "Folder"
                                        : fileKind(item)}
                                    </span>
                                    <span className="text-right text-xs tabular-nums text-muted-foreground">
                                      {item.kind === "folder"
                                        ? "—"
                                        : formatBytes(item.entry.size)}
                                    </span>
                                  </>
                                )}
                              </button>
                              {/* Outside the row's button (a button can't
                                  hold one). Always there on a phone or a
                                  touch screen; on hover or selection with a
                                  mouse. Keyboard users have the row's own keys. */}
                              <button
                                type="button"
                                tabIndex={-1}
                                aria-label={`Actions for ${item.name}`}
                                aria-haspopup="menu"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  showMenuAt(event.currentTarget.getBoundingClientRect(), item);
                                }}
                                className={cn(
                                  "absolute inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground",
                                  focus,
                                  view === "icons" ? "right-1 top-1" : "right-1 top-1/2 -translate-y-1/2",
                                  "opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
                                  selected?.id === item.id && "md:opacity-100",
                                )}
                              >
                                <MoreHorizontal className="size-4" />
                              </button>
                              </div>
                            )}
                          </DropTarget>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
          </DropTarget>

          <nav
            aria-label="Current folder path"
            className="flex min-h-9 shrink-0 items-center gap-1 overflow-x-auto border-t border-border bg-card/20 px-3 text-xs text-muted-foreground"
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => navigate(null)}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded px-1 py-1 hover:text-foreground",
                focus,
              )}
              aria-current={current === null ? "page" : undefined}
            >
              <Folder className="size-3.5" /> Reference Documents
            </button>
            {current?.split("/").map((part, index, parts) => (
              <span
                key={index}
                className="inline-flex shrink-0 items-center gap-1"
              >
                <ChevronRight className="size-3" />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => navigate(parts.slice(0, index + 1).join("/"))}
                  aria-current={index === parts.length - 1 ? "page" : undefined}
                  className={cn(
                    "rounded px-1 py-1 hover:text-foreground",
                    focus,
                    index === parts.length - 1 && "font-medium text-foreground",
                  )}
                >
                  {part}
                </button>
              </span>
            ))}
          </nav>
        </div>
        )}
      </div>

      <footer
        className={cn(
          "flex min-h-10 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-border bg-card/40 px-4 py-2 text-xs text-muted-foreground",
          // A view has no counts or upload scope; only an upload in flight.
          active && !uploadStatus && "hidden",
        )}
      >
        <span role="status" className="min-w-0 flex-1">
          {uploadStatus ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="size-3 animate-spin" /> {uploadStatus}
            </span>
          ) : active ? null : selected ? (
            `1 of ${items.length} items selected`
          ) : query ? (
            `${items.length} of ${allItems.length} items`
          ) : (
            `${allItems.length} ${allItems.length === 1 ? "item" : "items"}`
          )}
        </span>
        {canShareAll && !active && (
          <label className="flex items-center gap-1.5">
            Uploads for
            <select
              value={scope}
              disabled={busy}
              onChange={(event) =>
                onScope(event.target.value as "agent" | "all")
              }
              aria-label="Share uploads with"
              title="All agents copies uploads to your existing agents. Future agents won't receive them."
              className={cn(
                "max-w-36 rounded border border-border bg-background px-1.5 py-1 text-xs text-foreground",
                focus,
              )}
            >
              <option value="agent">{agentName}</option>
              <option value="all">All agents</option>
            </select>
          </label>
        )}
      </footer>
      <input
        ref={inputRef}
        type="file"
        accept={DOCUMENT_ACCEPT}
        multiple
        className="hidden"
        onChange={(event) => {
          if (event.target.files?.length)
            upload({ files: [...event.target.files] }, uploadInto.current);
          event.target.value = "";
        }}
      />

      <FinderDialog
        open={creating}
        title="New folder"
        onClose={() => {
          if (!busy) setCreating(false);
        }}
      >
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            const slug = folderSlug(folderName);
            if (!slug) {
              setDialogError(
                "Enter a name with at least one letter or number.",
              );
              return;
            }
            const path = current ? `${current}/${slug}` : slug;
            if (folders.some((folder) => folder.path === path)) {
              setDialogError("A folder with this name already exists.");
              return;
            }
            setDialogError(null);
            try {
              const created = await onCreate(path);
              setCreating(false);
              setHistory((previous) => navigateFolder(previous, created));
            } catch (error) {
              setDialogError(
                error instanceof Error
                  ? error.message
                  : "Couldn't create folder. Try again.",
              );
            }
          }}
        >
          <p className="mb-4 break-words text-xs text-muted-foreground">
            In{" "}
            {current
              ? `Reference Documents / ${current}`
              : "Reference Documents"}
          </p>
          <label
            htmlFor="finder-folder-name"
            className="text-xs font-medium text-foreground"
          >
            Name
          </label>
          <input
            id="finder-folder-name"
            autoFocus
            value={folderName}
            disabled={busy}
            onChange={(event) => {
              setFolderName(event.target.value);
              setDialogError(null);
            }}
            placeholder="Untitled folder"
            aria-describedby="finder-folder-help"
            aria-invalid={Boolean(dialogError)}
            className={cn(
              "mt-1.5 h-9 w-full rounded-md border border-border bg-input/30 px-3 text-sm text-foreground",
              focus,
            )}
          />
          <p
            id="finder-folder-help"
            role={dialogError ? "alert" : undefined}
            className={cn(
              "mt-2 min-h-5 text-xs",
              dialogError ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {dialogError ??
              (folderSlug(folderName) && folderSlug(folderName) !== folderName
                ? `Saved as ${folderSlug(folderName)}`
                : "")}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setCreating(false)}
              className={button}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !folderName.trim()}
              className={cn(
                button,
                "bg-primary text-primary-foreground hover:bg-primary/90",
              )}
            >
              {busy && <Loader2 className="size-3.5 animate-spin" />}Create
              folder
            </button>
          </div>
        </form>
      </FinderDialog>
      <FinderDialog
        open={deleting !== null}
        title={`Delete ${deleting?.kind === "folder" ? "folder" : "file"}?`}
        onClose={() => {
          if (!busy) setDeleting(null);
        }}
      >
        <p className="break-words text-sm leading-6 text-muted-foreground">
          Permanently delete{" "}
          <span className="font-medium text-foreground">{deleting?.name}</span>
          {deleting?.kind === "folder"
            ? ` and everything inside it (${documentCount(deleting.count)})`
            : ""}
          ?
        </p>
        {dialogError && (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {dialogError}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={busy}
            onClick={() => setDeleting(null)}
            className={button}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            className={cn(
              button,
              "bg-destructive text-white hover:bg-destructive/90",
            )}
            onClick={async () => {
              if (!deleting) return;
              try {
                await onDelete(deleting);
                setDeleting(null);
                setSelection(null);
              } catch (error) {
                setDialogError(
                  error instanceof Error
                    ? error.message
                    : "Couldn't delete. Try again.",
                );
              }
            }}
          >
            {busy && <Loader2 className="size-3.5 animate-spin" />}Delete
          </button>
        </div>
      </FinderDialog>
      {menu && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Document actions"
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-40 w-48 rounded-lg border border-border bg-popover p-1 shadow-xl"
          onKeyDown={(event) => {
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
              return;
            event.preventDefault();
            const buttons = [
              ...menuRef.current!.querySelectorAll<HTMLButtonElement>(
                "button:not(:disabled)",
              ),
            ];
            const index = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : (index +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      buttons.length) %
                    buttons.length;
            buttons[next]?.focus();
          }}
        >
          {menu.item && (
            <>
              <button
                role="menuitem"
                type="button"
                disabled={!canOpen(menu.item) || busy}
                onClick={() => {
                  open(menu.item!);
                  setMenu(null);
                }}
                className={cn(button, "w-full justify-start")}
              >
                {menu.item.kind === "folder" ? "Open folder" : "Open"}
              </button>
              <div className="my-1 border-t border-border" />
            </>
          )}
          <button
            role="menuitem"
            type="button"
            disabled={!canCreate}
            onClick={startFolder}
            className={cn(button, "w-full justify-start")}
          >
            <FolderPlus className="size-3.5" /> New folder
          </button>
          <button
            role="menuitem"
            type="button"
            disabled={!available || busy}
            onClick={() => {
              pickFiles(menu.item?.kind === "folder" ? menu.item.path : current);
              setMenu(null);
            }}
            className={cn(button, "w-full justify-start")}
          >
            <Upload className="size-3.5" /> Upload files here
          </button>
          {menu.item && (
            <>
              <div className="my-1 border-t border-border" />
              <button
                role="menuitem"
                type="button"
                disabled={busy}
                onClick={() => startDelete(menu.item!)}
                className={cn(button, "w-full justify-start text-destructive")}
              >
                <Trash2 className="size-3.5" />
                {menu.item.kind === "folder" ? "Delete folder" : "Delete file"}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** What a drop or the file picker hands over: plain files, or the drop's
 * entries when a folder is among them (read later by folderUploads). */
type Dropped = { files: File[] } | { entries: FileSystemEntry[] };

function DropTarget({
  disabled,
  onFiles,
  className,
  children,
  passthrough = false,
}: {
  disabled: boolean;
  onFiles: (dropped: Dropped) => void;
  className?: string;
  children: (active: boolean) => ReactNode;
  passthrough?: boolean;
}) {
  const [over, setOver] = useState(false);
  const drag = (event: DragEvent<HTMLDivElement>) => {
    if (passthrough || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = disabled ? "none" : "copy";
    setOver(!disabled);
  };
  const clearForChild = (event: DragEvent<HTMLDivElement>) => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-finder-drop]") !== event.currentTarget
    )
      setOver(false);
  };
  return (
    <div
      data-finder-drop={passthrough ? undefined : "true"}
      className={className}
      onDragOverCapture={clearForChild}
      onDropCapture={clearForChild}
      onDragEnter={drag}
      onDragOver={drag}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOver(false);
      }}
      onDrop={(event) => {
        if (passthrough) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        if (disabled) return;
        // Entries can only be taken during the drop event; reading what a
        // folder holds can come after.
        const entries = [...event.dataTransfer.items]
          .map((item) => item.webkitGetAsEntry?.())
          .filter((entry): entry is FileSystemEntry => Boolean(entry));
        if (entries.some((entry) => entry.isDirectory)) onFiles({ entries });
        else onFiles({ files: [...event.dataTransfer.files] });
      }}
    >
      {children(over && !disabled)}
    </div>
  );
}

function ItemIcon({
  item,
  large = false,
}: {
  item: FinderItem;
  large?: boolean;
}) {
  if (item.kind === "folder")
    return (
      <Folder
        aria-hidden="true"
        className={cn(
          "shrink-0 fill-sky-400/25 text-sky-400",
          large ? "size-14" : "size-5",
        )}
        strokeWidth={large ? 1 : 1.5}
      />
    );
  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center",
        large ? "h-14 w-12" : "size-5",
      )}
    >
      <FileText
        aria-hidden="true"
        className={cn(
          "text-muted-foreground",
          large ? "size-12 fill-muted/50" : "size-4",
        )}
        strokeWidth={large ? 1 : 1.5}
      />
      {item.status === "processing" && (
        <Loader2
          className={cn(
            "absolute rounded-full bg-background text-primary animate-spin",
            large ? "bottom-0 right-0 size-4" : "-bottom-1 -right-1 size-2.5",
          )}
        />
      )}
    </span>
  );
}
const documentCount = (count: number) =>
  `${count} ${count === 1 ? "document" : "documents"}`;
function fileKind(file: FinderFile) {
  const kind = originalKind(file.original ?? file.path);
  return kind ? `${originalLabel(kind)} document` : "Document";
}
function fileStatus(file: FinderFile) {
  return file.status === "processing"
    ? "Processing…"
    : file.status === "failed"
      ? "Saved; processing couldn't start"
      : file.status === "stalled"
        ? "Still processing — try uploading again"
        : file.partial
          ? "Your agent gets only part of its text"
          : fileKind(file);
}
/** What stands under a file's name when there is something to say. */
function fileNote(file: FinderFile): string | null {
  if (file.status !== "ready") return fileStatus(file);
  if (file.shared) return "All agents";
  return file.partial ? "Partly read" : null;
}
function formatBytes(size: number) {
  return size < 1024
    ? `${size} B`
    : size < 1024 * 1024
      ? `${Math.round(size / 1024)} KB`
      : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** The first listing's stand-in: eight items in whichever layout the view
 * mode draws — tiles or rows — greyed out where the documents will land. */
const FINDER_ITEMS: Array<[number, number]> = [
  [64, 48],
  [88, 60],
  [56, 44],
  [96, 52],
  [72, 48],
  [104, 60],
  [60, 44],
  [80, 56],
];

export function FinderSkeleton({ view }: { view: "icons" | "list" }) {
  if (view === "icons") {
    return (
      <SkeletonPage
        label="Loading documents"
        className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] content-start gap-x-2 gap-y-4 p-4"
      >
        {FINDER_ITEMS.map(([name, meta], i) => (
          <div key={i} className="flex min-h-28 flex-col items-center px-2 py-3">
            <Skeleton className="size-11 rounded-lg" />
            <Skeleton className="mt-3 h-3" style={{ width: name }} />
            <Skeleton className="mt-2 h-2.5" style={{ width: meta }} />
          </div>
        ))}
      </SkeletonPage>
    );
  }
  return (
    <SkeletonPage label="Loading documents" className="p-1.5">
      {FINDER_ITEMS.map(([name, meta], i) => (
        <div
          key={i}
          className="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-2 px-3 py-2 md:grid-cols-[minmax(0,1fr)_7rem_5rem]"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <Skeleton className="size-4 rounded-sm" />
            <Skeleton className="h-3" style={{ width: name }} />
          </span>
          <Skeleton className="hidden h-2.5 md:block" style={{ width: meta }} />
          <Skeleton className="ml-auto h-2.5 w-10" />
        </div>
      ))}
    </SkeletonPage>
  );
}
