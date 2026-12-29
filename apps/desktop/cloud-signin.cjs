// Signing in to Azaris Cloud through the owner's browser. Main process only.
//
// Any program on this computer can claim this app's links. So the link that
// comes back carries a code, worth nothing without the verifier kept here in
// memory, and this app trades the two for the one-time token it opens in its
// window. The state ties the link to a sign-in this app started.
//
// A Cloud from before codes puts the token itself in the link. That is taken
// only when Cloud itself says it has no codes, asked before the browser opens.
// Once a code was asked for, a link with a token is refused.
const {createHash, randomBytes} = require('node:crypto')

const exchangePath = '/api/device-link/exchange'
// What a Cloud without the exchange answers. The exchange never does: it needs no session.
const noCodes = new Set([401,404,405])

const post = (request,origin,body,ms) => request(origin+exchangePath,{
  method:'POST', headers:{'Content-Type':'application/json', Accept:'application/json'},
  body:JSON.stringify(body), credentials:'omit', redirect:'error', signal:AbortSignal.timeout(ms),
})

/**
 * Whether Cloud trades codes. No answer counts as yes, so someone who can only
 * break the connection can't bring the token link back.
 */
async function takesCodes(request,origin) {
  try { return !noCodes.has((await post(request,origin,{},5000)).status) } catch { return true }
}

function newAttempt(signin,codes) {
  if (!codes) return {state:signin.prefix+randomBytes(24).toString('base64url'), verifier:null}
  const verifier = randomBytes(32).toString('base64url')
  return {state:signin.codePrefix+createHash('sha256').update(verifier).digest('base64url'), verifier}
}

/** The Cloud page that signs the window in with a token, after asking "Continue as …?". */
function callbackPath(hash,email) {
  if (typeof hash !== 'string' || typeof email !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(hash) || email.length > 254 ||
      !/^[^@\s\x00-\x1f\x7f]+@[^@\s\x00-\x1f\x7f]+$/.test(email)) return
  return '/api/auth/callback?'+new URLSearchParams({token_hash:hash,type:'magiclink',email})
}

/** What a link for this attempt carries: {code}, or {path} from a Cloud without codes. Undefined for any other link. */
function parseLink(raw,{state,verifier},scheme) {
  // Match the literal authority and empty path before URL normalization.
  const prefix = scheme+'://signin?'
  if (typeof raw !== 'string' || raw.length > (verifier ? 5120 : 2048) || !raw.startsWith(prefix) || /[#\s]/.test(raw)) return
  const query = new URLSearchParams(raw.slice(prefix.length))
  if (query.get('s') !== state) return
  if (verifier) {
    const names = [...query.keys()].sort().join()
    const code = query.get('code')
    return (names === 'code,s' || names === 'code,email,s') && code && code.length <= 4096 ? {code} : undefined
  }
  if (query.size !== 4 || query.get('type') !== 'magiclink') return
  const path = callbackPath(query.get('token_hash'),query.get('email'))
  return path && {path}
}

/** Trades a code for {path}. {failed:'expired'} when Cloud refused it, {failed:'unanswered'} when trying again may work. */
async function exchange(request,origin,code,verifier) {
  try {
    const response = await post(request,origin,{code,code_verifier:verifier},30_000)
    if (response.status === 400) return {failed:'expired'}
    if (response.status !== 200) return {failed:'unanswered'}
    const body = await response.json()
    const path = body?.type === 'magiclink' && callbackPath(body.token_hash,body.email)
    return path ? {path} : {failed:'unanswered'}
  } catch { return {failed:'unanswered'} }
}

module.exports = {takesCodes, newAttempt, parseLink, exchange}
