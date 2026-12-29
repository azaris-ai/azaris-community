// What the Cloud window's pages may do, apart from Electron so it can be tested.
// The page is remote. It works as it would in a browser, and gets nothing of
// this computer beyond that: no files, no shell and no local workspace.
'use strict'
const {BlockList, isIP} = require('node:net')

function parse(raw) {
  try {
    const url = new URL(raw)
    if (!url.username && !url.password) return url
  } catch {}
}

const stripe = ['https://checkout.stripe.com','https://billing.stripe.com']
const authHost = host => host === 'auth.azaris.ai' || /^[a-z0-9-]+\.supabase\.co$/.test(host)

/** Pages that may fill a Cloud window: this Cloud itself, and Stripe for checkout and billing. */
const ownPage = (raw, origin) => {
  const url = parse(raw)
  return url?.protocol === 'https:' && url.origin === origin
}
const topLevel = (raw, origin) => ownPage(raw,origin) || stripe.some(host => ownPage(raw,host))

// Google and Apple refuse to sign anyone in inside an app window.
function browserSignin(url) {
  if (url.protocol !== 'https:' || url.port) return false
  if (['accounts.google.com','appleid.apple.com'].includes(url.hostname)) {
    // Connecting Gmail or Drive uses the same host but returns somewhere else.
    try { return authHost(new URL(url.searchParams.get('redirect_uri') ?? 'https://auth.azaris.ai').hostname) } catch { return false }
  }
  return authHost(url.hostname) && ['/auth/v1/authorize','/authorize'].includes(url.pathname) &&
    ['google','apple'].includes(url.searchParams.get('provider'))
}

const ranges = {
  loopback:['127.0.0.0/8','0.0.0.0/8','::1/128','::/128'],
  network:['10.0.0.0/8','100.64.0.0/10','169.254.0.0/16','172.16.0.0/12','192.168.0.0/16','198.18.0.0/15','224.0.0.0/3','fc00::/7','fe80::/10','ff00::/8'],
}
function blockList(subnets) {
  const list = new BlockList()
  for (const subnet of subnets) {
    const [address,bits] = subnet.split('/')
    list.addSubnet(address,Number(bits),isIP(address) === 6 ? 'ipv6' : 'ipv4')
  }
  return list
}
const loopbackRange = blockList(ranges.loopback), localRange = blockList([...ranges.loopback,...ranges.network])

// URL already turns 127.1, 0x7f000001 and 2130706433 into 127.0.0.1.
function matches(hostname, range, names) {
  const host = hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'').toLowerCase()
  const version = isIP(host)
  return version ? range.check(host,version === 6 ? 'ipv6' : 'ipv4') : names(host)
}
const loopbackName = host => /(^|\.)localhost$/.test(host)
/** This computer, where the local workspaces run. */
const isLoopback = hostname => matches(hostname,loopbackRange,loopbackName)
/** This computer or the network it is on. */
const isLocal = hostname => matches(hostname,localRange,host =>
  loopbackName(host) || !host.includes('.') || /\.(local|localdomain|internal|lan|home|home\.arpa)$/.test(host))

/**
 * Where a link, redirect or new window goes:
 *   stay      in a Cloud window
 *   signin    to the browser through this app's own sign-in page
 *   external  to the default browser or mail app
 *   deny      nowhere
 */
function destination(raw, origin) {
  const url = parse(raw)
  if (!url) return 'deny'
  if (topLevel(raw,origin)) return 'stay'
  if (url.protocol === 'mailto:') return 'external'
  if (!['https:','http:'].includes(url.protocol) || isLoopback(url.hostname)) return 'deny'
  return browserSignin(url) ? 'signin' : 'external'
}

// Chromium's own PDF viewer, which draws a PDF inside a page. Its files are part of Electron.
const pdfViewer = ['chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/','chrome://resources/']

/** Frames, scripts, fetches and sockets inside a page. Anything on the public internet, never this computer or its network. */
function resourceAllowed(raw) {
  const url = parse(raw)
  if (!url) return false
  if (['data:','blob:','about:'].includes(url.protocol) || pdfViewer.some(prefix => url.href.startsWith(prefix))) return true
  return ['https:','wss:','http:','ws:'].includes(url.protocol) && !isLocal(url.hostname)
}

/** Microphone, notifications, copy and full screen, for this Cloud's own pages only. Never camera, screen or location. */
function permissionAllowed(permission, requester, origin, media = []) {
  if (!ownPage(requester,origin)) return false
  if (permission === 'media') return media.length > 0 && media.every(type => type === 'audio')
  return ['notifications','clipboard-sanitized-write','fullscreen'].includes(permission)
}

// macOS keeps its own answer. Refuse when it says no, or the page would record silence.
async function microphoneAllowed(preferences) {
  const status = preferences.getMediaAccessStatus('microphone')
  if (status === 'not-determined') return preferences.askForMediaAccess('microphone').catch(() => false)
  return status !== 'denied' && status !== 'restricted'
}

/** The user agent without this app's and Electron's names, so pages treat the window like Chrome. */
const browserUserAgent = ua => ua.replace(/(\(KHTML, like Gecko\)).*?( Chrome\/)/,'$1$2').replace(/ Electron\/\S+/,'')

/** The page for "azaris-…://integrations/done", which ends connecting an app in the browser. */
function connectReturn(raw, scheme) {
  const link = scheme+'://integrations/done'
  if (typeof raw !== 'string' || raw.length > 2048 || !(raw === link || raw.startsWith(link+'?')) || /[#\s]/.test(raw)) return
  const given = new URLSearchParams(raw.slice(link.length)), query = new URLSearchParams()
  if (['connected','error'].includes(given.get('status'))) query.set('status',given.get('status'))
  if (/^[a-z0-9_-]{1,64}$/.test(given.get('provider') ?? '')) query.set('provider',given.get('provider'))
  if (given.get('message')) query.set('message',given.get('message').slice(0,300))
  return '/app/integrations'+(query.size ? '?'+query : '')
}

module.exports = {ownPage, topLevel, destination, resourceAllowed, permissionAllowed, microphoneAllowed, browserUserAgent, connectReturn}
