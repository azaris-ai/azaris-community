import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ExternalLink, Loader2, MessageSquareText, Plus } from 'lucide-react'
import { accountName, type Account, type Act, type AppAgent, type AppSpec, type Toolkit } from './api'
import { AgentAvatar } from '@/app/_components/shell2/agent-avatar'
import { useAppContext } from '@/app/_hooks/app-context'
import { AccessSwitch, agentRole } from '@/app/app/integrations/agent-access'
import { cardButton, Code, TextField } from '@/app/app/integrations/card-parts'
import { mainAgentId } from '@/lib/main-agent'
import { cn } from '@/lib/utils'
import { composioApps } from './composioApps'
import { joinPhrases, type Tile, type Via } from './catalog'
import {
  accountBox, accountEdit, AccountHead, actionRow, AllowSwitch, AlwaysList, Bad, box, cardBody, CheckButton, choice, CopyLine, DevicePanel, DisconnectButton, Fields, formBody, Good, hasCheck, lastChecked,
  openLater, OutLink, plainSteps, Problem, SaveButton, SignInPanel, Spin, text, useBusy, useDevice, useFields, useSignIn, type CardProps,
} from './parts'

// One card for each way an app connects. What it says about an app comes from
// the server's catalog.

const ready = 'Your agents can use it from their next message.'

/** The server's words, where [words](https://…) is a link. */
const Say = ({ words: line }: { words: string }) => line.split(/(\[[^\]]+\]\(https:[^)\s]+\))/).map((part, i) => {
  const [, words, href] = part.match(/^\[(.+)\]\((.+)\)$/) ?? []
  return href ? <OutLink key={i} href={href} className={text.inline}>{words}</OutLink> : part
})

function How({ spec }: { spec: AppSpec }) {
  const { how = [], link, kind, scopes } = spec
  const oauth = kind === 'oauth'
  const lines = how.map((line, i) => <p key={i} className={oauth ? text.how : text.note}><Say words={line}/>{i === how.length - 1 && link && oauth && <> <OutLink href={link.url} className={text.inline}>{link.label}</OutLink></>}</p>)
  if (kind === 'device') return <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-[12px] leading-relaxed text-muted-foreground"><MessageSquareText className="mt-0.5 size-4 shrink-0"/><span>{how.join(' ')}</span></div>
  return <><Steps spec={spec}/>{lines}{scopes && <p data-scopes="" className="flex flex-wrap gap-1">{scopes.map(s => <Code key={s}>{s}</Code>)}</p>}</>
}

const Steps = ({ spec }: { spec: AppSpec }) => spec.steps ? <ol className={cn(plainSteps, spec.ownApp && 'gap-1.5 pl-5 text-[12.5px] leading-5 text-muted-foreground')}>{spec.steps.map(step => {
  const [before, copy] = step.split('{return}')
  return <li key={step}><Say words={before}/>{copy !== undefined && spec.return && <div className="mt-1.5"><CopyLine text={spec.return}/></div>}</li>
})}</ol> : null

/** An app's switch. Before it is connected, the choice goes along with the key. */
const Switches = ({ spec, account, form, act }: { spec: AppSpec; account?: Account; form?: ReturnType<typeof useFields>; act: Act }) => {
  const on = account ? !!account.allow : !!form?.allow
  return spec.switch ? <AllowSwitch label={spec.switch.label} help={on ? spec.switch.on : spec.switch.off} on={on}
    change={async next => { if (account) await act({ action: 'switch', account: account.id, on: next }); else form?.setAllow(next) }}/> : null
}

