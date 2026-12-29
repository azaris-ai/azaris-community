import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, LoaderCircle, Maximize2, X } from 'lucide-react'
import { useModalBox } from '../../ui'
import { leadsHere, ownAddress, pageDocument } from './pageDocument'
import type { Page as PageText } from './pages'
import './page.css'

// A small page the agent wrote into its reply: a chart, a calculator, a
// table you can sort. It runs in a frame that is not part of this app: it has
// no access to it, no cookies and no way out. The frame's own policy lets it
// load nothing, and the app's policy keeps it from going anywhere else. A link
// in it is only a request, which the owner answers. In Chrome the frame has an
// address of its own (ownAddress), unless another program answers there: then
// it is shown only if the owner says so. The same goes when it doesn't open
// there, because some programs can't be told from nobody. A page that left its
// frame, or that never showed up, is closed: nothing useful is left in it then.

type Gone = 'left' | 'lost'
const risk = 'Shown anyway, it could pass what’s in it on to a website.'
const patience = 10_000 // for a page to show up in its frame, in ms

const names = ['background', 'foreground', 'muted', 'muted-foreground', 'border', 'card', 'primary']

function colours() {
  const style = getComputedStyle(document.documentElement)
  return names.map(n => `--${n}:${style.getPropertyValue('--' + n).replace(/[<>{};]/g, '')};`).join('')
}

