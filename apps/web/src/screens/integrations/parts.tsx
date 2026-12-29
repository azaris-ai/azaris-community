import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ExternalLink, Loader2, Pencil, RefreshCw, Save, Tag, Trash2, X } from 'lucide-react'
import { cardButton, Field, Fold, inputCls, Notice, Pill as Badge, SelectField, STORED_HINT, TextField, UNCHANGED } from '@/app/app/integrations/card-parts'
import { cn } from '@/lib/utils'
import { onLive } from '../../app/store'
import { accountName, reason, type Account, type Act, type AppAgent, type AppField, type AppSpec, type Device, type SignIn } from './api'

// The pieces the app cards are made of, over the shared ones.

export const text = {
  /** What the card has to say. */
  how: 'text-[13px] leading-5 text-muted-foreground',
  note: 'text-[12px] leading-relaxed text-muted-foreground/80',
  warn: 'text-[12px] leading-relaxed break-words text-amber-300',
  /** A link inside a sentence. */
  inline: 'text-foreground underline-offset-2 hover:underline',
  /** Small words that do something. */
  button: 'text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50',
}
export const box = 'grid gap-2.5 rounded-lg border border-border/60 bg-muted/10 p-3 text-[13px] leading-5 text-muted-foreground'
export const actionRow = 'flex flex-wrap items-center gap-2'
/** One account in a card that holds several. */
export const accountBox = 'grid min-w-0 gap-2.5 rounded-lg border border-border/60 p-3'
export const accountEdit = 'mt-0.5 border-t border-border/60 pt-3'
export const cardBody = 'mt-5 grid min-w-0 gap-4'
export const formBody = 'grid min-w-0 gap-3.5'

export type CardProps = { spec: AppSpec; accounts: Account[]; act: Act; agents: AppAgent[]; agent: AppAgent }

export const Spin = () => <Loader2 className="size-3.5 animate-spin" aria-hidden="true"/>
export const Bad = ({ children }: { children: ReactNode }) => <Notice tone="bad">{children}</Notice>
export const Good = ({ children }: { children: ReactNode }) => <Notice tone="good">{children}</Notice>

/** A link on a line of its own. Give it `text.inline` inside a sentence. */
export const OutLink = ({ href, children, className = 'inline-flex w-fit items-center gap-1 text-[12px] text-muted-foreground/80 transition-colors hover:text-foreground' }: { href: string; children: ReactNode; className?: string }) =>
  <a className={className} href={href} target="_blank" rel="noopener noreferrer">{children} <ExternalLink className="inline size-3 shrink-0 align-[-1px]" aria-hidden="true"/></a>

/** One action at a time, with its failure in words. */
export function useBusy() {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  async function run(what: string, work: () => Promise<unknown>) {
    setBusy(what)
    setError('')
    try { await work(); return true }
    catch (e) { setError(reason(e)); return false }
    finally { setBusy('') }
  }
  return { busy, error, setError, run }
}

/** Cards that explain themselves also say when they last worked. The plain
 * key cards don't, as on production. */
export const hasCheck = (spec: AppSpec) => !!spec.how || spec.id === 'shopify' || spec.id === 'email'

/** An app that is checked says so in its pill. A sign-in is only connected. */
const saysCheck = (spec?: AppSpec) => !!spec && hasCheck(spec) && spec.kind !== 'oauth' && spec.kind !== 'device'

export const lastChecked = (account?: Account) => account?.checked ? new Date(account.checked).toLocaleString() : ''

export function Pill({ accounts, spec }: { accounts: Account[]; spec?: AppSpec }) {
  if (!accounts.length) return null
  if (accounts.some(a => !a.problem)) return <Badge tone="good">{saysCheck(spec) ? 'Last check passed' : 'Connected'}</Badge>
  return <Badge tone="warn">{accounts.some(a => a.reconnect) ? 'Reconnect needed' : 'Needs attention'}</Badge>
}

/** What is wrong with a connection, in the server's words. */
export const Problem = ({ account }: { account: Account }) => account.problem ? <p className={text.warn}>{account.problem}</p> : null

