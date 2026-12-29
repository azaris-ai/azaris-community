import { ArrowLeft, ArrowRight, Crosshair, Globe, Keyboard, Loader2, Plus, RotateCw, X } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { keptHere, keyInput, modifiers } from './keys'
import { openBrowser, toAddress, type BrowserTab, type Input, type LiveBrowser, type LiveMessage } from './live'

/** Nobody looks for this long: let go of it, so the browser can close. */
const hiddenFor = 60_000
const buttons = ['left', 'middle', 'right']
const trouble: Record<string, string> = {
  unresponsive: 'This tab isn’t responding. Reload it to try again (what was typed and not saved may be lost), or close it.',
  crashed: 'This tab crashed. Reload it to try again, or close it.',
}

type Question = Extract<LiveMessage, { type: 'dialog' }>
type List = { options: { label: string; disabled?: boolean }[]; index: number; x: number; y: number }

/** The agent's browser, to watch and to use. */
export function LiveView({ agent, name, fill }: { agent: string; name: string; fill?: boolean }) {
  const live = useRef<LiveBrowser>(undefined)
  const [attempt, setAttempt] = useState(0)
  const [away, setAway] = useState(false)
  const [ended, setEnded] = useState<string>()
  const [note, setNote] = useState<string>()
  const [frame, setFrame] = useState<{ data: string; width: number; height: number }>()
  const [tabs, setTabs] = useState<BrowserTab[]>([])
  const [following, setFollowing] = useState(true)
  const [health, setHealth] = useState('ok')
  const [question, setQuestion] = useState<Question>()
  const [list, setList] = useState<List>()
  const [address, setAddress] = useState<string>()
  const stage = useRef<HTMLDivElement>(null)
  const phoneKeys = useRef<HTMLTextAreaElement>(null)
  const pressed = useRef({ x: 0, y: 0 })

  useEffect(() => {
    if (away) return
    setEnded(undefined); setNote(undefined); setHealth('ok'); setQuestion(undefined); setList(undefined)
    const mine = openBrowser(agent, message => {
      switch (message.type) {
        case 'frame': setFrame(message); setNote(undefined); break
        case 'tabs': setTabs(message.tabs ?? []); setFollowing(!!message.following); setList(undefined); break
        case 'health': setHealth(message.state); break
        case 'error': setNote(message.message); break
        case 'dialog': setQuestion(message.kind ? message : undefined); break
        case 'select': setList({ options: message.options ?? [], index: message.index ?? 0, ...pressed.current }); break
      }
    }, error => { setEnded(error?.message ?? 'The browser closed.'); setFrame(undefined); setTabs([]) })
    live.current = mine
    return () => mine.close()
  }, [agent, attempt, away])

  useEffect(() => {
    let timer: number | undefined
    const look = () => {
      window.clearTimeout(timer)
      if (document.hidden) timer = window.setTimeout(() => setAway(true), hiddenFor)
      else setAway(false)
    }
    document.addEventListener('visibilitychange', look)
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', look) }
  }, [])

  const send = (input: Input) => live.current?.send(input)
  const shown = tabs.find(t => t.active)
  const url = shown && shown.url !== 'about:blank' ? shown.url : ''
  const again = () => setAttempt(n => n + 1)

  function answer(ok: boolean, text?: string) {
    send({ type: 'dialog', ok, text })
    setQuestion(undefined)
  }
  function choose(index: number) {
    send({ type: 'select', index })
    setList(undefined)
    stage.current?.focus()
  }

  return <div className={cn('flex min-h-0 flex-col overflow-hidden bg-black', fill ? 'flex-1' : 'rounded-xl border border-border')}>
    <div className="flex shrink-0 items-center gap-1 bg-card px-1.5 pt-1.5">
      <div role="tablist" aria-label="Tabs" className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map(tab => <div key={tab.id} ref={tab.active ? activeTab : undefined} className={cn('group flex h-7 min-w-20 max-w-40 flex-1 items-center rounded-t-lg pl-2.5 pr-1 text-[12px]', tab.active ? 'bg-muted/60 text-foreground' : 'text-muted-foreground hover:bg-muted/30')}>
          <button type="button" role="tab" aria-selected={!!tab.active} title={tab.title || tab.url} onClick={() => send({ type: 'tab', id: tab.id })} className="min-w-0 flex-1 truncate text-left">{tabName(tab)}</button>
          <button type="button" aria-label={'Close ' + tabName(tab)} onClick={() => send({ type: 'close', id: tab.id })} className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-muted"><X className="size-3"/></button>
        </div>)}
      </div>
      <Tool label="New tab" onClick={() => send({ type: 'new' })} disabled={!!ended}><Plus/></Tool>
    </div>
    <div className="flex shrink-0 items-center gap-0.5 border-b border-border bg-muted/40 px-1.5 py-1">
      <Tool label="Back" onClick={() => send({ type: 'nav', action: 'back' })} disabled={!shown}><ArrowLeft/></Tool>
      <Tool label="Forward" onClick={() => send({ type: 'nav', action: 'forward' })} disabled={!shown}><ArrowRight/></Tool>
      <Tool label="Reload" onClick={() => send({ type: 'nav', action: 'reload' })} disabled={!shown}><RotateCw/></Tool>
      <form className="mx-1 min-w-0 flex-1" onSubmit={e => {
        e.preventDefault()
        const to = address?.trim()
        if (to) send({ type: 'nav', action: 'go', url: toAddress(to) })
        setAddress(undefined)
        stage.current?.focus()
      }}>
        <input aria-label="Address" placeholder="Search or type a web address" value={address ?? url} disabled={!!ended} spellCheck={false} autoComplete="off" autoCapitalize="off"
          onFocus={e => { setAddress(url); const field = e.currentTarget; requestAnimationFrame(() => field.select()) }} onBlur={() => setAddress(undefined)} onChange={e => setAddress(e.target.value)}
          className="h-7 w-full rounded-md border border-border bg-background/60 px-2.5 text-[12px] text-foreground outline-none focus:border-primary/50"/>
      </form>
      {!following && !ended && <Tool label={`Show the tab ${name} is using`} onClick={() => send({ type: 'follow' })}><Crosshair/></Tool>}
      {fill && <Tool label="Keyboard" onClick={() => phoneKeys.current?.focus()}><Keyboard/></Tool>}
    </div>
    {trouble[health] && !ended && <div role="alert" className="flex shrink-0 items-center gap-3 border-b border-border bg-amber-500/10 px-3 py-1.5 text-[12px] text-amber-200">
      <span className="min-w-0 flex-1">{trouble[health]}</span>
      <Plain onClick={() => send({ type: 'nav', action: 'reload' })}>Reload</Plain>
      {shown && <Plain onClick={() => send({ type: 'close', id: shown.id })}>Close tab</Plain>}
    </div>}
    <div className={cn('relative w-full overflow-hidden', fill && 'min-h-0 flex-1')} style={fill ? undefined : { aspectRatio: `${frame?.width ?? 1280} / ${frame?.height ?? 800}` }}>
      {frame && <Stage {...{ stage, frame, send, fill }} label={`${name}’s browser`} onPress={at => { pressed.current = at; setList(undefined) }}/>}
      {!frame || ended ? <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black px-6 text-center text-[13px] text-muted-foreground">
        {ended ? <><Globe className="size-6 opacity-50"/><p>{ended}</p><Plain onClick={again}>Open again</Plain></>
          : <><Loader2 className="size-5 animate-spin"/>{note && <p>{note}</p>}</>}
      </div> : note && <p role="status" className="absolute inset-x-0 bottom-0 bg-black/80 px-3 py-1.5 text-center text-[12px] text-muted-foreground">{note}</p>}
      {question && <PageQuestion key={question.message} {...question} onAnswer={answer}/>}
      {list && <div className="absolute inset-0" onPointerDown={e => { if (e.target === e.currentTarget) setList(undefined) }}>
        <div role="listbox" aria-label="Options" tabIndex={-1} ref={box => box?.querySelector<HTMLElement>('[aria-selected=true]')?.focus()} onKeyDown={e => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setList(undefined); stage.current?.focus() }
          else if (step) {
            e.preventDefault()
            const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
            all[all.indexOf(document.activeElement as HTMLButtonElement) + step]?.focus()
          }
        }} className="absolute max-h-[60%] min-w-36 max-w-[70%] overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-xl"
          style={{ ...(list.x > .5 ? { right: `${(1 - list.x) * 100}%` } : { left: `${list.x * 100}%` }), ...(list.y > .5 ? { bottom: `${(1 - list.y) * 100}%` } : { top: `${list.y * 100}%` }) }}>
          {list.options.map((option, i) => <button key={i} type="button" role="option" aria-selected={i === list.index} disabled={option.disabled} onClick={() => choose(i)}
            className="block w-full truncate rounded-md px-2.5 py-1.5 text-left text-[12px] text-foreground hover:bg-muted/60 focus:bg-muted/60 focus:outline-none disabled:opacity-40 aria-selected:font-semibold">{option.label || '\u00a0'}</button>)}
        </div>
      </div>}
    </div>
    {/* Raises a phone's keyboard. What is typed goes on as text. */}
    {fill && <textarea ref={phoneKeys} aria-hidden tabIndex={-1} autoCapitalize="off" autoComplete="off" spellCheck={false} className="fixed left-0 top-0 size-px opacity-0"
      onChange={e => { if (e.target.value) send({ type: 'text', text: e.target.value }); e.target.value = '' }}
      onKeyDown={e => {
        if (e.key !== 'Enter' && e.key !== 'Backspace') return
        e.preventDefault()
        send(keyInput(e)); send(keyInput(e, true))
      }}/>}
  </div>
}