function Frame({ page, plain, height, onHeight, onLink, onLoad, onLeft }: {
  page: PageText; plain: boolean; height?: number; onHeight?: (height: number) => void; onLink: (url: URL) => void; onLoad?: () => void; onLeft: (why: Gone) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [own] = useState(() => plain ? '' : ownAddress())
  // The frame says when a page is there. A load it says nothing about is another address.
  const unsaid = useRef(0)
  const here = useRef(false)
  const latest = useRef({ onHeight, onLink, onLeft })
  latest.current = { onHeight, onLink, onLeft }
  const doc = useMemo(() => pageDocument(page.html, colours(), !!own), [page.html, own])
  const text = useRef(doc)
  text.current = doc
  useEffect(() => {
    let late = 0
    function hear({ source, origin, data }: MessageEvent) {
      if (!source || source !== frame.current?.contentWindow || origin !== (own || 'null') || !data || typeof data !== 'object') return
      if (data.type === 'azaris-page:empty' && own) {
        unsaid.current--
        frame.current.contentWindow.postMessage(text.current, own)
        late ||= window.setTimeout(() => { if (!here.current) latest.current.onLeft('lost') }, patience)
      }
      if (data.type === 'azaris-page:here') { unsaid.current--; here.current = true }
      if (data.type === 'azaris-page:height' && Number.isFinite(data.height)) latest.current.onHeight?.(Math.min(Math.max(data.height, 120), 1600))
      if (data.type === 'azaris-page:link' && typeof data.url === 'string' && data.url.length < 2048) {
        try {
          const url = new URL(data.url)
          if (/^https?:$/.test(url.protocol)) latest.current.onLink(url)
        } catch { /* Not an address. */ }
      }
    }
    window.addEventListener('message', hear)
    return () => { window.removeEventListener('message', hear); clearTimeout(late) }
  }, [own])
  function loaded() {
    unsaid.current++
    setTimeout(() => { if (frame.current && unsaid.current > 0) latest.current.onLeft(here.current ? 'left' : 'lost') }, 1500)
    onLoad?.()
  }
  // With an address of its own the page is another site than the app, so
  // allow-same-origin only lets it be that. What it stores goes with the window.
  // Each address takes a process, so a page far up the chat waits.
  const place = own ? { src: own + '/page-frame.html', sandbox: 'allow-scripts allow-same-origin allow-downloads allow-forms', credentialless: '', loading: 'lazy' as const } : { srcDoc: doc, sandbox: 'allow-scripts allow-downloads allow-forms' }
  return <iframe key={own && doc} ref={frame} title={page.title} {...place} referrerPolicy="no-referrer" onLoad={loaded} style={{ height }}/>
}

const LinkConfirm = ({ url, onDone }: { url: URL; onDone: () => void }) => <div className="cv-page-link" role="alertdialog" aria-label="Open link">
  <span className="az-truncate">The page wants to open <b>{url.host}</b></span>
  <button type="button" onClick={onDone}>Cancel</button>
  <button type="button" onClick={() => { window.open(url.href, '_blank', 'noopener,noreferrer'); onDone() }}><ExternalLink size={12}/>Open</button>
</div>

function FullScreen({ page, plain, onClose, onLeft }: { page: PageText; plain: boolean; onClose: () => void; onLeft: (why: Gone) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [link, setLink] = useState<URL>()
  useModalBox(box, onClose)
  return createPortal(<div ref={box} className="cv-page-full" role="dialog" aria-modal="true" aria-label={page.title} tabIndex={-1}>
    <header><strong className="az-truncate">{page.title}</strong><small>Made by your agent</small>
      <button type="button" aria-label="Close" onClick={onClose}><X size={16}/></button></header>
    {link && <LinkConfirm url={link} onDone={() => setLink(undefined)}/>}
    <Frame page={page} plain={plain} onLink={setLink} onLeft={onLeft}/>
  </div>, document.body)
}

export function Page({ page }: { page: PageText }) {
  const [height, setHeight] = useState(360)
  const [loaded, setLoaded] = useState(false)
  const [full, setFull] = useState(false)
  const [link, setLink] = useState<URL>()
  const [left, setLeft] = useState<Gone>()
  // Where the page is shown: at an address of its own, or plainly in the app.
  const [way, setWay] = useState<'' | 'own' | 'plain' | 'taken'>('')
  useEffect(() => {
    if (way) return
    let current = true
    const own = ownAddress()
    if (!own) setWay('plain')
    else void leadsHere(own).then(ok => { if (current) setWay(ok ? 'own' : 'taken') })
    return () => { current = false }
  }, [way])
  const shown = way === 'own' || way === 'plain'
  const leave = (why: Gone) => { setLeft(why); setFull(false); setLink(undefined) }
  const showPlain = () => { setLeft(undefined); setLoaded(false); setWay('plain') }
  const astray = left === 'lost' && way === 'own'
  return <figure className="cv-page">
    <figcaption><strong className="az-truncate">{page.title}</strong><small>Made by your agent</small>
      {!left && shown && <button type="button" aria-label="Open full screen" title="Open full screen" onClick={() => setFull(true)}><Maximize2 size={14}/></button>}</figcaption>
    {link && <LinkConfirm url={link} onDone={() => setLink(undefined)}/>}
    {left ? <p className="cv-page-left">{left === 'left' ? 'This page tried to go somewhere else, so it was closed.' : 'This page didn’t open.'} {astray && `Another program on this computer may be using port ${location.port || 80} too. ${risk} `}<button type="button" onClick={() => { setLeft(undefined); setLoaded(false); if (way === 'own') setWay('') }}>Show again</button>{astray && <> <button type="button" onClick={showPlain}>Show it anyway</button></>}</p> : way === 'taken' ? <p className="cv-page-left">
      Another program on this computer uses port {location.port || 80} too, so this page can’t be kept apart. {risk} <button type="button" onClick={() => setWay('')}>Try again</button> <button type="button" onClick={showPlain}>Show it anyway</button></p> : <div style={{ height }}>
      {shown && <Frame page={page} plain={way === 'plain'} height={height} onHeight={setHeight} onLink={setLink} onLoad={() => setLoaded(true)} onLeft={leave}/>}
      {!loaded && <span><LoaderCircle className="cv-spin" size={16}/></span>}
    </div>}
    {full && shown && <FullScreen page={page} plain={way === 'plain'} onClose={() => setFull(false)} onLeft={leave}/>}
  </figure>
}
