// Copy text for the customer, and say whether it worked.
//
// navigator.clipboard.writeText is the right call, but it is absent or
// refused in more places than you'd think: insecure origins, some in-app
// browsers, a document that lost focus between click and write. Every copy
// button used to swallow that failure and show nothing, so the customer
// pressed "Copy", got no reaction, and had nothing on the clipboard. This
// tries the modern API, then the old selection-based command, and reports
// the outcome so the button can say "Copied" or "Couldn't copy".

export interface ClipboardDeps {
  /** navigator.clipboard.writeText, or undefined where the API is missing. */
  writeText?: (text: string) => Promise<void>;
  /** The legacy path: select a textarea and run the copy command. */
  execCopy?: (text: string) => boolean;
}

function browserDeps(): ClipboardDeps {
  if (typeof window === "undefined") return {};
  const clipboard = window.navigator?.clipboard;
  return {
    writeText:
      clipboard && typeof clipboard.writeText === "function" && window.isSecureContext
        ? (text) => clipboard.writeText(text)
        : undefined,
    execCopy: (text) => {
      const doc = window.document;
      const area = doc.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.top = "0";
      area.style.left = "0";
      area.style.opacity = "0";
      area.style.pointerEvents = "none";
      doc.body.appendChild(area);
      const active = doc.activeElement as HTMLElement | null;
      area.focus();
      area.select();
      area.setSelectionRange(0, text.length);
      let ok = false;
      try {
        ok = doc.execCommand("copy");
      } catch {
        ok = false;
      }
      doc.body.removeChild(area);
      active?.focus?.();
      return ok;
    },
  };
}

/** copyText puts text on the clipboard and resolves true when it did. */
export async function copyText(text: string, deps: ClipboardDeps = browserDeps()): Promise<boolean> {
  if (deps.writeText) {
    try {
      await deps.writeText(text);
      return true;
    } catch {
      // Fall through to the selection path.
    }
  }
  if (deps.execCopy) {
    try {
      return deps.execCopy(text);
    } catch {
      return false;
    }
  }
  return false;
}
