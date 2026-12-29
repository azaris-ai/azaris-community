import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle } from 'lucide-react'
import { PlanRow, SETTINGS_BUTTON_SM, SourceState } from '@/app/app/settings/ai-model-parts'
import { ConnectBox, PRIMARY_BUTTON, Step, StepLink, StepList, StepsPending } from '@/app/app/settings/connect-steps'
import { agentFetch, get } from '../../api/client'
import { ModelMark } from '../../ModelMark'

// The Claude plan signs in through Claude Code, which runs beside the agent.

type Action = 'start' | 'code' | 'cancel'

export async function claudeSignIn(action: Action, attempt: string, signal?: AbortSignal, code?: string) {
  const res = await agentFetch('/api/subscriptions/claude-plan/sign-in', {
    method: 'POST', cache: 'no-store', signal, keepalive: action === 'cancel',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({action, attempt, code: action === 'code' ? code : undefined}),
  })
  if (!res.ok) throw Error(res.status === 409 ? 'The agent is busy or the sign-in expired. Try again.' :
    action === 'code' ? 'Claude didn’t accept that code. Start again.' : 'The Claude sign-in couldn’t start. Try again.')
  const data = await res.json()
  if (action === 'start') {
    const link = new URL(data.url)
    if (!['https://claude.ai','https://platform.claude.com','https://console.anthropic.com'].includes(link.origin)
      || link.username || link.password || link.pathname !== '/oauth/authorize' || !link.search || link.hash) {
      throw Error('Claude didn’t return a valid sign-in link.')
    }
    return link.href
  }
  if (!data.ok) throw Error('The Claude sign-in didn’t finish.')
}

export function NativePlan({ name, saved, busy, onConnected, onDisconnect }: {
  name: string; saved: boolean; busy: boolean; onConnected: () => void; onDisconnect: () => void
}) {
  const [connected, setConnected] = useState(saved)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    get<{ connected: boolean }>('/api/subscriptions/claude-plan', { signal: controller.signal }).then(plan => setConnected(plan.connected), () => {})
    return () => controller.abort()
  }, [saved, busy])
  return <><PlanRow mark={<ModelMark provider="claude-plan" badge/>} title="Claude plan" state={<SourceState connected={connected}/>} actions={<>
    <button type="button" className={SETTINGS_BUTTON_SM} disabled={busy} onClick={() => setOpen(true)}>{connected ? 'Reconnect' : 'Connect Claude'}</button>
    {connected && <button type="button" className={SETTINGS_BUTTON_SM} disabled={busy} onClick={onDisconnect}>Disconnect</button>}
  </>}>
    {connected ? 'Claude models run on your plan.' : 'Have Claude Pro or Max? Sign in and Claude models run on your plan.'}
  </PlanRow>
  {open && <NativePlanDialog name={name} onClose={() => setOpen(false)} onConnected={() => { setOpen(false); setConnected(true); onConnected() }}/>}</>
}

/** Claude shows a code to paste here. */
export function NativePlanDialog({ name, onClose, onConnected }: { name: string; onClose: () => void; onConnected: () => void }) {
  const attempt = useRef('')
  const pending = useRef<AbortController | undefined>(undefined)
  const [link, setLink] = useState('')
  const [code, setCode] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [round, retry] = useState(0)
  const latest = useRef(onConnected)
  latest.current = onConnected

  function done() {
    attempt.current = ''
    latest.current()
  }
  useEffect(() => {
    const id = crypto.randomUUID()
    const controller = pending.current = new AbortController()
    const { signal } = controller
    attempt.current = id
    setError('')
    setLink('')
    const fail = (text: string) => { if (!signal.aborted) { setLink(''); setError(text) } }
    claudeSignIn('start', id, signal).then(url => {
      if (signal.aborted || !url) return
      setLink(url)
    }, () => fail(`The Claude sign-in couldn’t start. Try again once ${name} is idle.`))
    return () => {
      controller.abort()
      if (attempt.current === id) void claudeSignIn('cancel', id).catch(() => {})
    }
  }, [round])

  async function submit(e: FormEvent) {
    e.preventDefault()
    const { signal } = pending.current!
    if (!code.trim() || sending) return
    setSending(true)
    setCode('')
    try {
      await claudeSignIn('code', attempt.current, signal, code.trim())
      if (!signal.aborted) return done()
    } catch {
      if (signal.aborted) return
      setLink('')
      setError('Claude didn’t connect. Check the code and that your plan is Pro or Max, then start again.')
    }
    setSending(false)
  }

  return <div className="tw"><ConnectBox title="Connect Claude" busy={sending} error={error} onClose={onClose}
    description={`Sign in with the Claude account on your Pro or Max plan. ${name} then runs on Claude.`}>
    <StepList>
      {link ? <>
        <Step index={1} title="Open Claude and approve the sign-in"><StepLink href={link}>Open Claude</StepLink></Step>
        <Step index={2} title="Paste the code Claude shows you">
          <form className="flex gap-2" onSubmit={e => void submit(e)}>
            <input type="password" aria-label="Authentication code" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={512}
              placeholder="Authentication code" disabled={sending} value={code} onChange={e => setCode(e.target.value)}
              className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-[13px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/40 focus:border-primary/60 pointer-coarse:text-[16px]"/>
            <button type="submit" className={PRIMARY_BUTTON} disabled={!code.trim() || sending}>{sending && <LoaderCircle className="size-3.5 animate-spin"/>}Connect</button>
          </form>
        </Step>
      </> : <StepsPending waiting={!error} text="Starting the Claude sign-in..." onRetry={() => {
        // Starting replaces the old attempt. Cancelling it now could end the new one.
        attempt.current = ''
        retry(n => n + 1)
      }}/>}
    </StepList>
  </ConnectBox></div>
}
