// @ts-expect-error It ships no types.
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { leadsHere, ownAddress, pageDocument } from './pageDocument'

it('puts the policy and the lock before anything the agent wrote', () => {
  const page = pageDocument('<!DOCTYPE html><html><head><title>Mine</title></head><p>Hi</p><b><template shadowrootmode="closed"></template></b></html>', '--border:#222;')
  const mine = page.indexOf('<title>Mine')
  for (const part of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", 'trusted-types default', 'RTCPeerConnection', 'MutationObserver']) {
    expect(page.indexOf(part)).toBeGreaterThan(0)
    expect(page.indexOf(part)).toBeLessThan(mine)
  }
  expect(page.match(/<!doctype/gi)).toHaveLength(1)
  // Markup can't hide a frame where the lock doesn't see it.
  expect(page).not.toContain('shadowrootmode')
  // The lock must not end its own script.
  expect(page.slice(0, mine).match(/<\/script/gi)).toHaveLength(1)
})

it('leaves no <link> to load, and other text alone', () => {
  const page = pageDocument('<link rel="prerender" href="http://x/"><LINK\nrel=prerender><link/><script>for(i=0;i<links.length;i++);</script>', '')
  expect(page.slice(page.indexOf('</script>'))).toBe('</script><meta rel="prerender" href="http://x/"><meta\nrel=prerender><meta/><script>for(i=0;i<links.length;i++);</script>')
})

it('leaves no frame to load either', () => {
  const page = pageDocument('<iframe src="http://x/"></iframe><FRAMESET><frame src=x><p>framed</p>', '', true)
  expect(page.slice(page.indexOf('</script>'))).toBe('</script><meta src="http://x/"></iframe><meta><frame src=x><p>framed</p>')
  expect(page).not.toContain('<base')
})

it('gives each page an address of its own in Chrome only', () => {
  const at = { port: '3210' }
  const chrome = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36'
  expect(ownAddress(at, chrome)).toMatch(/^http:\/\/page-[0-9a-f]{24}\.localhost:3210$/)
  expect(ownAddress(at, chrome)).not.toBe(ownAddress(at, chrome))
  expect(ownAddress(at, 'Mozilla/5.0 Gecko/20100101 Firefox/146.0')).toBe('')
})

it('asks who answers at a page’s address before the page goes there', async () => {
  const refused = Object.assign(new TypeError('Failed to fetch')), late = new DOMException('late', 'TimeoutError')
  const answers = (...list: (Error | string)[]) => (async (address: string) => {
    expect(address).toBe('http://[::1]:3210/page-frame.html')
    const next = list.shift()!
    if (typeof next !== 'string') throw next
    return new Response(next)
  }) as unknown as typeof fetch
  const own = 'http://page-0123456789abcdef01234567.localhost:3210'
  expect(await leadsHere(own, answers(refused))).toBe(true)
  expect(await leadsHere(own, answers(late))).toBe(false)
  expect(await leadsHere(own, answers('', 'postMessage({ type: \'azaris-page:empty\' })'))).toBe(true)
  expect(await leadsHere(own, answers('', '<h1>Another app</h1>'))).toBe(false)
  expect(await leadsHere(own, answers('', refused))).toBe(false)
})

// What needs a real browser is in scripts/page_sandbox.cjs.
it('makes no link by a call and asks before one opens', async () => {
  const said: unknown[] = []
  const { window } = new JSDOM(pageDocument('<a id="a" href="https://example.com/">x</a><a id="b" href="#c">y</a>', ''), {
    runScripts: 'dangerously',
    beforeParse(w: Record<string, unknown>) {
      w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
      w.postMessage = (m: unknown) => { said.push(m) }
    },
  })
  const { document } = window
  for (const node of [document.createElement('link'), document.createElement('LINK'), document.createElementNS('http://www.w3.org/1999/xhtml', 'x:link'), document.createElement('iframe')]) expect(node.localName).toBe('meta')
  const ask = { type: 'azaris-page:link', url: 'https://example.com/' }
  const links = () => said.splice(0).filter(m => (m as { type: string }).type === ask.type)
  links()
  document.getElementById('a')!.click()
  expect(links()).toEqual([ask])
  const loose = document.createElement('a')
  loose.href = ask.url
  loose.dispatchEvent(new window.MouseEvent('click', { metaKey: true }))
  expect(links()).toEqual([ask])
  // A made-up press never has a key held, so it can't open a tab.
  let held
  document.getElementById('b')!.addEventListener('click', (e: MouseEvent) => { held = e.metaKey })
  document.getElementById('b')!.dispatchEvent(new window.MouseEvent('click', { metaKey: true, bubbles: true }))
  expect(held).toBe(false)
  expect(links()).toEqual([])
})
