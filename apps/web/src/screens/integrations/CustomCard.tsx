import { useState, type FormEvent } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { cardButton, inputCls, Pill } from '@/app/app/integrations/card-parts'
import { cn } from '@/lib/utils'
import { accountName, type Account } from './api'
import { accountBox, accountLine, actionRow, AlwaysList, Bad, cardBody, CheckButton, DisconnectButton, formBody, Good, SignInPanel, Spin, text, useBusy, useSignIn, type CardProps } from './parts'

const ways = { oauth: 'OAuth sign-in', secret: 'Secret address or API key' }
type Way = keyof typeof ways

/** Tool servers the owner adds by address. */
export function CustomCard({ spec, accounts, act, agents }: CardProps) {
  const flow = useSignIn(spec.id, act)
  const { busy, error, run } = useBusy()
  const [way, setWay] = useState<Way>('oauth')
  const [address, setAddress] = useState('')
  const [key, setKey] = useState('')
  const [note, setNote] = useState('')
  const [replacing, setReplacing] = useState('')
  const [server, setServer] = useState('') // the one a sign-in is for
  const working = !!busy || !!flow.busy
  const host = (() => { try { return new URL(address.trim()).hostname } catch { return 'the server' } })()

  async function add(e: FormEvent) {
    e.preventDefault()
    const url = address.trim()
    if (!url) return
    setNote('')
    if (way === 'oauth') {
      setServer(host)
      if (await flow.start({ app: spec.id, values: { url } })) setAddress('')
    } else if (await run('new', () => act({ action: 'connect', app: spec.id, values: { url, token: key.trim() } }))) {
      setAddress(''); setKey('')
      setNote(`Connected to ${host}. Your agents can use its tools from their next message.`)
    }
  }
  const failed = error || flow.error
  return <div className={cardBody}>
    {flow.done && !note && <Good>Connected to {server}. Your agents can use its tools from their next message.</Good>}
    {note && <Good>{note}</Good>}
    {failed && <Bad>{failed}</Bad>}
    {!!accounts.length && <ul className="grid gap-2">{accounts.map(a => <Server key={a.id} account={a} name={accountName(a, spec)} replacing={replacing === a.id}
      onReplace={on => { setNote(''); setReplacing(on ? a.id : '') }}
      onSignIn={() => { setNote(''); setServer(accountName(a, spec)); void flow.start({ account: a.id }) }}
      onChecked={() => setNote(`${accountName(a, spec)} answered. The connection works.`)}
      onSaved={() => { setReplacing(''); setNote(`Connected to ${accountName(a, spec)}. Your agents can use its tools from their next message.`) }}
      {...{ spec, act, agents, busy, run }}/>)}</ul>}
    <SignInPanel name={server} flow={flow}/>
    {accounts.length >= spec.max ? <p className={text.how}>You&apos;ve connected {spec.max} MCP servers, the most one account can. Disconnect one to add another.</p>
    : !flow.open && <form className="grid min-w-0 gap-2" onSubmit={e => void add(e)}>
      <label htmlFor="custom-mcp-url" className="text-[13px] font-medium text-foreground">{accounts.length ? 'Add another server' : 'Server address'}</label>
      <div role="radiogroup" aria-label="How the server signs in" className="flex flex-wrap gap-1.5">{(Object.keys(ways) as Way[]).map(w =>
        <button key={w} type="button" role="radio" aria-checked={way === w} className={cn('rounded-full border px-3 py-1 text-[12px] transition-colors', way === w ? 'border-primary/60 bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground')} disabled={working} onClick={() => setWay(w)}>{ways[w]}</button>)}</div>
      <div className="flex gap-2">
        <input id="custom-mcp-url" className={line} type={way === 'secret' ? 'password' : 'text'} inputMode="url" autoComplete={way === 'secret' ? 'new-password' : 'off'} spellCheck={false}
          placeholder={way === 'secret' ? 'https://example.com/mcp, with its secret' : 'https://example.com/mcp'} value={address} onChange={e => setAddress(e.target.value)}/>
        {way === 'oauth' && <Add busy={flow.busy === 'sign-in'} disabled={working || !address.trim()}/>}
      </div>
      {way === 'secret' && <div className="flex gap-2">
        <input className={line} type="password" autoComplete="new-password" spellCheck={false} aria-label="API key" placeholder="API key (optional)" value={key} onChange={e => setKey(e.target.value)}/>
        <Add busy={busy === 'new'} disabled={working || !address.trim()}/>
      </div>}
      <p className={text.how}>{way === 'oauth'
        ? "Paste the server's MCP address (often https://your-domain/mcp) and sign in on its own page. The server has to support MCP's OAuth sign-in and let apps register with it. Its tools come from the server itself, so your agent checks with you before anything that sends, pays, deletes or changes data."
        : 'Paste the server\'s full address, including the secret if it has one in its path or after the ?, and its API key if it uses one (sent as "Authorization: Bearer" and your key). Your agent reaches the server through Azaris and never sees the address or the key. What the server allows, such as reading only, still applies.'}</p>
    </form>}
  </div>
}

