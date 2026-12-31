import { AgentListSidebar } from '@/app/_components/shell2/agent-list-sidebar'
import { MobileAgentScreen, MobileArchivedScreen } from '@/app/_components/shell2/mobile-agent-screen'
import { MobileAgentHome, MobilePageChips, MobileWorkspaceTop } from '@/app/_components/shell2/mobile-shell'
import { WorkspaceHeader } from '@/app/_components/shell2/workspace-header'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { connectorLink } from '../connectorLinks'
import { showBrowser, useBrowserShown } from '../app/browserDock'
import { useDockCount } from '../app/desktop'
import { useTabCount } from '../app/favicon'
import { useKeyboardHeight } from '../app/keyboard'
import { useNotifier } from '../app/notifications'
import { openAgent, useOpenChat, useReadOpenChat } from '../app/openChat'
import { openOverlay } from '../app/overlays'
import { usePromptLink } from '../app/promptLink'
import { isAccountPage, pageInfo, type PageId } from '../app/pages'
import { backTo, clearQuery, getRoute, navigate, settleScreen, subscribeRoute, useRoute, type PhoneScreen } from '../app/router'
import { getState, setActive, startStore, unreadCount, useAgent, useAgents, useChats, useStatus, useStore } from '../app/store'
import { useNarrow } from '../app/useNarrow'
import { useOwnerZone } from '../app/owner'
import { useWelcome } from '../app/welcome'
import { readProgress, startingStep, type GuideStep } from '../screens/onboarding/firstRun'
import { AccountFrame } from './AccountFrame'
import { ComputerNotice } from './ComputerNotice'
import { CountBar } from './CountNotice'
import { ErrorBoundary, Notice } from './ErrorScreen'
import { FrameLoading } from './FrameLoading'
import { Overlays, Screen, usePreload } from './Screens'
import './frame.css'

const Onboarding = lazy(() => import('../screens/onboarding'))
const SetupWindows = lazy(() => import('../screens/onboarding/SetupWindows').then(m => ({ default: m.SetupWindows })))
const BrowserDock = lazy(() => import('../screens/browser'))
const reload = () => window.location.reload()

export function Frame() {
  const phase = useStore(s => s.phase)
  const height = useKeyboardHeight()
  return <div className="fr-app" style={{ height }}>
    {phase === 'loading' ? <FrameLoading/>
      : phase === 'failed' ? <Notice title="We couldn’t load your agents" text="Azaris didn’t answer just now. Nothing is lost. Check that it is running, then try again." action="Try again"
        onAction={() => void startStore(getRoute().agent)}/>
      : phase === 'moved' ? <Notice title="This workspace changed" text="Another workspace now runs at this address." action="Reload" onAction={reload}/>
      : phase === 'signed-out' ? <Notice title="You’re signed out" text="Open Azaris again to go on. Your agents keep working." action="Reload" onAction={reload}/>
      : <Workspace/>}
  </div>
}

/** The guided setup, or nothing. `undefined` until enough is known. */
function useGuide() {
  const agent = useAgent().id
  const agents = useAgents().length
  const chats = useChats(agent)
  const status = useStatus()
  // Nothing to decide with yet. The frame says what is wrong meanwhile.
  const stuck = useStore(s => s.offline || !!s.status[agent]?.problem || !!s.chatsFailed[agent])
  const managed = useStore(s => s.mode === 'managed')
  const [guide, setGuide] = useState<GuideStep | null | undefined>(() => !managed || readProgress()?.step === 'done' ? null : undefined)
  const ready = agent !== 'default' || (status && !status.problem && chats)
  useLayoutEffect(() => {
    if (guide !== undefined || !ready) return
    setGuide((status && startingStep({ managed: status.managed, configured: status.configured, agentId: agent, used: agents > 1 || !!chats?.length })) ?? null)
  }, [guide, ready])
  return [guide === undefined && stuck ? null : guide, () => setGuide(null)] as const
}