export function DisconnectButton({ account, act, name, small, run, busy }: { account: Account; act: Act; name: string; small?: boolean } & Pick<ReturnType<typeof useBusy>, 'run' | 'busy'>) {
  return <button type="button" className={small ? cardButton.smallDanger : cardButton.danger} aria-label={'Disconnect ' + name} disabled={!!busy}
    onClick={() => void run('disconnect:' + account.id, () => act({ action: 'disconnect', account: account.id }))}>
    {busy === 'disconnect:' + account.id ? <Spin/> : <Trash2 className="size-3.5"/>}Disconnect</button>
}

export function CheckButton({ account, act, small, run, busy }: { account: Account; act: Act; small?: boolean } & Pick<ReturnType<typeof useBusy>, 'run' | 'busy'>) {
  return <button type="button" className={small ? cardButton.smallPlain : cardButton.plain} disabled={!!busy}
    onClick={() => void run('check:' + account.id, () => act({ action: 'check', account: account.id }))}>
    {busy === 'check:' + account.id ? <Spin/> : <RefreshCw className="size-3.5"/>}Check connection</button>
}

/** The switch that lets an app do more, such as delete. Off until the owner turns it on. */
export function AllowSwitch({ label, help, on, change }: { label: string; help: string; on: boolean; change: (on: boolean) => Promise<unknown> }) {
  const [error, setError] = useState('')
  const [next, setNext] = useState<boolean>()
  async function save(value: boolean) {
    setNext(value)
    setError('')
    try { await change(value) } catch (e) { setError(reason(e)) }
    setNext(undefined)
  }
  return <><label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 bg-muted/10 px-3 py-2.5">
    <input type="checkbox" className="mt-0.5 shrink-0 accent-primary" checked={next ?? on} disabled={next !== undefined} onChange={e => void save(e.target.checked)}/>
    <span className="min-w-0"><span className="block text-[13px] font-medium text-foreground">{label}</span>
      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">{help}</span></span>
  </label>{error && <Bad>{error}</Bad>}</>
}

/** What the owner answered "Always" to. */
export function AlwaysList({ account, act, agents }: { account: Account; act: Act; agents: AppAgent[] }) {
  const { busy, error, run } = useBusy()
  if (!account.always?.length) return null
  return <div className="grid gap-1.5 text-[12px] text-muted-foreground"><p className="font-medium">Allowed without asking</p><ul className="grid gap-1">
    {account.always.map(a => <li key={a.agent + a.tool} className="flex justify-between gap-3"><span>{agents.find(x => x.id === a.agent)?.name ?? a.agent}: {a.name}</span>
      <button type="button" className={cn(text.button, 'shrink-0')} disabled={!!busy} onClick={() => void run(a.tool, () => act({ action: 'forget', account: account.id, agent: a.agent, tool: a.tool }))}>Ask again</button></li>)}
  </ul>{error && <Bad>{error}</Bad>}</div>
}

const lower = (label: string) => label.charAt(0).toLowerCase() + label.slice(1)

