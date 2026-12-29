import lock from './pageLock.js?raw'

// The document a page the agent wrote runs in.

const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types default"

const base = `html{box-sizing:border-box;background:var(--background);color:var(--foreground);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}` +
  `*,*::before,*::after{box-sizing:inherit}body{margin:0;padding:12px}a{color:var(--primary)}`

// A <link> or a frame loads the moment it is parsed, before the lock could take
// it out. Another element that does nothing stands in for it.
const loads = /<(?:link|iframe|frameset|fencedframe)(?=[\t\n\f\r />])/gi

/** Chrome connects to an address before it asks whether a frame may go there.
 * Only a page with an address of its own can be kept from trying, so in Chrome
 * each page gets one: page-frame.html on a name that leads back to this
 * computer. It is another site than the app, and no two pages share one. */
export function ownAddress(at: { port: string } = location, browser = navigator.userAgent) {
  if (!/Chrom(e|ium)\//.test(browser)) return ''
  const name = [...crypto.getRandomValues(new Uint8Array(12))].map(n => n.toString(16).padStart(2, '0')).join('')
  return `http://page-${name}.localhost:${at.port || 80}`
}

/** Whether such an address leads to Azaris. Chrome looks for it on [::1] before
 * 127.0.0.1, and Azaris only listens on the second: any other program that has
 * the same port there would be handed the page. One that lets no other site
 * read it, or that hangs up, looks like nobody. Then the page doesn't open
 * there, and Page.tsx offers to show it plainly. */
export async function leadsHere(own: string, get: typeof fetch = fetch) {
  const { port } = new URL(own), address = `http://[::1]:${port || 80}/page-frame.html`
  const ask = (mode: RequestMode) => get(address, { mode, credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(3000) })
  try { await ask('no-cors') } catch (e) { return (e as Error).name !== 'TimeoutError' /* Nobody is there. */ }
  // An SSH tunnel can lead from there to Azaris too.
  try { const there = await ask('cors'); return there.ok && (await there.text()).includes('azaris-page:empty') } catch { return false }
}

/** The policy comes before anything the agent wrote, whatever tags that has.
 * The base makes a link to a part of the page (#totals) stay in the page. */
export function pageDocument(html: string, colours: string, own = false) {
  return `<!doctype html>${own ? '' : '<base href="about:srcdoc">'}<meta http-equiv="Content-Security-Policy" content="${policy}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<style>:root{color-scheme:dark;--accent:var(--primary);--radius:10px;${colours}}${base}</style><script>${lock}</script>` + html.replace(/^\s*<!doctype[^>]*>/i, '').replace(loads, '<meta').replace(/shadowrootmode/gi, 'data-mode')
}
