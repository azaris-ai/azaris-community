"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ImagePlus, SmilePlus, type LucideIcon } from "lucide-react";

import { Button } from "@/app/_components/ui/button";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "./agent-avatar";
import { AGENT_COLOR_IDS, AGENT_COLORS, parseAvatarColor } from "./agent-colors";
import { EmojiPicker } from "./emoji-picker";

// One avatar state: which face the tile shows (bot | letter | emoji |
// image) plus the color tint, the picked emoji, and a not-yet-uploaded file.
// The picker draws its own preview; on save the screen uploads a picked file
// and saves the rest. The face style is encoded in the stored color ("<id>"
// = bot, "letter:<id>" = letter — see agent-colors.ts).
export type AvatarDraft = {
  mode: "bot" | "letter" | "emoji" | "image";
  color: string;
  emoji: string;
  /** A locally picked file, not yet uploaded. */
  file: File | null;
  /** The already-saved key (editing an agent that has an image). */
  avatarKey: string;
};

export function avatarDraftFrom(agent?: {
  color?: string;
  emoji?: string;
  avatar_key?: string;
}): AvatarDraft {
  const { face, color } = parseAvatarColor(agent?.color);
  return {
    mode: agent?.avatar_key ? "image" : agent?.emoji ? "emoji" : face,
    color,
    emoji: agent?.emoji ?? "",
    file: null,
    avatarKey: agent?.avatar_key ?? "",
  };
}

/** What to save for this draft (empty string clears).
 * The bot default stores blue as "" so untouched agents keep an empty row;
 * letter mode always stores explicitly, "letter:blue" included. */
export function avatarDraftFields(d: AvatarDraft, uploadedKey?: string) {
  return {
    color:
      d.mode === "letter"
        ? `letter:${d.color}`
        : d.color === "blue"
          ? ""
          : d.color,
    emoji: d.mode === "emoji" ? d.emoji : "",
    avatar_key:
      d.mode === "image" ? (uploadedKey ?? d.avatarKey) : "",
  };
}

/** The same face as saved. A picked file is never the same. */
export function sameAvatar(a: AvatarDraft, b: AvatarDraft): boolean {
  const x = avatarDraftFields(a);
  const y = avatarDraftFields(b);
  return !(a.mode === "image" && a.file) && x.color === y.color && x.emoji === y.emoji && x.avatar_key === y.avatar_key;
}

/** Whether there is a face to save: an emoji or a picture that was not
 * chosen yet leaves the agent as it is. */
export function avatarChosen(d: AvatarDraft): boolean {
  if (d.mode === "emoji") return Boolean(d.emoji);
  if (d.mode === "image") return Boolean(d.file || d.avatarKey);
  return true;
}

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

/** Object URL for the draft's picked file, revoked on change/unmount. Kept
 * while another face is chosen, so the Image face still shows the pick. */
