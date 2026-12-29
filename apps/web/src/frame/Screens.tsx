import { lazy, Suspense, useEffect, type ComponentType } from 'react'
import { closeOverlay, useOverlay } from '../app/overlays'
import type { PageId } from '../app/pages'
import { SkeletonLines } from '../ui'
import { DeleteAgent, NewAgent } from './AgentDialogs'
import { ErrorBoundary } from './ErrorScreen'

// Every page is its own file, loaded when it is opened. Folders do not import
// from each other's page: they meet here.

const files = {
  chat: () => import('../screens/conversation'),
  // The same file, so a conversation out loud goes on from one to the other.
  speak: () => import('../screens/conversation').then(m => ({ default: m.SpeakScreen })),
  updates: () => import('../screens/updates'),
  review: () => import('../screens/review'),
  documents: () => import('../screens/documents'),
  routine: () => import('../screens/routines'),
  memories: () => import('../screens/memories'),
  files: () => import('../screens/files'),
  skills: () => import('../screens/skills'),
  activity: () => import('../screens/activity'),
  terminal: () => import('../screens/terminal'),
  logs: () => import('../screens/logs'),
  usage: () => import('../screens/usage'),
  settings: () => import('../screens/settings'),
  'agent-settings': () => import('../screens/settings/agent'),
} satisfies Record<Exclude<PageId, 'channels'>, () => Promise<{ default: ComponentType }>>

const screens = new Map(Object.entries(files).map(([id, load]) => [id, lazy(load as () => Promise<{ default: ComponentType }>)]))
const Integrations = lazy(() => import('../screens/integrations'))
const Channels = lazy(() => import('../screens/channels'))

/** Fetch the pages once the first one is up, so opening one does not wait. */
export function usePreload() {
  useEffect(() => {
    const timer = setTimeout(() => {
      for (const load of [...Object.values(files), () => import('../screens/integrations'), () => import('../screens/channels')]) load().catch(() => {})
    }, 1500)
    return () => clearTimeout(timer)
  }, [])
}

export function Screen({ id, agent }: { id: PageId; agent: string }) {
  const Page = screens.get(id)!
  return <ErrorBoundary at={agent + id}>
    <Suspense fallback={<SkeletonLines label="Loading" className="fr-screen-loading"/>}><Page/></Suspense>
  </ErrorBoundary>
}

/** The window over the frame, if one is open. */
export function Overlays() {
  const view = useOverlay()
  if (!view) return null
  if (view.kind === 'create-agent') return <NewAgent/>
  if (view.kind === 'delete-agent') return <DeleteAgent key={view.agent} id={view.agent}/>
  return <ErrorBoundary at={view.kind}>
    <Suspense fallback={<div className="ui-overlay"><div className="ui-backdrop" aria-hidden onClick={closeOverlay}/><p className="fr-sr" role="status">Loading</p></div>}>
      {view.kind === 'talk' ? <Channels view={view}/> : <Integrations view={view}/>}
    </Suspense>
  </ErrorBoundary>
}
