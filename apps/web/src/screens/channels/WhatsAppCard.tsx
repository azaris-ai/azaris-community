import { useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { checkChannel, joinList, splitList } from './channelStatus'
import { cardButton, Code, OutLink, SelectField, STORED_HINT, TextField } from '@/app/app/integrations/card-parts'
import { Actions, CardHead, CopyValue, note, Outcome, panel, useChannel, type CardProps } from './parts'

/** WhatsApp numbers are digits only; people write them every other way. */
const digits = (raw: string) => raw.replace(/[^\d]/g, '')
const numbers = (raw: string) => [...new Set(raw.split(/[,;\n]+/).map(digits).filter(Boolean))]

export function WhatsAppCard({ tile, name, status, onStatus }: CardProps) {
  const channel = useChannel('whatsapp_cloud', { status, onStatus })
  const { entry, configured, busy, setError } = channel
  const rules = entry?.rules ?? {}, facts = entry?.facts ?? {}
  const [address, setAddress] = useState('')
  const [business, setBusiness] = useState('')
  const [token, setToken] = useState('')
  const [secret, setSecret] = useState('')
  const [anyone, setAnyone] = useState(configured ? !!rules.anyone : true)
  const [owner, setOwner] = useState(entry?.owner ?? '')
  const [people, setPeople] = useState(joinList(rules.people))
  const [site, setSite] = useState(() => window.location.protocol === 'https:' ? window.location.origin : '')
  const base = /^https:\/\/[^\s/]+/i.exec(site.trim())?.[0]
  const line = [facts.phone, facts.name, facts.quality && facts.quality !== 'UNKNOWN' && 'quality ' + facts.quality.toLowerCase()].filter(Boolean).join(' · ')

  async function save() {
    if (!configured && !address.trim()) return setError('Enter the phone number ID from WhatsApp → API Setup in your Meta app.')
    if (/\D/.test(address.trim())) return setError('The phone number ID is the long number under API Setup, not the phone number itself (digits only).')
    if (/\D/.test(business.trim())) return setError('The WhatsApp Business Account ID is digits only.')
    if (!configured && (!token.trim() || !secret.trim())) return setError('Paste a permanent access token and your app’s App secret.')
    if (!anyone && !digits(owner)) return setError('Add your own WhatsApp number.')
    if (await channel.save({ address: address.trim(), business: business.trim() || rules.business, token: token.trim(), appToken: secret.trim(), anyone, owner: digits(owner), people: numbers(people) })) {
      setToken('')
      setSecret('')
      setAddress('')
    }
  }

  return <>
    <CardHead tile={tile} channel={channel} beta/>
    <div className="mt-5 space-y-4">
      <Outcome channel={channel} saved={entry?.state === 'connected' ? 'Saved.' : 'Saved. Finish with the webhook step below, then message the number from another phone to try it.'}/>
      {line && <p className="text-[13px] leading-5 text-foreground">{line}</p>}
      <div className={panel}>
        {anyone ? <>
          <p>The people who write to this number are your customers. Your agent tells them it is your business’s AI assistant if they ask, answers from what you’ve told it, and passes refunds, complaints and anything it can’t answer to you. It can’t use your files, accounts or browser in these chats.</p>
          <p>WhatsApp lets a business reply only within 24 hours of a customer’s last message, and this setup sends no message templates, so your agent answers but never starts a conversation.</p>
        </> : <>
          <p>Only you and the people you add can talk to {name} on this number. Everyone else gets no answer.</p>
          <p>WhatsApp lets a business number write only within 24 hours of your last message, so a routine’s result can’t reach you here after a quiet day.</p>
        </>}
      </div>
      <ol className="grid list-decimal gap-1.5 pl-4 text-[12px] leading-relaxed text-muted-foreground">
        <li>In your Meta app (Meta for Developers), open WhatsApp → API Setup and copy the <strong>Phone number ID</strong> of your business number, and the WhatsApp Business Account ID.</li>
        <li>In Business Settings → Users → System users, add a system user, give it your app and your WhatsApp account, and generate a token that never expires with <Code>whatsapp_business_messaging</Code> and <Code>whatsapp_business_management</Code>.</li>
        <li>In App settings → Basic, copy the <strong>App secret</strong>. Paste all three here and connect.</li>
        <li>Meta sends messages to a public HTTPS address, and Azaris runs on this computer. Point a tunnel you trust at <Code>127.0.0.1:3213</Code>. Nothing else in Azaris answers there.</li>
        <li>Back in WhatsApp → Configuration, edit the webhook: paste the callback URL and verify token below, verify and save, then subscribe to the <Code>messages</Code> field.</li>
      </ol>
      <p className="text-[12px] leading-relaxed text-amber-300">If this number already sends its webhooks to another system (a helpdesk or shared inbox), pointing the app’s callback URL here moves its messages to your agent. Check with whoever runs it first.</p>
      <SelectField label="Who can write to this number" value={String(anyone)} onChange={v => setAnyone(v === 'true')} disabled={!!busy} options={<>
        <option value="true">Anyone: they are my customers</option>
        <option value="false">Only me and the people below</option>
      </>}/>
      <TextField label="Your own WhatsApp number" hint={anyone ? 'optional — so it knows you when you write' : 'you — only you can approve what it asks for'} value={owner} onChange={setOwner} disabled={!!busy} placeholder="+1 555 010 0199"/>
      <TextField label="Other people who can talk to it" hint="optional — comma-separated numbers" value={people} onChange={setPeople} disabled={!!busy} placeholder="+1 555 010 0123, +44 20 7946 0991"/>
      <TextField label="Phone number ID" numeric value={address} onChange={setAddress} disabled={!!busy} placeholder={configured ? entry?.address || 'Saved — leave blank to keep' : 'e.g. 106540352242922'}/>
      <TextField label="WhatsApp Business Account ID (optional)" numeric value={business} onChange={setBusiness} disabled={!!busy} placeholder={rules.business || 'e.g. 102290129340398'}/>
      <TextField label="Permanent access token" secret value={token} onChange={setToken} disabled={!!busy} placeholder={configured ? STORED_HINT : 'System user token'}/>
      <TextField label="App secret" secret value={secret} onChange={setSecret} disabled={!!busy} placeholder={configured ? STORED_HINT : 'From App settings → Basic'}/>
      {configured && entry?.webhookPath && <div className={cn(panel, 'gap-3')}>
        <TextField label="Your tunnel’s address" value={site} onChange={setSite} placeholder="https://agent.example.com"/>
        <CopyValue label={base ? 'Callback URL' : 'Callback path'} value={(base ?? '') + entry.webhookPath}/>
        {entry.verifyToken && <CopyValue label="Verify token" value={entry.verifyToken}/>}
        <p>Then subscribe to the <Code>messages</Code> webhook field.</p>
      </div>}
      <p className={note}><OutLink href="https://developers.facebook.com/docs/whatsapp/cloud-api/get-started">Meta’s Cloud API setup guide</OutLink></p>
      <Actions channel={channel} onSave={() => void save()} label={busy === 'save' ? 'Checking with Meta…' : configured ? 'Check and save' : undefined}>
        {configured && <button type="button" className={cardButton.plain} disabled={!!busy} onClick={() => void channel.run('check', () => checkChannel('whatsapp_cloud'))}>
          {busy === 'check' ? <Loader2 className="size-3.5 animate-spin"/> : <RefreshCw className="size-3.5"/>}Check connection</button>}
      </Actions>
    </div>
  </>
}