function Workspace() {
  const agent = useAgent()
  const route = useRoute()
  const narrow = useNarrow()
  const [guide, endGuide] = useGuide()
  const unread = useStore(s => s.agents.reduce((sum, a) => sum + unreadCount(s.chats[a.id]), 0))
  const waiting = useStore(s => s.agents.reduce((sum, a) => sum + (s.chats[a.id] ?? []).filter(c => c.needsYou && !c.archived && !c.unread).length, 0))
  usePromptLink()
  useAddress()
  useOpenChat()
  useReadOpenChat()
  useNotifier()
  usePreload()
  usePhoneScreen(narrow)
  useTabCount(unread)
  useDockCount(unread + waiting)
  useOwnerZone()
  useWelcome(guide === null)

  // Only an agent that Azaris runs has a browser here.
  const managed = useStore(s => s.mode === 'managed')
  const browsing = useBrowserShown(agent.id) && managed

  const account = isAccountPage(route.page)

  // What an account page covers stays as it was, to come back to.
  const under = useRef<{ page: PageId; to: string; phone?: PhoneScreen }>(undefined)
  if (!account) under.current = { page: route.page, to: window.location.pathname + window.location.search, phone: route.phone }
  function leaveAccount() {
    if (route.under) window.history.back()
    else if (under.current) navigate(under.current.to, { phone: under.current.phone })
    else openAgent(agent.id)
  }

  const leaveChatScreen = () => backTo(route.under === 'archived' ? 'archived' : 'agent')

  if (guide === undefined) return <FrameLoading/>
  if (guide) return <Suspense fallback={<FrameLoading/>}><Onboarding step={guide} onDone={endGuide}/></Suspense>
  const page = under.current?.page ?? 'chat'
  // Speak has the whole window. The chat it shows is its own.
  const speaking = page === 'speak'
  const screen = narrow ? route.phone ?? 'workspace' : 'workspace'
  const browser = browsing && !account && !speaking && <div className="tw fr-dock"><ErrorBoundary><Suspense fallback={null}>
    <BrowserDock key={agent.id} agent={agent.id} name={agent.name} phone={narrow}/>
  </Suspense></ErrorBoundary></div>
  return <>
    <div className="fr-workspace" hidden={account || speaking}>
      {!narrow ? <div className="tw fr-side"><AgentListSidebar/></div> : screen !== 'workspace' && <div className="tw fr-phone">
        {screen === 'home' ? <MobileAgentHome onOpenAgent={id => openAgent(id, 'agent')}/>
          : screen === 'agent' ? <MobileAgentScreen key={agent.id} onBack={() => backTo('home')} shortcuts={<MobilePageChips/>} onOpenArchived={() => navigate(here(), { phone: 'archived' })}/>
          : <MobileArchivedScreen key={agent.id} onBack={() => backTo('agent')}/>}
      </div>}
      <div className="fr-beside" hidden={screen !== 'workspace'}>
      <main className="fr-pane">
        <div className="tw fr-bar">{narrow ? <MobileWorkspaceTop onBack={leaveChatScreen} onConversationDeleted={leaveChatScreen} onOpenBrowser={managed ? () => showBrowser(agent.id) : undefined}/>
          : <WorkspaceHeader browserOpen={browsing} onToggleBrowser={managed ? () => showBrowser(agent.id, !browsing) : undefined}/>}</div>
        <ComputerNotice/>
        {managed && <CountBar/>}
        <div className="fr-page">{!speaking && (!account || under.current) && <Screen id={page} agent={agent.id}/>}</div>
      </main>
      {!narrow && browser}
      </div>
    </div>
    {narrow && browser}
    {speaking && <div className="fr-speak" hidden={account}><Screen id="speak" agent={agent.id}/></div>}
    {account && <AccountFrame title={pageInfo(route.page).label} back={under.current?.page === 'chat' && (!narrow || under.current.phone === 'workspace') ? 'Back to ' + agent.name : 'Back'} onBack={leaveAccount}>
      <Screen id={route.page} agent={agent.id}/>
    </AccountFrame>}
    <ErrorBoundary><Suspense fallback={null}>{['channels', 'tools', 'account'].includes(readProgress()?.step ?? '') && <SetupWindows/>}</Suspense></ErrorBoundary>
    <ErrorBoundary><Overlays/></ErrorBoundary>
  </>
}

/** The agent and the one-time options an address names. It runs before any
 * page names its chat in the address, which drops the options. */
function useAddress() {
  useLayoutEffect(() => {
    const follow = () => {
      const { agent, query } = getRoute()
      if (agent) setActive(agent)
      if (query.get('panel') === 'browser') {
        clearQuery('panel')
        showBrowser(getState().active)
      }
      const apps = /^\/app\/integrations\/?$/.test(window.location.pathname)
      const view = connectorLink(query) ?? (apps ? { kind: 'plugins' as const } : undefined)
      if (!view) return
      // Leave the address first: this runs again for every change to it.
      if (apps) navigate('/app', { replace: true })
      else clearQuery('open', 'plugins', 'talk', 'find')
      openOverlay(view)
    }
    follow()
    return subscribeRoute(follow)
  }, [])
}

const savedScreen = 'azaris.community.phone.v1'
const here = () => window.location.pathname + window.location.search

/** A phone starts on the list of agents, in the chat a link names, or where
 * this chat was left. */
function firstScreen(agents: number): PhoneScreen {
  if (getRoute().page !== 'chat') return 'workspace'
  try {
    const saved = JSON.parse(localStorage.getItem(savedScreen) ?? 'null')
    if (saved?.at === here() && ['home', 'agent', 'archived', 'workspace'].includes(saved.phone)) return saved.phone
  } catch { /* Start from the top. */ }
  return getRoute().session ? 'workspace' : agents > 1 ? 'home' : 'agent'
}

function usePhoneScreen(narrow: boolean) {
  const agents = useAgents().length
  const route = useRoute()
  const started = useRef(false)
  useLayoutEffect(() => {
    // A window made narrow keeps what it shows.
    if (narrow && !route.phone) settleScreen(started.current ? 'workspace' : firstScreen(agents))
    started.current = true
  }, [narrow, route.phone])
  useEffect(() => {
    if (!narrow || !route.phone) return
    try { localStorage.setItem(savedScreen, JSON.stringify({ at: here(), phone: route.phone })) } catch { /* This visit only. */ }
  }, [narrow, route])
}