/** An app with one key, or a few fields. */
export function KeyCard({ spec, accounts: [account], act, agents, lend }: CardProps & { lend?: Account[] }) {
  const form = useFields(spec, account)
  const { busy, error, setError, run } = useBusy()
  const [saved, setSaved] = useState(false)
  // A calendar can sign in with the password of a mailbox at the same place.
  const [from, setFrom] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (form.missing && !from) { setError(form.missing); return }
    setSaved(false)
    if (await run('save', () => act({ action: 'connect', ...(account ? { account: account.id } : { app: spec.id }), ...(from ? { from } : {}), ...(!account && form.allow ? { on: true } : {}), values: form.values }))) { form.clear(); setSaved(true) }
  }
  return <form className={cardBody} onSubmit={e => void submit(e)}>
    {saved && <Good>Saved. {ready}</Good>}
    {error && <Bad>{error}</Bad>}
    {account && <Problem account={account}/>}
    {account && !!spec.how && <p className={cn(text.note, 'text-muted-foreground')}>Last checked: {lastChecked(account)}.</p>}
    <How spec={spec}/>
    {!!lend?.length && <div className="grid gap-2 rounded-lg border border-border px-3 py-2.5" role="radiogroup" aria-label="How to sign in">
      {lend.map(a => <label key={a.id} className={choice}><input type="radio" className="mt-[3px] shrink-0 accent-primary" name="from" checked={from === a.id} disabled={!!busy} onChange={() => { setFrom(a.id); form.set('email', a.values?.email ?? '') }}/>Use my iCloud Mail sign-in ({a.values?.email})</label>)}
      <label className={choice}><input type="radio" className="mt-[3px] shrink-0 accent-primary" name="from" checked={!from} disabled={!!busy} onChange={() => setFrom('')}/>Paste an app-specific password</label>
    </div>}
    <Fields spec={from ? { ...spec, fields: spec.fields?.filter(f => !f.secret) } : spec} form={form} disabled={!!busy}/>
    {spec.link && <OutLink href={spec.link.url}>{spec.link.label}</OutLink>}
    <Switches spec={spec} account={account} form={form} act={act}/>
    <Fields after spec={spec} form={form} disabled={!!busy}/>
    <div className={cn(actionRow, 'pt-1')}>
      <SaveButton busy={busy === 'save'} disabled={!!busy}>{!account ? 'Connect' : account.reconnect ? 'Reconnect' : spec.how ? 'Verify and save' : 'Save changes'}</SaveButton>
      {account && !!spec.how && <CheckButton account={account} act={act} run={run} busy={busy}/>}
      {account && <DisconnectButton account={account} act={act} name={spec.name} run={run} busy={busy}/>}
    </div>
    {account && <AlwaysList account={account} act={act} agents={agents}/>}
  </form>
}

/** More accounts than the app's card has room for: an upgrade kept what each
 * agent had. Every one can still be checked, changed and disconnected. */
export function EachAccount({ spec, accounts, act, children }: CardProps & { children: (account: Account) => ReactNode }) {
  const [open, setOpen] = useState<string | null>(null)
  const { busy, error, run } = useBusy()
  return <div className={cardBody}>
    {error && <Bad>{error}</Bad>}
    <p className={text.note}>Your agents had their own {spec.name} connections, so there {accounts.length === 2 ? 'are two' : `are ${accounts.length}`} here. Keep the ones you use, and choose below which agents use them.</p>
    {accounts.map(account => <div key={account.id} data-account={account.id} className={accountBox}>
      <AccountHead account={account} spec={spec} act={act} editing={open === account.id} onEdit={() => setOpen(open === account.id ? null : account.id)}>
        <CheckButton small account={account} act={act} run={run} busy={busy}/>
        <DisconnectButton small account={account} act={act} name={accountName(account, spec)} run={run} busy={busy}/>
      </AccountHead>
      {open === account.id && <div className={accountEdit}>{children(account)}</div>}
    </div>)}
  </div>
}