export function FieldInput({ field, value, stored, brief, disabled, onChange }: {
  field: AppField; value: string; stored?: boolean; brief?: boolean; disabled?: boolean; onChange: (value: string) => void
}) {
  if (field.checkbox) return <label className="flex cursor-pointer items-start gap-2 text-[13px] leading-[18px] text-foreground">
    <input type="checkbox" name={field.key} className="mt-0.5 shrink-0 accent-primary" checked={value === 'yes'} disabled={disabled} onChange={e => onChange(e.target.checked ? 'yes' : 'no')}/>
    <span className="min-w-0">{field.label}{(field.help || field.helpOff) && <span className="mt-0.5 block text-[12px] text-muted-foreground/80">{(value !== 'yes' && field.helpOff) || field.help}</span>}</span></label>
  // A choice whose names say more than a word gets a line each.
  if (field.optionLabels?.some(l => l.includes(': '))) return <fieldset className="grid min-w-0 gap-2"><legend className="mb-2 text-[12px] font-medium text-muted-foreground">{field.label}</legend>{field.options!.map((o, i) => {
    const [name, hint] = field.optionLabels![i].split(': ')
    return <label key={o} className={choice}><input type="radio" className="mt-[3px] shrink-0 accent-primary" name={field.key} checked={(value || field.options![0]) === o} disabled={disabled} onChange={() => onChange(o)}/>
      <span><span className="font-medium">{name}</span> <span className="text-[12px] text-muted-foreground">{hint}</span></span></label>
  })}</fieldset>
  const small = <>{field.help && <span className={text.note}>{field.help}</span>}{chosenHelp(field, value) && <span className={text.note}>{chosenHelp(field, value)}</span>}</>
  if (field.options) return <SelectField label={field.label} name={field.key} value={value || field.options[0]} disabled={disabled} onChange={onChange}
    options={field.options.map((o, i) => <option key={o} value={o}>{field.optionLabels?.[i] ?? o}</option>)}>{small}</SelectField>
  const optional = field.optional && !field.when && !/optional|only if/i.test(field.label)
  const common = {
    label: field.label, hint: stored && brief ? STORED_HINT : optional ? 'Optional' : undefined, name: field.key, value, disabled, onChange,
    placeholder: !stored ? field.placeholder : brief ? UNCHANGED : STORED_HINT,
  }
  if (!field.multiline) return <TextField {...common} secret={field.secret}>{small}</TextField>
  return <Field label={common.label} hint={common.hint}>{id => <>
    <textarea id={id} name={field.key} rows={field.secret ? 4 : 3} autoComplete="off" spellCheck={false} disabled={disabled} placeholder={common.placeholder} value={value} onChange={e => onChange(e.target.value)}
      className={cn(inputCls, 'h-auto resize-y py-2', field.secret && 'font-mono sm:text-[11px]')}/>{small}</>}</Field>
}
export const choice = 'flex cursor-pointer items-start gap-2 text-[13px] leading-5 text-foreground'
const chosenHelp = ({ options, optionHelp }: AppField, value: string) => optionHelp?.[Math.max(0, options!.indexOf(value))]

/** What the owner types to connect an account, or to change one. */
export function useFields(spec: AppSpec, account?: Account) {
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [allow, setAllow] = useState(false)
  const saved = account?.values ?? {}
  const value = (key: string) => typed[key] ?? saved[key] ?? (!account && spec.fields?.find(f => f.key === key)?.on ? 'yes' : '')
  const stored = (key: string) => !!account?.saved?.includes(key)
  const applies = ({ when }: AppField): boolean => {
    const [key, want] = when?.split('=') ?? []
    if (!key) return true
    if (key === 'allow') return !!(account ? account.allow : allow)
    const other = spec.fields?.find(f => f.key === key)
    return !!other && applies(other) && (value(key) || other.options?.[0]) === want
  }
  const missing = spec.fields?.find(f => applies(f) && !f.optional && !f.checkbox && !f.options && !value(f.key).trim() && !stored(f.key))
  return {
    value, stored, typed, set: (key: string, v: string) => setTyped(t => ({ ...t, [key]: v })), clear: () => setTyped({}),
    values: Object.fromEntries(Object.entries(typed).filter(([key]) => spec.fields?.some(f => f.key === key && applies(f)))), applies, allow, setAllow,
    missing: missing && `${missing.secret ? 'Paste' : 'Enter'} your ${spec.name} ${lower(missing.label)}.`,
  }
}

/** A field that only the app's switch brings, straight or through another. */
const afterSwitch = (field: AppField, all: AppField[]): boolean => {
  const key = field.when?.split('=')[0]
  const other = all.find(f => f.key === key)
  return key === 'allow' || !!other && afterSwitch(other, all)
}

export function Fields({ spec, form, disabled, after = false }: { spec: AppSpec; form: ReturnType<typeof useFields>; disabled?: boolean; after?: boolean }) {
  const input = (f: AppField) => <FieldInput key={f.key} field={f} brief={!hasCheck(spec)} value={form.value(f.key)} stored={form.stored(f.key)} disabled={disabled} onChange={v => form.set(f.key, v)}/>
  const shown = spec.fields?.filter(f => form.applies(f) && afterSwitch(f, spec.fields!) === after) ?? []
  const advanced = shown.filter(f => f.advanced)
  return <>
    {shown.filter(f => !f.advanced).map(input)}
    {!!advanced.length && <Fold quiet title={spec.id === 'm365' ? 'Advanced — use your own Entra app' : 'Advanced'}>
      {spec.id === 'm365' && <EntraHelp gov={form.value('account_type') === 'gcc_high'}/>}{advanced.map(input)}</Fold>}
  </>
}

