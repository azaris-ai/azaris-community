// The app's own pages. They load from azaris-app://<page set>/ because file://
// has no special powers in this app (see the fuses in packaging.cjs), so it
// can't read inside app.asar. Only the files listed here are served, and only
// to the session that asks for its set, so no workspace or Cloud page can load
// one.
'use strict'
const {readFile} = require('node:fs/promises')
const {join} = require('node:path')

const scheme = 'azaris-app'
const types = {html:'text/html', js:'text/javascript', css:'text/css', svg:'image/svg+xml'}
const pages = {
  picker:{
    'index.html':'picker/index.html', 'picker.js':'picker/picker.js', 'style.css':'picker/style.css',
    'azaris.svg':'dist/azaris.svg',
  },
}

/** Once, before the app is ready. A standard scheme has a real origin, so 'self' works in the pages' CSP. */
const registerScheme = protocol => protocol.registerSchemesAsPrivileged([{scheme, privileges:{standard:true, secure:true}}])

const pageURL = (set, query) => scheme+'://'+set+'/index.html'+(query ? '?'+new URLSearchParams(query) : '')

/** The file a request names, or undefined. Anything after ? is for the page. */
function fileFor(set, raw) {
  const prefix = scheme+'://'+set+'/'
  if (!Object.hasOwn(pages,set) || typeof raw !== 'string' || !raw.startsWith(prefix)) return
  const name = raw.slice(prefix.length).split(/[?#]/)[0]
  if (Object.hasOwn(pages[set],name)) return pages[set][name]
}

async function serve(set, request) {
  const file = request.method === 'GET' ? fileFor(set,request.url) : undefined
  if (!file) return new Response('Not found',{status:404})
  try {
    return new Response(await readFile(join(__dirname,file)),{headers:{
      'content-type':types[file.split('.').pop()]+'; charset=utf-8', 'x-content-type-options':'nosniff',
    }})
  } catch { return new Response('Not found',{status:404}) }
}

function servePages(session, set) {
  if (!session.protocol.isProtocolHandled(scheme)) session.protocol.handle(scheme,request => serve(set,request))
}

module.exports = {registerScheme, servePages, serve, pageURL}