/** An app with several accounts, each with its own key or code. */
export function SeveralCard({ spec, accounts, act, agents, agent }: CardProps) {
  const [open, setOpen] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const { busy, error, run } = useBusy()
  const noun = spec.noun ?? 'account'
  const adding = open === 'new' || !accounts.length
  const done = () => { setOpen(null); setSaved(true) }
  const edit = (id: string | null) => { setSaved(false); setOpen(id) }
  return <div className={cardBody}>
    {saved && <Good>Saved. {ready}</Good>}
    {error && <Bad>{error}</Bad>}
    {!!accounts.length && <p className={text.note}>{spec.more ?? (spec.id === 'github' ? `Repositories under another GitHub user or organization? Add that account too, up to ${spec.max}. Each has its own token${agents.length > 1 ? ', and you choose which agents use it' : ''}.`
      : `More than one ${noun}? Add each one here, up to ${spec.max}.`)}</p>}
    {accounts.map(account => <div key={account.id} data-account={account.id} className={accountBox}>
      <AccountHead account={account} spec={spec} act={act} editing={open === account.id} onEdit={() => edit(open === account.id ? null : account.id)}>
        {hasCheck(spec) && <CheckButton small account={account} act={act} run={run} busy={busy}/>}
        <DisconnectButton small account={account} act={act} name={accountName(account, spec)} run={run} busy={busy}/>
      </AccountHead>
      <Switches spec={spec} account={account} act={act}/>
      <AlwaysList account={account} act={act} agents={agents}/>
      {open === account.id && <div className={accountEdit}><AccountForm spec={spec} account={account} act={act} agents={agents} agent={agent} onDone={done}/></div>}
    </div>)}
    {adding ? <div className={accounts.length ? accountBox : undefined}>
      {!!accounts.length && <p className="text-[13px] font-medium text-foreground">Add another {noun}</p>}
      <AccountForm spec={spec} act={act} agents={agents} agent={agent} another={!!accounts.length} onDone={done} onCancel={accounts.length ? () => edit(null) : undefined}/>
    </div> : accounts.length >= spec.max ? <p className={text.note}>That&apos;s the most {spec.name} {noun}s you can connect. Disconnect one to add another.</p>
      : <button type="button" className={cn(cardButton.plain, 'w-fit')} onClick={() => edit('new')}><Plus className="size-3.5"/>Add another {noun}</button>}
  </div>
}

function AccountForm({ spec, account, act, agents, agent, another, onDone, onCancel }: {
  spec: AppSpec; account?: Account; act: Act; agents: AppAgent[]; agent: AppAgent; another?: boolean; onDone: () => void; onCancel?: () => void
}) {
  const form = useFields(spec, account)
  const { busy, error, setError, run } = useBusy()
  const device = useDevice(act)
  const [label, setLabel] = useState('')
  // Another account usually belongs to some of the agents.
  const [use, setUse] = useState<Record<string, boolean>>()
  const target = account ? { account: account.id } : { app: spec.id, agent: agent.id, ...(label.trim() ? { label } : {}), ...(form.allow ? { on: true } : {}) }
  const access = use && { later: use.later ?? true, agents: Object.fromEntries(agents.map(a => [a.id, use[a.id] ?? true])) }
  const waiting = !!device.device
  useEffect(() => { if (device.done) onDone() }, [device.done])
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (form.missing) { setError(form.missing); return }
    if (spec.kind === 'device') { await device.start({ ...target, values: form.values }); return }
    if (await run('save', async () => {
      const { account: id } = await act({ action: 'connect', ...target, values: form.values })
      if (access && id) await act({ action: 'access', account: id, access })
    })) onDone()
  }
  const failed = error || device.error
  return <form className={formBody} onSubmit={e => void submit(e)}>
    {failed && <Bad>{failed}</Bad>}
    <How spec={spec}/>
    {!account && (another || spec.id === 'github') && <TextField label="Name" hint="Optional" name="label" placeholder={spec.example && 'e.g. ' + spec.example} value={label} onChange={value => setLabel(value.slice(0, 40))}>
      <span className={text.note}>What you and your agents call this {spec.noun ?? 'account'}.{spec.id === 'github' && ' Its GitHub username is added once it connects.'}</span></TextField>}
    <Fields spec={spec} form={form} disabled={!!busy || waiting}/>
    {spec.link && <OutLink href={spec.link.url}>{spec.link.label}</OutLink>}
    {!account && <Switches spec={spec} form={form} act={act}/>}
    {another && spec.kind === 'key' && agents.length > 1 && <WhoCanUse name={spec.name} agents={agents} use={use ?? {}} disabled={!!busy} onChange={setUse}/>}
    <DevicePanel name={spec.name} flow={device}/>
    {!waiting && <div className={cn(actionRow, 'pt-1')}>
      <SaveButton busy={!!busy || !!device.busy}>{account ? spec.kind === 'device' ? 'Sign in again' : hasCheck(spec) ? 'Verify and save' : 'Save changes' : 'Connect'}</SaveButton>
      {onCancel && <button type="button" className={cardButton.plain} onClick={onCancel}>Cancel</button>}
    </div>}
  </form>
}

