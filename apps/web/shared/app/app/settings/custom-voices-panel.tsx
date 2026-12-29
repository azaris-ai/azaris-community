"use client";

import Link from "next/link";
import { Check, Mic, Plus } from "lucide-react";
import { useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";

import { SettingsSection } from "./section";

// Settings → Voices: the owner's own ElevenLabs voices, for any of their
// agents. The product keeps them and their keys, and plays a sample.

export interface OwnedVoice {
  id: string;
  label: string;
  voice_id: string;
  speed: number;
  key_saved: boolean;
}

export type OwnedVoiceForm = Omit<OwnedVoice, "id"> & { id?: string; api_key: string };

const EMPTY: OwnedVoiceForm = { label: "", voice_id: "", api_key: "", speed: 1, key_saved: false };

const inputClass =
  "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-primary/60 pointer-coarse:text-[16px]";
const buttonClass =
  "rounded-lg border border-border px-3 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-50";

export function CustomVoicesPanel({
  voices,
  failed,
  onRetry,
  intro,
  introNote,
  keyNote,
  sample,
  sampleError,
  save,
  remove,
  voiceHref,
}: {
  /** Null while they load. */
  voices: OwnedVoice[] | null;
  failed?: boolean;
  onRetry?: () => void;
  intro: string;
  /** Said after where to make a voice. */
  introNote?: ReactNode;
  /** Where the key is kept. */
  keyNote: string;
  sample: (voice: OwnedVoice) => ReactNode;
  sampleError?: string | null;
  /** Both throw what went wrong, in words for the owner. */
  save: (form: OwnedVoiceForm) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Where an agent's voice is chosen. */
  voiceHref: string;
}) {
  const [form, setForm] = useState<OwnedVoiceForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [removeID, setRemoveID] = useState<string | null>(null);

  async function run(work: () => Promise<void>, done: string, fallback: string) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await work();
      setNotice({ error: false, text: done });
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error && error.message ? error.message : fallback });
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    void run(
      async () => {
        await save(form);
        setForm(null);
      },
      `${form.label.trim()} and its API key are saved. Choose this voice in Agent settings.`,
      "Could not confirm this voice was saved. Please try again.",
    );
  }

  const field = (
    key: "label" | "voice_id" | "api_key",
    label: string,
    rest: InputHTMLAttributes<HTMLInputElement>,
    note?: string,
  ) => (
    <label className="block space-y-1.5 text-xs text-muted-foreground">
      <span>{label}</span>
      <input
        className={inputClass}
        required
        disabled={busy}
        value={form![key]}
        onChange={(event) => setForm({ ...form!, [key]: event.target.value })}
        {...rest}
      />
      {note && <span className="block">{note}</span>}
    </label>
  );

  return (
    <SettingsSection title="Custom voices">
      <p className="text-sm text-muted-foreground">{intro}</p>
      <p className="mt-2 text-xs text-muted-foreground">
        Create or clone a voice in{" "}
        <a className="underline underline-offset-4" href="https://elevenlabs.io/app/voice-lab" target="_blank" rel="noreferrer">
          ElevenLabs
        </a>
        , then add its Voice ID and API key below. {introNote}
      </p>

      {failed ? (
        <div role="alert" className="mt-4 text-sm text-destructive">
          Could not load saved voices.{" "}
          <button type="button" className="underline" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : voices === null ? (
        <p className="mt-4 text-sm text-muted-foreground" role="status">
          Loading voices…
        </p>
      ) : (
        <div className="mt-5 space-y-3">
          {voices.map((voice) => (
            <div key={voice.id} className="rounded-xl border border-border p-4">
              {/* The actions drop under the name when the row is narrow (a
                  phone), so the name and key status keep their one line. */}
              <div className="flex flex-wrap items-center gap-3">
                <Mic className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-[9rem] flex-1">
                  <p className="truncate text-sm font-medium">{voice.label}</p>
                  <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                    {voice.key_saved && <Check className="size-3" />}
                    {voice.key_saved ? "ElevenLabs · API key saved" : "API key needed"}
                  </p>
                </div>
                <div className="ml-auto flex items-center gap-3">
                  {sample(voice)}
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() => {
                      setForm({ ...voice, api_key: "" });
                      setNotice(null);
                      setRemoveID(null);
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-50"
                    disabled={busy}
                    onClick={() => setRemoveID(voice.id)}
                  >
                    Remove
                  </button>
                </div>
              </div>
              {removeID === voice.id && (
                <div className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
                  Removing this voice resets any agents using it to their default voice.
                  <div className="mt-2 flex gap-3">
                    <button
                      type="button"
                      disabled={busy}
                      className="text-destructive"
                      onClick={() =>
                        void run(
                          async () => {
                            await remove(voice.id);
                            setRemoveID(null);
                            if (form?.id === voice.id) setForm(null);
                          },
                          "Voice removed. Agents that used it will use their default voice.",
                          "Could not remove this voice. Try again.",
                        )
                      }
                    >
                      Remove voice
                    </button>
                    <button type="button" disabled={busy} onClick={() => setRemoveID(null)}>
                      Keep voice
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
          {sampleError && (
            <p role="alert" className="text-xs text-destructive">
              {sampleError}
            </p>
          )}
          {voices.length === 0 && !form && (
            <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
              No custom voices yet. Your agents use their default voices.
            </p>
          )}
          {!form && (
            <button
              type="button"
              className={`${buttonClass} inline-flex items-center gap-2`}
              disabled={busy}
              onClick={() => {
                setForm(EMPTY);
                setNotice(null);
              }}
            >
              <Plus className="size-4" />
              Add custom voice
            </button>
          )}
        </div>
      )}

      {form && (
        <form onSubmit={submit} className="mt-5 space-y-4 rounded-xl border border-border bg-muted/10 p-4">
          <p className="text-sm font-medium">{form.id ? "Edit voice" : "Connect ElevenLabs voice"}</p>
          {field("label", "Voice name", { maxLength: 64, placeholder: "e.g. Alex" })}
          {field("voice_id", "ElevenLabs Voice ID", {
            placeholder: "Paste your Voice ID",
            autoCapitalize: "none",
            spellCheck: false,
          })}
          {field(
            "api_key",
            `ElevenLabs API key${form.key_saved ? " · Saved" : ""}`,
            {
              type: "password",
              autoComplete: "new-password",
              required: !form.key_saved,
              placeholder: form.key_saved ? "Leave blank to keep your saved key" : "Paste your API key",
            },
            keyNote,
          )}
          <label className="block space-y-2 text-xs text-muted-foreground">
            <span>Speaking speed · {form.speed.toFixed(2)}×</span>
            <input
              className="block w-full accent-primary"
              type="range"
              min="0.7"
              max="1.2"
              step="0.05"
              disabled={busy}
              value={form.speed}
              onChange={(event) => setForm({ ...form, speed: Number(event.target.value) })}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Saving generates a short sample to verify your key and voice. ElevenLabs usage is billed to your ElevenLabs account.
          </p>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {busy ? "Verifying and saving…" : "Save voice"}
            </button>
            <button
              type="button"
              disabled={busy}
              className={buttonClass}
              onClick={() => {
                setForm(null);
                setNotice(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {notice && (
        <p
          role={notice.error ? "alert" : "status"}
          className={`mt-4 text-sm ${notice.error ? "text-destructive" : "text-muted-foreground"}`}
        >
          {notice.text}
        </p>
      )}
      <Link href={voiceHref} className="mt-5 inline-block text-xs text-muted-foreground underline underline-offset-4">
        Choose voices in Agent settings
      </Link>
    </SettingsSection>
  );
}