const activeTab = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
const tabName = (tab: BrowserTab) => tab.title || (tab.url === 'about:blank' || !tab.url ? 'New tab' : tab.url)

/** The page itself: a picture that takes clicks, keys and the wheel. */
function Stage({ stage, frame, send, onPress, label, fill }: {
  stage: React.RefObject<HTMLDivElement | null>; frame: { data: string; width: number; height: number }; label: string; fill?: boolean
  send: (input: Input) => void; onPress: (at: { x: number; y: number }) => void
}) {
  const down = useRef<{ touch?: boolean; button?: string; count?: number; at: { x: number; y: number }; px: number; py: number; moved?: boolean }>(undefined)
  const click = useRef({ time: 0, x: 0, y: 0, count: 0 })
  const moved = useRef(0)
  const latest = useRef({ send, frame })
  latest.current = { send, frame }

  function place(e: { clientX: number; clientY: number }) {
    const box = stage.current!.getBoundingClientRect()
    const part = (n: number) => Math.min(1, Math.max(0, n || 0))
    return { x: part((e.clientX - box.left) / box.width), y: part((e.clientY - box.top) / box.height) }
  }
  const mouse = (event: string, at: { x: number; y: number }, more: object = {}) => send({ type: 'mouse', event, ...at, ...more })

  // React's own wheel listener can't keep the page around it still.
  useEffect(() => {
    const el = stage.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const lines = e.deltaMode === 1 ? 16 : 1
      latest.current.send({ type: 'mouse', event: 'mouseWheel', ...place(e), deltaX: e.deltaX * lines, deltaY: e.deltaY * lines, modifiers: modifiers(e) })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  function press(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault()
    stage.current!.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const at = place(e)
    onPress(at)
    const from = { at, px: e.clientX, py: e.clientY }
    if (e.pointerType === 'touch') { down.current = { touch: true, ...from }; return }
    const last = click.current, now = Date.now()
    const count = now - last.time < 400 && Math.abs(at.x - last.x) < .01 && Math.abs(at.y - last.y) < .01 ? last.count + 1 : 1
    click.current = { time: now, ...at, count }
    down.current = { button: buttons[e.button] ?? 'left', count, ...from }
    mouse('mousePressed', at, { button: down.current.button, clickCount: Math.min(count, 3), modifiers: modifiers(e) })
  }
  function move(e: ReactPointerEvent<HTMLDivElement>) {
    const held = down.current
    if (held?.touch) { // a finger scrolls
      const dx = held.px - e.clientX, dy = held.py - e.clientY
      if (!held.moved && Math.abs(dx) + Math.abs(dy) < 5) return
      const scale = frame.width / stage.current!.getBoundingClientRect().width
      Object.assign(held, { moved: true, px: e.clientX, py: e.clientY })
      mouse('mouseWheel', held.at, { deltaX: dx * scale, deltaY: dy * scale })
      return
    }
    if (e.pointerType === 'touch' || Date.now() - moved.current < 40) return
    moved.current = Date.now()
    mouse('mouseMoved', place(e), { button: held?.button ?? 'none', modifiers: modifiers(e) })
  }
  function release(e: ReactPointerEvent<HTMLDivElement>) {
    const held = down.current
    down.current = undefined
    if (!held || held.moved) return
    if (held.touch) mouse('mousePressed', held.at, { button: 'left', clickCount: 1 })
    mouse('mouseReleased', held.touch ? held.at : place(e), { button: held.button ?? 'left', clickCount: Math.min(held.count ?? 1, 3), modifiers: modifiers(e) })
  }

  return <div ref={stage} tabIndex={0} role="application" aria-label={label} className={cn('touch-none select-none outline-none', fill ? 'max-h-full w-full' : 'size-full')}
    style={fill ? { aspectRatio: `${frame.width} / ${frame.height}` } : undefined}
    onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={() => { down.current = undefined }} onContextMenu={e => e.preventDefault()}
    onKeyDown={e => { if (keptHere(e)) return; e.preventDefault(); e.stopPropagation(); if (!e.nativeEvent.isComposing) send(keyInput(e)) }}
    onKeyUp={e => { if (keptHere(e)) return; e.stopPropagation(); send(keyInput(e, true)) }}
    onPaste={e => { const text = e.clipboardData.getData('text'); e.preventDefault(); if (text) send({ type: 'text', text: text.slice(0, 10_000) }) }}>
    <img src={'data:image/jpeg;base64,' + frame.data} alt="" draggable={false} className="pointer-events-none size-full"/>
  </div>
}

function PageQuestion({ kind, message, value, onAnswer }: Question & { onAnswer: (ok: boolean, text?: string) => void }) {
  const [text, setText] = useState(value ?? '')
  return <div className="absolute inset-0 flex items-start justify-center bg-black/50 p-4">
    <form role="alertdialog" aria-label="The page asks" className="w-full max-w-sm rounded-xl border border-border bg-card p-4 shadow-xl" onSubmit={e => { e.preventDefault(); onAnswer(true, text) }}>
      <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-[13px] text-foreground">{message}</p>
      {kind === 'prompt' && <input aria-label="Your answer" autoFocus value={text} onChange={e => setText(e.target.value)} className="mt-3 h-8 w-full rounded-md border border-border bg-background px-2.5 text-[13px] text-foreground outline-none"/>}
      <div className="mt-4 flex justify-end gap-2"><Plain onClick={() => onAnswer(false)}>Cancel</Plain><Plain submit>OK</Plain></div>
    </form>
  </div>
}

const Plain = ({ onClick, submit, children }: { onClick?: () => void; submit?: boolean; children: ReactNode }) =>
  <button type={submit ? 'submit' : 'button'} onClick={onClick} className="shrink-0 rounded-md border border-border bg-muted/40 px-3 py-1 text-[12px] font-medium text-foreground transition-colors hover:bg-muted">{children}</button>

const Tool = ({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) =>
  <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-40 [&_svg]:size-3.5">{children}</button>