export const plainSteps = 'grid list-decimal gap-1 pl-4 text-[12px] leading-relaxed text-muted-foreground/80'

const EntraHelp = ({ gov }: { gov: boolean }) => gov ? <><p className={text.note}>GCC High needs an app registered in your own tenant. In portal.azure.us:</p><ol className={plainSteps}>
  <li>Entra ID → App registrations → New registration, single tenant.</li>
  <li>Authentication → Allow public client flows: Yes.</li>
  <li>Copy the two IDs from its Overview page here, then connect.</li>
  <li>No permissions to add by hand: the first sign-in asks for them. Sign in as an admin (or have one approve) and tick “Consent on behalf of your organization”.</li></ol></>
  : <p className={text.note}>By default the bundled public client app is used. If your tenant blocks it, register an app in Microsoft Entra (public client, device-code flow, no client secret) and pin it here. Set both fields or neither.</p>

export const SaveButton = ({ busy, disabled, children }: { busy: boolean; disabled?: boolean; children: ReactNode }) =>
  <button type="submit" className={cardButton.primary} disabled={busy || disabled}>{busy ? <Spin/> : <Save className="size-3.5"/>}{children}</button>

export const accountLine = 'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-foreground'

/** An account's name, which the owner can change in place. */
export function AccountHead({ account, spec, act, editing, onEdit, children }: {
  account: Account; spec: AppSpec; act: Act; editing: boolean; onEdit?: () => void; children?: ReactNode
}) {
  const [label, setLabel] = useState<string>()
  const { busy, error, run } = useBusy()
  const name = accountName(account, spec)
  const login = spec.label && account.values?.[spec.label]
  async function save() {
    if (label === undefined || busy) return
    if (label.trim() === (account.label ?? '') || await run('label', () => act({ action: 'rename', account: account.id, label: label.trim() }))) setLabel(undefined)
  }
  return <>
    <div className={accountLine}>
      {label === undefined ? <span className="font-medium break-words">{name}</span> : <input autoFocus className={cn(inputCls, 'h-8 w-auto min-w-0 flex-1 text-[13px]')} maxLength={40} aria-label="Label" placeholder={`Label${spec.example ? ` (e.g. ${spec.example})` : ''}`} value={label}
        onChange={e => setLabel(e.target.value)} onBlur={() => void save()}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); void save() }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setLabel(undefined) }
        }}/>}
      {login && login !== name && <span className="font-mono text-[11.5px] break-all text-muted-foreground">{login}</span>}
      {spec.id === 'supabase' && <Badge tone={account.allow ? 'warn' : 'quiet'}>{account.allow ? 'Can change data' : 'Read-only'}</Badge>}
      {(account.problem || saysCheck(spec)) && <Pill accounts={[account]} spec={spec}/>}
    </div>
    <Problem account={account}/>
    {hasCheck(spec) && !!account.checked && <p className={text.note}>Last checked: {lastChecked(account)}.</p>}
    {error && <Bad>{error}</Bad>}
    <div className={actionRow}>
      {onEdit && <button type="button" className={cardButton.smallPlain} onClick={onEdit}>{editing ? <X className="size-3.5"/> : <Pencil className="size-3.5"/>}{editing ? 'Close' : 'Edit'}</button>}
      <button type="button" className={cardButton.smallPlain} disabled={label !== undefined} onClick={() => setLabel(account.label ?? '')}>{busy ? <Spin/> : <Tag className="size-3.5"/>}Label</button>
      {children}
    </div>
  </>
}

/** Opens a page the owner has to approve something on. The tab is opened
 * by the click itself, because a browser blocks one that comes later. */
export function openLater() {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  return { go: (url: string) => { if (tab && !tab.closed) tab.location.href = url; else window.open(url, '_blank', 'noopener,noreferrer') }, close: () => tab?.close() }
}

/** Signing in on the app's own page. It ends in the other tab, and the
 * server says so here. */
