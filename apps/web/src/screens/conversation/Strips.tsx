import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { ProviderIssueBanner, StatusBanner } from '@/app/_components/agent-banners'
import { RestartResumeStrip } from '@/app/_components/chat-resume-strip'
import type { AgentStatus, MessageError, Status } from '../../api/types'
import { link, pagePath } from '../../app/router'
import { readStatus } from '../../app/store'

// The lines between the top bar and the messages, for what the owner has to
// know about this chat before writing in it.

const said: Partial<Record<AgentStatus, [tone: 'info' | 'warn' | 'error', text: string]>> = {
  provisioning: ['info', 'Starting up. This takes about a minute.'],
  starting: ['info', 'Starting up. This takes about a minute.'],
  restarting: ['info', 'Restarting the agent…'],
  stopping: ['info', 'Stopping the runtime…'],
  stopped: ['warn', 'This agent is stopped. Start it from Settings → Actions.'],
  idle: ['info', 'Not started yet. Start it from Settings → Actions.'],
  failed: ['error', 'The agent failed to start. Restart it from Settings → Actions. If it fails again, check the AI model in Settings.'],
}

const locks: Partial<Record<AgentStatus, string>> = {
  restarting: 'Restarting agent...', provisioning: 'Starting agent...', starting: 'Starting agent...', stopping: 'Stopping agent...',
}
/** Why nothing can be sent while the agent comes up or goes down. */
export const lockedBy = (state?: AgentStatus) => state && locks[state]

const inline = 'font-medium underline underline-offset-2 hover:opacity-80'

/** Why the agent can't be reached, when it can't. */
export function AgentStrip({ agent, state, status, lost, busy }: { agent: string; state?: AgentStatus; status: Status; lost: boolean; busy: boolean }) {
  if (lost) return <StatusBanner tone="info" busy>
    {busy ? 'Connection lost. Your message may still be processing.' : 'Azaris is offline. Check that it is running.'} Reconnecting…</StatusBanner>
  if (status.managed && !status.configured && (!state || state === 'idle')) return <StatusBanner tone="info">
    Not started yet: it needs an AI model first.{' '}<a className={inline} {...link(pagePath('agent-settings', agent) + '#ai-model')}>Connect one</a></StatusBanner>
  const known = state && said[state]
  if (known) return <StatusBanner tone={known[0]} busy={!!lockedBy(state)}>{known[1]}</StatusBanner>
  if (status.connected) return null
  if (status.managed && !status.problem) return <StatusBanner tone="info" busy>{said.starting![1]}</StatusBanner>
  return <StatusBanner tone="error">{status.problem ?? 'Can’t reach your agent. Check that it is running.'}{' '}
    <button type="button" className={inline} onClick={() => readStatus(agent)}>Retry</button></StatusBanner>
}

/** When a reply that hit a usage limit goes on: a time today, a date later. */
export function continuesLabel(at: number, now = Date.now()) {
  if (at <= now) return 'Continues automatically in a moment'
  const date = new Date(at), time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return 'Continues automatically ' + (at - now < 864e5 ? 'at ' : `on ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at `) + time
}

function useCancel(cancel: () => Promise<unknown>, done?: () => void) {
  const [state, setState] = useState<'busy' | 'failed'>()
  return {
    busy: state === 'busy', error: state === 'failed' ? 'Couldn’t cancel. Try again.' : null,
    cancel() {
      setState('busy')
      cancel().then(done, () => setState('failed'))
    },
    reset: () => setState(undefined),
  }
}

/** What went wrong with the last reply, and the way to fix it. */
export function IssueStrip({ error, continuesAt, onCancel, onDismiss }: {
  error: MessageError; continuesAt?: number; onCancel: () => Promise<unknown>; onDismiss: () => void
}) {
  const { busy, error: failed, cancel, reset } = useCancel(onCancel, () => reset())
  const passing = error.code === 'rate_limited' || error.code === 'provider_outage'
  return <ProviderIssueBanner onDismiss={onDismiss} onCancelAutoContinue={continuesAt ? cancel : undefined} cancelBusy={busy} cancelError={failed} issue={{
    code: error.code ?? '', severity: passing ? 'degraded' : 'blocked', headline: error.message, detail: error.fix ?? '',
    actionLabel: error.action?.label, actionHref: error.action?.href, autoContinue: continuesAt ? continuesLabel(continuesAt) : undefined,
  }}/>
}

/** A reply that a restart cut off. The server goes on with it by itself. */
export function ResumeStrip({ onCancel }: { onCancel: () => Promise<unknown> }) {
  const { busy, error, cancel } = useCancel(onCancel)
  return <RestartResumeStrip onCancel={cancel} busy={busy} error={error}/>
}

export const StartedBy = ({ name }: { name: string }) =>
  <StatusBanner tone="warn" icon={<Sparkles className="size-3.5 shrink-0"/>}>Started by {name}</StatusBanner>