function WhoCanUse({ name, agents, use, disabled, onChange }: { name: string; agents: AppAgent[]; use: Record<string, boolean>; disabled: boolean; onChange: (use: Record<string, boolean>) => void }) {
  const all = useAppContext().agents, main = mainAgentId(all)
  const flip = (id: string, label: string) => <AccessSwitch label={`This ${name} account for ${label}`} on={use[id] ?? true} disabled={disabled} onChange={on => onChange({ ...use, [id]: on })}/>
  const row = 'flex items-center gap-3 px-3.5 py-2'
  return <fieldset className="grid min-w-0 gap-1.5"><legend className="mb-1.5 text-[12px] font-medium text-muted-foreground">Which agents can use it</legend>
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/40">
      {all.filter(a => agents.some(x => x.id === a.id)).map(a => { const role = agentRole(a, main); return <li key={a.id} className={row}>
        <AgentAvatar agent={a} className={cn('h-7 w-7 rounded-[9px] transition-opacity', use[a.id] === false && 'opacity-50')} textClassName="text-[12px]"/>
        <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] font-medium text-foreground">{a.name}</span>{role && <span className="block truncate text-[12px] text-muted-foreground">{role}</span>}</span>{flip(a.id, a.name)}</li> })}
      <li className={cn(row, 'bg-muted/10')}><span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] border-[1.5px] border-dashed border-border text-muted-foreground"><Plus className="size-3.5"/></span>
        <span className="min-w-0 flex-1 text-[13.5px] font-medium text-foreground">Agents you add later</span>{flip('later', 'agents you add later')}</li></ul>
    <p className={text.note}>An agent with one account uses it by default. You can change this anytime under Who can use {name}.</p>
  </fieldset>
}

/** The one thing to press on a card. */
const wide = cn(cardButton.primary, 'h-11 w-full justify-center gap-2 rounded-xl text-[14px]')
const own = 'w-fit text-[12.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground'

/** An app with a sign-in of its own. */
export function OAuthCard({ spec, accounts: [account], act, agents }: CardProps) {
  const flow = useSignIn(spec.id, act)
  const form = useFields(spec, account)
  const { busy, error, run } = useBusy()
  const [missing, setMissing] = useState('')
  // The owner's own app at the service. A reconnect uses it again.
  const saved = spec.ownApp ? account?.values?.client_id : undefined
  const [other, setOther] = useState(false)
  const reuse = !!saved && !other
  function start(e: FormEvent) {
    e.preventDefault()
    setMissing(form.missing ?? '')
    if (!form.missing) void flow.start({ ...(account ? { account: account.id } : { app: spec.id }), ...(spec.fields?.length && !reuse ? { values: form.values } : {}) })
  }
  const failed = missing || flow.error || error
  return <form className={cardBody} onSubmit={start}>
    {flow.done && <Good>Connected. {ready}</Good>}
    {failed && <Bad>{failed}</Bad>}
    {account?.problem && <p className={text.warn}>{account.reconnect ? `${spec.name} stopped accepting your agents' access. Reconnect to keep the tools working.` : account.problem}</p>}
    {spec.ownApp ? <>
      <p className={text.how}>{spec.how?.[0]}</p>
      {reuse ? <p className={text.how}>Using your own {spec.name} app <Code>{saved!.length > 12 ? saved!.slice(0, 8) + '…' : saved}</Code>. <button type="button" className={own} onClick={() => setOther(true)}>Use a different one</button></p>
      : <div className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
        {spec.how?.slice(1).map((line, i) => <p key={line} className={i ? cn(text.how, 'text-[12.5px]') : 'text-[13px] leading-5 text-foreground'}>{line}</p>)}
        <Steps spec={spec}/>
        <Fields spec={spec} form={form} disabled={!!flow.busy}/>
        {saved && <button type="button" className={own} onClick={() => { form.clear(); setOther(false) }}>Keep using the saved one</button>}
      </div>}
    </> : <><How spec={spec}/><Fields spec={spec} form={form} disabled={!!flow.busy}/></>}
    {account && <Switches spec={spec} account={account} act={act}/>}
    <SignInPanel name={spec.name} flow={flow}/>
    {!flow.open && <div className={cn(actionRow, 'pt-1')}>
      <button type="submit" className={cardButton.primary} disabled={!!flow.busy || !!busy}>{flow.busy && <Spin/>}
        {!account ? 'Connect with ' + spec.name : account.reconnect ? 'Reconnect ' + spec.name : 'Reconnect'}</button>
      {account && <DisconnectButton account={account} act={act} name={spec.name} run={run} busy={busy}/>}
    </div>}
    {spec.more && <p className={text.note}>{spec.more}</p>}
    {account && <AlwaysList account={account} act={act} agents={agents}/>}
  </form>
}

/** The owner's own Composio account. It connects with a sign-in, or with a key. */
export function ComposioCard({ spec, accounts, act, agents, agent, onOpen }: CardProps & { onOpen: (id: string) => void }) {
  const [account] = accounts
  const apps = account?.toolkits?.filter(t => t.connected) ?? []
  const [way, setWay] = useState<'key' | 'sign-in'>()
  const byKey = way ? way === 'key' : !!account && !account.signedIn
  return <>
    {byKey ? <KeyCard spec={spec} accounts={accounts} act={act} agents={agents} agent={agent}/>
      : <ComposioSignIn spec={spec} accounts={accounts} act={act} agents={agents} agent={agent}/>}
    <button type="button" className={cn(own, 'mt-4')} onClick={() => setWay(byKey ? 'sign-in' : 'key')}>{byKey ? 'Sign in with Composio instead' : 'Use a consumer key instead'}</button>
    {account && !account.problem && <div className={cardBody}>
      <AllowSwitch label="Allow deleting and clearing" on={!!account.allow} change={on => act({ action: 'switch', account: account.id, on })}
        help="Off by default. Turns on the actions that delete or clear data in every app of this account, and Composio's own code tools. Applies to every agent using this connection and takes effect from your agents' next message."/>
      {!!apps.length && <div className="grid gap-1.5 text-[12px] text-muted-foreground"><p className="font-medium">Connected through it</p><ul className="flex flex-wrap gap-x-4 gap-y-1">{apps.map(t => <li key={t.id}>
        <button type="button" className={text.button} onClick={() => onOpen(t.id)}>{kitName(t.id)}</button></li>)}</ul></div>}
    </div>}
  </>
}

const unverified = <p className={text.note}>Composio will call Azaris unverified, because it runs on your computer. That&apos;s expected if you started this sign-in here.</p>

function ComposioSignIn({ spec, accounts: [account], act, agents }: CardProps) {
  const flow = useSignIn(spec.id, act)
  const { busy, error, run } = useBusy()
  const failed = flow.error || error
  return <form className={cardBody} onSubmit={e => { e.preventDefault(); void flow.start(account ? { account: account.id } : { app: spec.id }) }}>
    {flow.done && <Good>Connected. {ready}</Good>}
    {failed && <Bad>{failed}</Bad>}
    {account && <Problem account={account}/>}
    {account && <p className={cn(text.note, 'text-muted-foreground')}>Last checked: {lastChecked(account)}.</p>}
    <p className={text.how}>{spec.how?.[0]}</p>
    {account && !account.signedIn && <p className={text.note}>This replaces the key you saved.</p>}
    {unverified}
    <SignInPanel name="Composio" flow={flow}/>
    {!flow.open && <div className={cn(actionRow, 'pt-1')}>
      <button type="submit" className={cardButton.primary} disabled={!!flow.busy || !!busy}>{flow.busy && <Spin/>}
        {account?.signedIn ? account.reconnect ? 'Reconnect' : 'Sign in again' : 'Sign in with Composio'}</button>
      {account && <CheckButton account={account} act={act} run={run} busy={busy}/>}
      {account && <DisconnectButton account={account} act={act} name={spec.name} run={run} busy={busy}/>}
    </div>}
    {account && <AlwaysList account={account} act={act} agents={agents}/>}
  </form>
}

let names = new Map<string, string>()
/** The names the tiles have, for apps the Composio card lists by slug. */
export const setKitNames = (tiles: Tile[]) => { names = new Map(tiles.flatMap(t => t.toolkit ? [[t.toolkit, t.name] as const] : [])) }
const kitName = (id: string) => names.get(id) ?? id

/** What an app or this workspace needs first. */
export const need = 'rounded-lg border border-border/60 bg-muted/10 px-3 py-2 text-[12.5px] leading-5 text-muted-foreground'
const abilities = 'text-[14px] leading-6 text-foreground/85'

/** An app that connects through the owner's Composio account. */
export function ToolkitCard({ tile, toolkit, via, composio, spec, act, agent }: {
  tile: Tile; toolkit?: Toolkit; via: Via[]; composio?: Account; spec: AppSpec; act: Act; agent: AppAgent
}) {
  const { busy, error, setError, run } = useBusy()
  const [link, setLink] = useState('')
  const [done, setDone] = useState(false)
  const form = useFields(spec, composio)
  const kit = tile.toolkit!
  const info = composioApps[kit]
  const can = info ? joinPhrases(info.can) : ''
  // Composio comes first, then the app. A sign-in Composio ended is made again.
  const flow = useSignIn(spec.id, act)
  const first = !composio || !!composio.reconnect
  const [byKey, setByKey] = useState(false)
  // Only Connect may start a sign-in. Anything else just looks.
  const look = (start: boolean) => act({ action: 'composio', ...(composio ? { account: composio.id } : {}), toolkit: kit, on: start })
  // Coming back from the sign-in page is the moment to look again.
  const waiting = useRef(false)
  waiting.current = !!link
  useEffect(() => {
    const check = () => {
      if (waiting.current && document.visibilityState === 'visible') void run('look', async () => { if ((await look(false)).connected) { setLink(''); setDone(true) } })
    }
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [kit])
  function connect(e?: FormEvent) {
    e?.preventDefault()
    const account = composio ? { account: composio.id } : { app: spec.id }
    setError('')
    if (first && !byKey) { void flow.start(account); return }
    if (first && !form.values.api_key?.trim()) { setError('Paste your Composio consumer key.'); return }
    const tab = openLater()
    setDone(false)
    void run('connect', async () => {
      try {
        if (first) { await act({ action: 'connect', ...account, values: form.values }); form.clear() }
        const answer = await look(true)
        if (answer.url) { tab.go(answer.url); setLink(answer.url) }
        else { tab.close(); if (answer.connected) setDone(true); else throw Error(`Composio didn't open a sign-in for ${tile.name}. Try again, or connect it at dashboard.composio.dev.`) }
      } catch (e) { tab.close(); throw e }
    })
  }
  return <form className={cardBody} onSubmit={connect}>
    {done && <Good>Connected. {ready}</Good>}
    {flow.done && !first && !toolkit && !link && !done && !busy && !error && <Good>Composio is connected. Next, connect {tile.name}.</Good>}
    {(error || first && flow.error) && <Bad>{error || flow.error}</Bad>}
    {composio?.reconnect && <Problem account={composio}/>}
    {can ? <p className={abilities}>{agent.name} {toolkit ? 'can' : 'will be able to'} {can}.</p> : tile.about && <p className={abilities}>{tile.about}</p>}
    {toolkit ? <>
      {via.filter(v => !v.composio.allow).map(({ composio, toolkit }) => <AllowSwitch key={composio.id} label={toolkit.switch + (via.length > 1 ? ` (${accountName(composio, spec)})` : '')} on={toolkit.allow} change={on => act({ action: 'switch', account: composio.id, toolkit: kit, on })}
        help={`Off by default. Turns on actions that ${toolkit.what}. Applies to every agent using this connection and takes effect from your agents' next message.`}/>)}
      <p className={text.note}>Connected through your Composio account. To disconnect it, remove it in <OutLink href="https://dashboard.composio.dev" className={text.inline}>Composio&apos;s dashboard</OutLink>.</p>
    </> : <>
      {info?.need && !error && <p className={need}>{info.need}</p>}
      {!composio && <p className={text.how}>{tile.name} connects through a free Composio account of your own. {byKey ? 'Paste its consumer key' : 'Sign in to it'} once, and every app that connects this way uses it. Its calls run on your Composio plan.</p>}
    </>}
    {first && byKey && <>
      <Fields spec={spec} form={form} disabled={!!busy}/>
      <OutLink href="https://dashboard.composio.dev">Composio → For You → AI Clients → pick any client → consumer key</OutLink>
    </>}
    {first && !byKey && unverified}
    {first && !byKey && <SignInPanel name="Composio" flow={flow}/>}
    {first ? !(flow.open && !byKey) && <>
      <div className="grid gap-2.5 pt-1">
        <button type="submit" className={wide} disabled={!!busy || !!flow.busy}>{busy || flow.busy ? <Loader2 className="size-4 animate-spin"/> : <ExternalLink className="size-4"/>}{!byKey ? 'Sign in with Composio' : toolkit ? 'Reconnect' : `Connect ${tile.name}`}</button>
        {!toolkit && <p className="text-center text-[12px] text-muted-foreground">{byKey ? `You'll sign in to ${tile.name} to approve. Disconnect anytime.` : `Then you'll sign in to ${tile.name} to approve. Disconnect anytime.`}</p>}
      </div>
      <button type="button" className={cn(own, 'justify-self-center')} disabled={!!busy || !!flow.busy} onClick={() => { setError(''); setByKey(!byKey) }}>{byKey ? 'Sign in with Composio instead' : 'Use a consumer key instead'}</button>
    </> : !toolkit && <>
      {link ? <div className={box}><p>Sign in to {tile.name} in the tab that opened, then come back here.</p>
        <div className={actionRow}><button type="button" className={cardButton.smallPrimary} disabled={!!busy}
          onClick={() => void run('look', async () => { if ((await look(false)).connected) { setLink(''); setDone(true) } else throw Error(`${tile.name} isn't connected yet. Finish the sign-in, then check again.`) })}>{busy === 'look' && <Spin/>}I signed in</button>
          <OutLink href={link}>Open the sign-in page again</OutLink></div></div>
      : <div className="grid gap-2.5 pt-1">
        <button type="submit" className={wide} disabled={!!busy}>{busy ? <Loader2 className="size-4 animate-spin"/> : <ExternalLink className="size-4"/>}Connect {tile.name}</button>
        <p className="text-center text-[12px] text-muted-foreground">You&apos;ll sign in to {tile.name} to approve. Disconnect anytime.</p>
      </div>}
    </>}
  </form>
}