function usePickedFileUrl(file: File | null): string | undefined {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!file) {
      setUrl(undefined);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

const FACE = "h-14 w-14 rounded-2xl";

/** An empty face slot: the Emoji face before one is picked, the Image face
 * before an upload. */
function EmptyFace({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <div
      className={cn(
        FACE,
        "flex items-center justify-center border border-dashed border-muted-foreground/40 text-muted-foreground",
      )}
    >
      <Icon className="size-5" />
    </div>
  );
}

// The picker IS the preview: its switch shows the agent four ways (bot,
// initial, emoji, image) in the draft's color, so choosing a style means
// choosing a face you can see, and a new color retints the whole row. Under
// it sit the chosen face's options: colors for bot and letter, the emoji
// grid, or the upload.
export function AvatarPicker({
  draft,
  onChange,
  name,
  agentId,
}: {
  draft: AvatarDraft;
  onChange: (next: AvatarDraft) => void;
  /** The name as typed: the Letter face shows its initial. */
  name: string;
  /** Set for a saved agent, so an already-uploaded image can load. */
  agentId?: string;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const pickedUrl = usePickedFileUrl(draft.file);
  const hasImage = Boolean(draft.file || draft.avatarKey);

  const faces: { id: AvatarDraft["mode"]; title: string; face: ReactNode }[] = [
    {
      id: "bot",
      title: "Bot",
      face: <AgentAvatar agent={{ name, color: draft.color }} className={FACE} />,
    },
    {
      id: "letter",
      title: "Letter",
      face: (
        <AgentAvatar
          agent={{ name, color: `letter:${draft.color}` }}
          className={FACE}
          textClassName="text-xl"
        />
      ),
    },
    {
      id: "emoji",
      title: "Emoji",
      face: draft.emoji ? (
        <AgentAvatar
          agent={{ name, color: draft.color, emoji: draft.emoji }}
          className={FACE}
          textClassName="text-[28px]"
        />
      ) : (
        <EmptyFace icon={SmilePlus} />
      ),
    },
    {
      id: "image",
      title: "Image",
      face: hasImage ? (
        <AgentAvatar
          agent={{ id: agentId, name, color: draft.color, avatar_key: draft.avatarKey }}
          imageUrl={pickedUrl}
          className={FACE}
        />
      ) : (
        <EmptyFace icon={ImagePlus} />
      ),
    },
  ];

  function choose(mode: AvatarDraft["mode"]) {
    onChange({ ...draft, mode });
    // An empty Image face has nothing to show yet, so choosing it goes
    // straight to the file dialog.
    if (mode === "image" && !hasImage) fileInput.current?.click();
  }

  return (
    <div className="@container flex flex-col gap-4">
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        aria-label="Picture"
        onChange={(e) => {
          const file = e.target.files?.[0] ?? null;
          e.target.value = "";
          if (!file) return;
          if (file.size > MAX_AVATAR_BYTES) {
            setFileError("Images must be under 2MB.");
            return;
          }
          setFileError(null);
          onChange({ ...draft, mode: "image", file });
        }}
      />

      <div className="grid grid-cols-4 gap-1 rounded-xl border border-border bg-background p-1">
        {faces.map((f) => {
          const selected = draft.mode === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => choose(f.id)}
              aria-pressed={selected}
              className={cn(
                "group flex min-w-0 flex-col items-center gap-2 rounded-lg pb-2 pt-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/60",
                selected ? "bg-muted" : "hover:bg-muted/40",
              )}
            >
              <span
                className={cn(
                  "transition-opacity",
                  selected ? "opacity-100" : "opacity-60 group-hover:opacity-90",
                )}
              >
                {f.face}
              </span>
              <span
                className={cn(
                  "text-[12px]",
                  selected ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {f.title}
              </span>
            </button>
          );
        })}
      </div>

      {(draft.mode === "bot" || draft.mode === "letter") && (
        /* Fixed-count grid: the palette is spectrum-ordered with the two
           neutrals last, so it reads as one strip where the picker is wide
           (a settings card) and two tidy rows of ten where it is narrow (a
           phone, the create dialog), never a width-dependent wrap. The
           columns spread to the picker's edges, so the dots line up under
           the face switch at any width. */
        <div className="grid grid-cols-[repeat(10,1.375rem)] justify-between gap-y-3 @xl:grid-cols-[repeat(20,1.375rem)]">
          {AGENT_COLOR_IDS.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => onChange({ ...draft, color: id })}
              aria-label={`${id} icon color`}
              aria-pressed={draft.color === id}
              className={cn(
                "size-[1.375rem] rounded-full transition-transform hover:scale-110",
                AGENT_COLORS[id].swatch,
                draft.color === id &&
                  "ring-2 ring-foreground/70 ring-offset-2 ring-offset-card",
              )}
            />
          ))}
        </div>
      )}

      {draft.mode === "emoji" && (
        <div className="overflow-hidden rounded-lg border border-border">
          <EmojiPicker
            selected={draft.emoji || undefined}
            onPick={(emoji) => onChange({ ...draft, emoji })}
            className="w-full max-h-96"
          />
        </div>
      )}

      {draft.mode === "image" && (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileInput.current?.click()}
            >
              <ImagePlus className="size-3.5" />
              {hasImage ? "Replace image" : "Upload an image"}
            </Button>
            <span className="text-[12px] text-muted-foreground">
              PNG, JPG, WebP or GIF, under 2MB.
            </span>
          </div>
          {fileError && <p className="text-[12px] text-red-400">{fileError}</p>}
        </div>
      )}
    </div>
  );
}
