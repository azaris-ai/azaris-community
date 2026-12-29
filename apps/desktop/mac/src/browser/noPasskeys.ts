// No passkeys in a tab while a live view shows it. A site's passkey
// request opens Chrome's own sheet on the Mac's screen, which the view (page
// pixels only) never shows: an owner signing in from another device is stuck
// at "Verify it's you". So while a view is on
// a tab, the page is told there is no passkey here: a request fails at once,
// as if cancelled, and the site offers its other ways (password, a code).
//
// The script goes into the page's main world from the view's own CDP session
// (Page.addScriptToEvaluateOnNewDocument, runImmediately for the page already
// open). Each view adds a token; passkeys are refused while any token is
// there. When the view lets go of the tab it takes its token back out of the
// page and removes its script, so someone at the Mac gets passkeys again. On
// Your Chrome that removal matters: the extension's one debugger attachment
// per tab outlives the view while the agent holds it.
//
// What a page sees: CredentialsContainer.prototype.get/create and three
// PublicKeyCredential statics wrapped in Proxies (same name, length and
// brand check; toString and a symbol on the prototype give them away).
// Calls without publicKey (passwords, FedCM) pass through. Autofill passkey
// requests (mediation "conditional") stay pending, as they do natively, and
// go on to Chrome once the last view has gone (or end when the site aborts
// them). Cross-origin iframes (separate targets) aren't covered; same-origin
// ones are. A page restored from the back/forward cache starts with no
// views: the one still showing it adds its token again (liveView.ts).

const KEY = "azaris.liveView.noPasskeys";

/** The page script for one view: installs the wrappers once per page, then adds token. */
export function noPasskeysSource(token: string): string {
  return `(() => {
  const C = globalThis.CredentialsContainer, P = globalThis.PublicKeyCredential;
  const K = Symbol.for(${JSON.stringify(KEY)});
  if (!C) return;
  let state = C.prototype[K];
  if (!state) {
    const views = new Set(), held = [];
    // The last view has gone: autofill requests held meanwhile go on to Chrome.
    const free = () => {
      if (views.size > 0) return;
      for (const h of held.splice(0)) Reflect.apply(h.orig, h.self, h.args).then(h.res, h.rej);
    };
    state = { views, out: (t) => (views.delete(t), free()) };
    Object.defineProperty(C.prototype, K, { value: state });
    addEventListener("pageshow", (e) => e.persisted && (views.clear(), free()), true);
    const MSG = "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.";
    const wrap = (obj, name, apply) => {
      const d = obj && Object.getOwnPropertyDescriptor(obj, name);
      if (d && typeof d.value === "function") Object.defineProperty(obj, name, { ...d, value: new Proxy(d.value, { apply }) });
    };
    const block = (conditional) => (orig, self, args) => {
      const o = args[0];
      if (views.size === 0 || !(self instanceof C) || o == null || typeof o !== "object" || o.publicKey == null) return Reflect.apply(orig, self, args);
      const s = o.signal;
      if (s && s.aborted) return Promise.reject(s.reason);
      if (conditional && o.mediation === "conditional")
        return new Promise((res, rej) => {
          const h = { orig, self, args, res, rej };
          held.push(h);
          if (s) s.addEventListener("abort", () => { const i = held.indexOf(h); if (i >= 0) (held.splice(i, 1), rej(s.reason)); }, { once: true });
        });
      return Promise.reject(new DOMException(MSG, "NotAllowedError"));
    };
    wrap(C.prototype, "get", block(true));
    wrap(C.prototype, "create", block(false));
    if (P) {
      const no = (orig, self, args) => (views.size === 0 ? Reflect.apply(orig, self, args) : Promise.resolve(false));
      wrap(P, "isConditionalMediationAvailable", no);
      wrap(P, "isUserVerifyingPlatformAuthenticatorAvailable", no);
      const OFF = ["conditionalCreate", "conditionalGet", "immediateGet", "hybridTransport", "passkeyPlatformAuthenticator", "userVerifyingPlatformAuthenticator"];
      wrap(P, "getClientCapabilities", (orig, self, args) =>
        Reflect.apply(orig, self, args).then((c) => {
          if (views.size > 0 && c) for (const k of OFF) if (k in c) c[k] = false;
          return c;
        }),
      );
    }
  }
  state.views.add(${JSON.stringify(token)});
})();`;
}

/**
 * Takes one view's token back out of the page and its same-origin frames
 * (the script ran in those too): with none left, passkeys work again.
 */
export function releaseSource(token: string): string {
  return `(() => {
  const K = Symbol.for(${JSON.stringify(KEY)});
  const out = (w) => {
    try {
      const C = w.CredentialsContainer;
      const state = C && C.prototype[K];
      if (state) state.out(${JSON.stringify(token)});
      for (let i = 0; i < w.frames.length; i++) out(w.frames[i]);
    } catch {}
  };
  out(globalThis);
})();`;
}