export function useSignIn(app: string, act: Act) {
  const [open, setOpen] = useState<SignIn>()
  const [done, setDone] = useState(false)
  const { busy, error, setError, run } = useBusy()
  useEffect(() => onLive(event => {
    if (event.type !== 'apps' || event.app !== app || !(event.account || event.error)) return
    setOpen(undefined)
    if (event.error) setError(event.error)
    else setDone(true)
  }), [app])
  const start = (change: object) => {
    const tab = openLater()
    setDone(false)
    return run('sign-in', async () => {
      try {
        const { signIn } = await act({ action: 'sign-in', origin: window.location.origin, ...change })
        if (!signIn) throw Error('The sign-in could not start. Try again.')
        tab.go(signIn.url)
        setOpen(signIn)
      } catch (e) { tab.close(); throw e }
    })
  }
  const finish = (address: string) => run('finish', async () => { await act({ action: 'finish', address }); setOpen(undefined); setDone(true) })
  return { open, done, busy, error, setError, run, start, finish, cancel: () => setOpen(undefined) }
}

export function SignInPanel({ name, flow }: { name: string; flow: ReturnType<typeof useSignIn> }) {
  const [address, setAddress] = useState('')
  const { open } = flow
  if (!open) return null
  if (!open.manual) return <div data-signing-in="" className={box}><p>Approve access in the tab that opened. This card updates by itself.</p>
    <div className={actionRow}><OutLink href={open.url}>Open the sign-in page again</OutLink><button type="button" className={text.button} onClick={flow.cancel}>Cancel</button></div></div>
  return <form data-signing-in="" className={box} onSubmit={e => { e.preventDefault(); void flow.finish(address.trim()) }}>
    <p>1. <OutLink href={open.url} className={text.inline}>Sign in to {name} in a new tab</OutLink> and approve access.</p>
    <p>2. When you approve, {name} sends that tab to a page that can&apos;t load. That&apos;s expected. Copy the whole address from that tab (it starts with http://127.0.0.1) and paste it here.</p>
    <input className={inputCls} aria-label={`The address ${name}'s sign-in ended on`} placeholder="http://127.0.0.1…" autoComplete="off" spellCheck={false} value={address} onChange={e => setAddress(e.target.value)}/>
    <div className={actionRow}><button type="submit" className={cardButton.smallPrimary} disabled={!address.trim() || !!flow.busy}>{flow.busy === 'finish' && <Spin/>}Finish</button>
      <button type="button" className={cardButton.smallPlain} onClick={flow.cancel}>Cancel</button></div>
  </form>
}

/** Signing in with a short code typed on the app's page. */
export function useDevice(act: Act) {
  const [device, setDevice] = useState<Device>()
  const [done, setDone] = useState(false)
  const { busy, error, setError, run } = useBusy()
  const last = useRef(act)
  last.current = act
  useEffect(() => {
    if (!device) return
    let timer: ReturnType<typeof setTimeout>
    const look = async () => {
      try {
        const answer = await last.current({ action: 'device-poll', state: device.state })
        if (answer.account) { setDevice(undefined); setDone(true); return }
      } catch (e) { setError(reason(e)); setDevice(undefined); return }
      timer = setTimeout(look, device.every * 1000)
    }
    timer = setTimeout(look, device.every * 1000)
    return () => clearTimeout(timer)
  }, [device])
  const start = (change: object) => {
    setDone(false)
    return run('device', async () => { setDevice((await act({ action: 'device-start', ...change })).device) })
  }
  return { device, done, busy, error, setError, run, start, cancel: () => setDevice(undefined) }
}

/** Something to copy, with its button. */
export function CopyLine({ text: value }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return <div className="flex min-w-0 items-center gap-2"><code className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-[13px] break-all text-foreground">{value}</code>
    <button type="button" className={cardButton.smallPlain} onClick={async () => {
      try { await navigator.clipboard.writeText(value); setCopied(true) } catch { /* It can be selected. */ }
    }}>{copied ? 'Copied' : 'Copy'}</button></div>
}

export function DevicePanel({ name, flow }: { name: string; flow: ReturnType<typeof useDevice> }) {
  const { device } = flow
  if (!device) return null
  return <div className={box}>
    <p>1. Copy this code.</p>
    <CopyLine text={device.code}/>
    <p>2. <OutLink href={device.url} className={text.inline}>Open {name}&apos;s sign-in page</OutLink>, enter the code and approve. This card updates by itself.</p>
    <div className={actionRow}><span className="inline-flex items-center gap-1.5"><Spin/>Waiting for you to sign in…</span><button type="button" className={text.button} onClick={flow.cancel}>Cancel</button></div>
  </div>
}
