import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ChevronsUpDown, CirclePlay, ExternalLink, Monitor, Server, Sparkles } from 'lucide-react'
import { WorkspaceSwitcher as WorkspaceChoices, type WorkspaceChoice } from '@azaris/ui/workspace-switcher'
import type { Roster } from './api/types'
import { CloudMenuSection, isElectronDesktop } from './screens/settings/CloudAccess'
import './workspace-switcher.css'

type Runtime = 'local' | 'live' | 'replay'
type Destination = Runtime | 'external'
type Props = Pick<Roster, 'mode' | 'onDevice'>

const destinations = {
  local: {label:'Local', icon:<Monitor/>, description:'On-device AI and memory'},
  live: {label:'Live', icon:<Sparkles/>, description:'Your AI plan, apps and messages'},
  replay: {label:'Replay', icon:<CirclePlay/>, description:'Offline demo with sample data'},
  external: {label:'External Hermes', icon:<Server/>, description:'Your connected gateway'},
}

export function workspaceId({mode, onDevice}: Props): Destination {
  return mode === 'managed' ? (onDevice ? 'local' : 'live') : mode
}

export function WorkspaceMenu({current, onDismiss, onChoose}: {
  current: Destination
  onDismiss: () => void
  onChoose: (id: Runtime) => void
}) {
  // Desktop runs one workspace. Source checkouts can switch between modes.
  const ids: Destination[] = isElectronDesktop() ? ['live'] : ['local','live','replay']
  if (!ids.includes(current)) ids.unshift(current)
  const choices: WorkspaceChoice<Destination>[] = ids.map(id => ({id, ...destinations[id]}))
  return <>
    {ids.length > 1 && <div role="menu" aria-label="Community workspaces">
      <WorkspaceChoices label={current === 'external' ? 'Workspaces' : 'On this computer'} current={current} choices={choices} onDismiss={onDismiss}
        onChange={id => { if (id !== 'external') onChoose(id) }}/>
    </div>}
    <CloudMenuSection onDismiss={onDismiss}/>
  </>
}

export function BrowserSetup({target, back}: {target:Runtime; back:()=>void}) {
  const port = target === 'local' ? 3211 : 3210
  const url = 'http://127.0.0.1:' + port
  return <section>
    <button onClick={back} type="button"><ArrowLeft size={14}/>Workspaces</button>
    <strong>Open {destinations[target].label}</strong>
    <p>Start Docker and run this in the Azaris Community folder if {destinations[target].label} isn’t running.</p>
    <code>make {target}</code>
    {target !== 'local' && <p>Live and Replay share port 3210. This command stops the other workspace. Save your work first.</p>}
    <a href={url} target="_blank" rel="noopener noreferrer">
      Open {destinations[target].label} on port {port}<ExternalLink size={14}/>
    </a>
  </section>
}

export function WorkspaceSwitcher({compact, ...props}: Props & {compact?: boolean}) {
  const current = workspaceId(props)
  const {label,icon} = isElectronDesktop() && current === 'live'
    ? {label:'This computer', icon:<Monitor/>} : destinations[current]
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState<Runtime>()
  const visible = open || !!target
  function close() {
    setOpen(false)
    setTarget(undefined)
  }
  function choose(id: Runtime) {
    // The trusted desktop picker asks the user before any service starts.
    if (isElectronDesktop()) {
      window.open('/__azaris/workspaces/' + id, '_blank', 'noopener,noreferrer')
    } else {
      setTarget(id)
    }
  }
  useLayoutEffect(() => {
    if (!visible) return
    const dialog = panel.current!
    const anchor = button.current!
    dialog.showModal()
    const position = () => {
      const rect = anchor.getBoundingClientRect()
      dialog.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - dialog.offsetWidth - 8)) + 'px'
      dialog.style.top = Math.max(8, Math.min(rect.top - dialog.offsetHeight - 6, window.innerHeight - dialog.offsetHeight - 8)) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(dialog)
    window.addEventListener('resize',position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize',position)
      dialog.close()
      anchor.focus({preventScroll:true})
    }
  }, [visible])
  useLayoutEffect(() => {
    if (!visible) return
    const dialog = panel.current!
    dialog.querySelector<HTMLElement>(target ? 'button' : '[aria-checked=true], a')?.focus({preventScroll:true})
  }, [visible,target])

  return <>
    <button ref={button} type="button" className="fr-footer-row" aria-label={'Switch workspace, current workspace ' + label}
      aria-haspopup="dialog" aria-expanded={visible} title={'Switch workspace · ' + label} onClick={() => setOpen(true)}>
      <span>{icon}</span>{!compact && <><span className="fr-cut">{label}</span><ChevronsUpDown size={14}/></>}
    </button>
    {visible && createPortal(<dialog ref={panel} className="az-workspace-popover" aria-label="Switch workspace"
      onCancel={close} onClick={e => { if (e.target === e.currentTarget) close() }}>
      <div>{target ? <BrowserSetup target={target} back={() => {setTarget(undefined);setOpen(true)}}/>
        : <WorkspaceMenu current={current} onDismiss={close} onChoose={choose}/>}</div>
    </dialog>, document.body)}
  </>
}
