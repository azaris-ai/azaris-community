// Shown in a window whose page can't be reached: Azaris Cloud, or a workspace on
// this computer. It is a data: page with no origin of its own, so it has fewer
// rights than that page. The link and the timed retry only go back to it.
'use strict'

// Not failures: -3 is a navigation this app or the page replaced, and -20 is
// one this app blocked.
const cannotReach = code => Number.isInteger(code) && code < 0 && code !== -3 && code !== -20

const escape = text => text.replace(/[&<>"']/g,char => '&#'+char.charCodeAt(0)+';')

const cloud = {title:'Can’t reach Azaris Cloud', text:'Check your internet connection. Your local agents still work.'}
const workspace = {title:'Can’t reach Azaris', text:'It may still be starting, so this page tries again on its own. If it was stopped, start it.'}

/** other is a second button. Its address is one only the window's own rules know:
 * the welcome screen, where a click starts the workspace, or the way back from Cloud. */
const offlinePage = (target, words = cloud, other) => 'data:text/html;charset=utf-8,'+encodeURIComponent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Azaris</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
:root{color-scheme:dark}
body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;text-align:center;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#141517;color:#e8edf4}
h1{margin:0 0 8px;font-size:18px}
p{max-width:360px;margin:0 0 20px;color:#9ba9bc}
a{display:inline-block;padding:8px 18px;border-radius:8px;background:#2659e3;color:#fff;text-decoration:none;font-weight:600}
a.other{margin-left:8px;background:#232730;color:#e8edf4}
a:focus-visible{outline:2px solid #79a5ff;outline-offset:3px}
</style></head><body><main>
<h1>${words.title}</h1>
<p>${words.text}</p>
<a href="${escape(target)}">Try again</a>${other ? `<a class="other" href="${escape(other.url)}"${other.popup ? ' target="_blank"' : ''}>${other.label}</a>` : ''}
</main><script>setTimeout(()=>{location.href=document.querySelector('a').href},15000)</script></body></html>`)

module.exports = {cannotReach, offlinePage, workspace}