const line = cn(inputCls, 'w-auto min-w-0 flex-1')

const Add = ({ busy, disabled }: { busy: boolean; disabled: boolean }) =>
  <button type="submit" className={cn(cardButton.primary, 'shrink-0')} disabled={disabled}>{busy ? <Loader2 className="size-4 animate-spin"/> : <Plus className="size-4"/>}Connect</button>

function Server({ account, name, replacing, act, agents, busy, run, onReplace, onSignIn, onChecked, onSaved }: Omit<CardProps, 'accounts' | 'agent'> & {
  account: Account; name: string; replacing: boolean; onReplace: (on: boolean) => void; onSignIn: () => void; onChecked: () => void; onSaved: () => void
} & Pick<ReturnType<typeof useBusy>, 'busy' | 'run'>) {
  const [address, setAddress] = useState('')
  const [key, setKey] = useState('')
  const secret = !account.signedIn
  const host = account.values?.host
  const checked: typeof act = async change => { const answer = await act(change); onChecked(); return answer }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (await run(account.id, () => act({ action: 'connect', account: account.id, values: { url: address.trim(), token: key.trim() } }))) onSaved()
  }
  return <li data-account={account.id} className={accountBox}>
    <div className={accountLine}><span className="font-medium break-words">{name}</span><Pill tone={account.problem ? 'warn' : 'good'}>{!account.problem ? 'Connected' : account.reconnect ? 'Reconnect needed' : 'Needs attention'}</Pill></div>
    <p className={text.note}>{secret ? `${host} · secret address or key` : host}{!account.problem && ` · ${account.tools} ${account.tools === 1 ? 'tool' : 'tools'}`}</p>
    {account.problem && <p className={text.warn}>{!account.reconnect ? account.problem : secret ? 'This server refused its saved address or key. Reconnect with the current ones to keep its tools working.' : "This server stopped accepting your agents' access. Reconnect to keep its tools working."}</p>}
    <div className={actionRow}>
      {secret && <CheckButton small account={account} act={checked} run={run} busy={busy}/>}
      <button type="button" className={cardButton.smallPlain} disabled={!!busy} onClick={() => secret ? onReplace(!replacing) : onSignIn()}>Reconnect</button>
      <DisconnectButton small account={account} act={act} name={name} run={run} busy={busy}/>
    </div>
    {secret && replacing && <form className={formBody} onSubmit={e => void save(e)}>
      <p className={text.note}>Paste the server&apos;s current address, and its key if it uses one. They replace the saved ones.</p>
      <input className={inputCls} type="password" autoComplete="new-password" spellCheck={false} aria-label="New server address" placeholder="https://example.com/mcp, with its secret" value={address} onChange={e => setAddress(e.target.value)}/>
      <input className={inputCls} type="password" autoComplete="new-password" spellCheck={false} aria-label="New API key" placeholder="API key (optional)" value={key} onChange={e => setKey(e.target.value)}/>
      <div><button type="submit" className={cardButton.smallPrimary} disabled={!!busy || !address.trim()}>{busy === account.id && <Spin/>}Save and reconnect</button></div>
    </form>}
    <AlwaysList account={account} act={act} agents={agents}/>
  </li>
}
