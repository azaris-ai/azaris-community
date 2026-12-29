import { useState, type FormEvent } from 'react'
import { Pencil, Plus, X } from 'lucide-react'
import { cardButton, SelectField } from '@/app/app/integrations/card-parts'
import { cn } from '@/lib/utils'
import { accountName, type Account, type Act, type AppSpec } from './api'
import { accountBox, accountEdit, accountLine, actionRow, AlwaysList, Bad, cardBody, CheckButton, DisconnectButton, FieldInput, formBody, Good, lastChecked, OutLink, Pill, Problem, SaveButton, text, useBusy, useFields, type CardProps } from './parts'

// Where each provider keeps its app password.
const presets: { id: string; label: string; help: string; link?: [string, string] }[] = [
  { id: 'icloud', label: 'iCloud Mail', help: 'Turn on two-factor authentication for your Apple Account, then create an app-specific password (Apple Account → Sign-In and Security → App-Specific Passwords). Use your full iCloud address; custom iCloud+ domains work the same way.', link: ['Apple: app-specific passwords', 'https://support.apple.com/102654'] },
  { id: 'yahoo', label: 'Yahoo Mail', help: 'Yahoo only accepts an app password, not your Yahoo password: open Yahoo Account Security, choose Create app password under External connections, and paste it here. Create it in a browser you normally use for Yahoo (not a private window), or Yahoo may refuse. Every Yahoo address works, including yahoo.com.au, ymail.com and rocketmail.com.', link: ['Yahoo Account Security', 'https://login.yahoo.com/account/security'] },
  { id: 'aol', label: 'AOL Mail', help: 'AOL only accepts an app password, not your AOL password: open AOL Account Security, create an app password, and paste it here.', link: ['AOL: app passwords', 'https://help.aol.com/articles/create-and-manage-app-password'] },
  { id: 'namecheap', label: 'Namecheap Private Email', help: "Use your full mailbox address and its mailbox password. If two-factor authentication is on for the mailbox, create an app password in Private Email's Security settings and use that instead." },
  { id: 'fastmail', label: 'Fastmail', help: 'Create an app password in Fastmail (Settings → Privacy & Security → Integrations → New app password) with access set to Mail (IMAP, SMTP). The account password will not work.' },
  { id: 'zoho', label: 'Zoho Mail', help: 'Enable IMAP access in Zoho Mail (Settings → Mail Accounts → IMAP Access). With two-factor authentication on, use an application-specific password.' },
  { id: 'zoho_eu', label: 'Zoho Mail (EU)', help: 'For accounts at zoho.eu. Enable IMAP access in Zoho Mail (Settings → Mail Accounts → IMAP Access). With two-factor authentication on, use an application-specific password.' },
  { id: 'gmail', label: 'Gmail', help: 'Turn on 2-Step Verification for your Google Account, then create an app password for it and paste it here.', link: ['Google: app passwords', 'https://myaccount.google.com/apppasswords'] },
  { id: 'custom', label: 'Other mailbox (IMAP/SMTP)', help: 'Any mailbox with IMAP and SMTP access. Enter the servers your provider lists; both must use TLS or STARTTLS.' },
]
export const mailProvider = (id?: string) => presets.find(p => p.id === id)?.label ?? 'IMAP'

