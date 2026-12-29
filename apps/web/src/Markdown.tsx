import { memo, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Check, Copy, Image } from 'lucide-react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { copyText } from './app/copyText'
import { navigate } from './app/router'
import { openAction, appLink, linkAction } from './replyLinks'
import { repairPipeTables } from '@/lib/markdown-tables'
import { getState } from './app/store'
import 'highlight.js/styles/github-dark.css'
import './markdown.css'

// An agent's writing, drawn the way hosted draws it.

type Node = { type: string; value?: string; children?: Node[] }

/** Agents end a line with one new line, which Markdown would join. Keep it. */
const keepLines = () => function walk(node: Node) {
  node.children = node.children?.flatMap(child => {
    if (child.type !== 'text' || !child.value!.includes('\n')) { walk(child); return [child] }
    return child.value!.split(/\r?\n/).flatMap((value, i) => [...(i ? [{ type: 'break' }] : []), ...(value ? [{ type: 'text', value }] : [])])
  })
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const box = useRef<HTMLPreElement>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  return <div className="md-code">
    <pre ref={box}>{children}</pre>
    <button type="button" aria-label="Copy code" title="Copy code" onClick={() => {
      void copyText((box.current?.textContent ?? '').replace(/\n$/, '')).then(setCopied)
    }}>{copied ? <Check size={13}/> : <Copy size={13}/>}</button>
  </div>
}

/** A link in an agent's or the owner's words. */
export function TextLink({ href, buttons, children }: { href?: string; buttons?: boolean; children?: ReactNode }) {
  const link = appLink(href), action = linkAction(href)
  // Its button is under the reply, so here it is only words.
  if (buttons && action) return typeof children === 'string' && /^https?:\/\//.test(children) ? null : <>{children}</>
  if (link) return <a href={link.href} onClick={e => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    action ? openAction(action, getState().active) : navigate(link.href)
  }}>{children}</a>
  return /^(https?:\/\/|mailto:|tel:)/i.test(href ?? '') ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <>{children}</>
}

/** A footnote's number, or the arrow back from the note. Another reply can
 * have a note 1 too, so look only in this text. */
const NoteLink = ({ href, id, label, children }: { href: string; id?: string; label?: string; children?: ReactNode }) =>
  <a href={href} id={id} aria-label={label} onClick={e => {
    e.preventDefault()
    const place = [...e.currentTarget.closest('.az-markdown')?.querySelectorAll('[id]') ?? []].find(x => x.id === decodeURIComponent(href.slice(1)))
    place?.scrollIntoView({ block: 'center' })
  }}>{children}</a>

/** A picture an agent links to. The owner asks for it, because the address can
 * carry private text to the website it is on. */
export function LinkedPicture({ src, alt }: { src?: string; alt?: string }) {
  const [state, setState] = useState<'waiting' | 'shown' | 'failed'>('waiting')
  let url: URL | undefined
  try { url = new URL(src ?? '') } catch { /* A path on the agent's own computer. */ }
  if (!url || !/^https?:$/.test(url.protocol)) return <>{alt}</>
  if (state === 'shown') return <img src={url.href} alt={alt ?? ''} title={alt} referrerPolicy="no-referrer" onError={() => setState('failed')}/>
  return <button type="button" className="md-picture" onClick={e => {
    e.preventDefault() // It can sit in a link.
    state === 'failed' ? window.open(url.href, '_blank', 'noopener,noreferrer') : setState('shown')
  }}><Image size={16}/><span>{alt || 'Picture'} <small>{state === 'failed' ? `Couldn’t load it here. Open it on ${url.host}` : `Show picture from ${url.host}`}</small></span></button>
}

const link = (buttons?: boolean): Components['a'] => ({ href, id, children, 'aria-label': label }) => href?.startsWith('#user-content-fn')
  ? <NoteLink href={href} id={id} label={label}>{children}</NoteLink>
  : <TextLink href={href} buttons={buttons}>{children}</TextLink>

const components: Components = {
  img: ({ src, alt }) => <LinkedPicture key={String(src)} src={typeof src === 'string' ? src : undefined} alt={alt}/>,
  a: link(),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => <div className="md-table"><table>{children}</table></div>,
  input: ({ checked, type }) => type === 'checkbox' ? <input type="checkbox" checked={!!checked} readOnly aria-label={checked ? 'Done' : 'Not done'}/> : null,
}
const withButtons: Components = { ...components, a: link(true) }

// Code colours are loaded with the first text that holds a code block.
type Highlight = typeof import('rehype-highlight').default
let highlight: Highlight | undefined
let loading: Promise<void> | undefined
const waiting = new Set<() => void>()
const listen = (update: () => void) => { waiting.add(update); return () => { waiting.delete(update) } }

function useHighlight(content: string) {
  const plugin = useSyncExternalStore(listen, () => highlight, () => undefined)
  const needed = /```|~~~/.test(content)
  useEffect(() => {
    if (needed && !plugin) loading ??= import('rehype-highlight').then(m => {
      highlight = m.default
      waiting.forEach(update => update())
    }).catch(() => { loading = undefined })
  }, [needed, plugin])
  return needed && plugin ? [plugin] : []
}

export const Markdown = memo(function Markdown({ content, buttons }: {
  content: string
  /** The reply draws a button for each link that opens something here. */
  buttons?: boolean
}) {
  return <ReactMarkdown remarkPlugins={[remarkGfm, keepLines]} rehypePlugins={useHighlight(content)}
    components={buttons ? withButtons : components}>{repairPipeTables(content)}</ReactMarkdown>
})