export function EmailCard({ spec, accounts, act, agents }: CardProps) {
  const [open, setOpen] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const { busy, error, run } = useBusy()
  const edit = (id: string | null) => { setSaved(false); setOpen(id) }
  const done = () => { setOpen(null); setSaved(true) }
  return <div className={cardBody}>
    {saved && <Good>Mailbox verified and saved. Your agents can use it from their next message.</Good>}
    {error && <Bad>{error}</Bad>}
    <p className={text.note}>Your agent reads, searches, replies to and sends mail from these mailboxes. Connect each address you want it to use (up to {spec.max}). Azaris signs in over IMAP and SMTP before saving, and you see every email and say yes before it is sent.</p>
    {accounts.map(a => <div key={a.id} data-account={a.id} className={accountBox}>
      <div className={accountLine}><span className="font-medium break-words">{accountName(a, spec)}</span><span className={text.note}>via {mailProvider(a.values?.provider)}</span>
        <Pill accounts={[a]} spec={spec}/></div>
      <Problem account={a}/>
      {!!a.checked && <p className={text.note}>Last checked: {lastChecked(a)}.{!a.problem && ' Signed in.'}</p>}
      <div className={actionRow}>
        <button type="button" className={cardButton.smallPlain} onClick={() => edit(open === a.id ? null : a.id)}>{open === a.id ? <X className="size-3.5"/> : <Pencil className="size-3.5"/>}{open === a.id ? 'Close' : 'Edit'}</button>
        <CheckButton small account={a} act={act} run={run} busy={busy}/>
        <DisconnectButton small account={a} act={act} name={accountName(a, spec)} run={run} busy={busy}/>
      </div>
      <AlwaysList account={a} act={act} agents={agents}/>
      {open === a.id && <div className={accountEdit}><MailboxForm spec={spec} account={a} act={act} onDone={done}/></div>}
    </div>)}
    {open === 'new' || !accounts.length ? <div className={accounts.length ? accountBox : undefined}><MailboxForm spec={spec} act={act} onDone={done} onCancel={accounts.length ? () => edit(null) : undefined}/></div>
      : accounts.length >= spec.max ? <p className={text.note}>That&apos;s the most mailboxes one account can connect. Disconnect one to add another.</p>
      : <button type="button" className={cn(cardButton.plain, 'w-fit')} onClick={() => edit('new')}><Plus className="size-3.5"/>Add another mailbox</button>}
  </div>
}

function MailboxForm({ spec, account, act, onDone, onCancel }: { spec: AppSpec; account?: Account; act: Act; onDone: () => void; onCancel?: () => void }) {
  const form = useFields(spec, account)
  const { busy, error, setError, run } = useBusy()
  const provider = form.value('provider') || 'icloud'
  const preset = presets.find(p => p.id === provider) ?? presets.at(-1)!
  const custom = provider === 'custom'
  const field = (key: string, label: string, placeholder = '') => {
    const known = spec.fields!.find(f => f.key === key)!
    return <FieldInput field={{ ...known, label, placeholder: placeholder || known.placeholder }} value={form.value(key)} stored={form.stored(key)} disabled={!!busy} onChange={v => form.set(key, v)}/>
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!form.value('email').trim() || !(form.value('password') || form.stored('password'))) { setError('Enter the mailbox address and its app password.'); return }
    if (custom && !(form.value('imap_host').trim() && form.value('smtp_host').trim())) { setError('Enter the IMAP and SMTP servers for this mailbox.'); return }
    if (await run('save', () => act({ action: 'connect', ...(account ? { account: account.id } : { app: spec.id }), values: { ...form.values, provider } }))) onDone()
  }
  return <form className={formBody} onSubmit={e => void submit(e)}>
    {error && <Bad>{error}</Bad>}
    <SelectField label="Provider" name="provider" value={provider} disabled={!!busy} onChange={v => form.set('provider', v)}
      options={presets.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}/>
    <p className={text.note}>{preset.help}</p>
    {preset.link && <OutLink href={preset.link[1]}>{preset.link[0]}</OutLink>}
    {field('email', 'Email address', provider === 'icloud' ? 'you@icloud.com' : 'you@example.com')}
    {field('password', 'App password', 'App password')}
    {field('name', 'Name on sent mail (optional)', 'Your name')}
    {custom && <div className="grid gap-3 rounded-lg border border-border/60 p-3 sm:grid-cols-2">
      <div className="sm:col-span-full">{field('login', 'Login (only if different from the address)', 'Usually the full address')}</div>
      {field('imap_host', 'IMAP server', 'imap.example.com')}
      <div className="grid grid-cols-2 gap-3">{field('imap_port', 'IMAP port', '993')}{field('imap_security', 'IMAP security')}</div>
      {field('smtp_host', 'SMTP server', 'smtp.example.com')}
      <div className="grid grid-cols-2 gap-3">{field('smtp_port', 'SMTP port', '465')}{field('smtp_security', 'SMTP security')}</div>
    </div>}
    <div className={cn(actionRow, 'pt-1')}><SaveButton busy={!!busy}>{busy ? 'Signing in…' : account ? 'Verify and save' : 'Connect'}</SaveButton>
      {onCancel && <button type="button" className={cardButton.plain} onClick={onCancel}>Cancel</button>}</div>
  </form>
}
