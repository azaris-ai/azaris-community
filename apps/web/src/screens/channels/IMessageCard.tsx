import { useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { navigate } from '../../app/router'
import { closeOverlay } from '../../app/overlays'
import { joinList } from './channelStatus'
import { Fine, Fold, OutLink, Step, Steps, STORED_HINT, TextField, UNCHANGED } from '@/app/app/integrations/card-parts'
import { channelWords } from '@/app/app/integrations/channel-words'
import { Actions, CardHead, note, Outcome, panel, useChannel, type CardProps } from './parts'

/** +1 (555) 010-0199 and 555 010 0199 mean the same phone. */
export function phone(raw: string) {
  const kept = raw.replace(/[^\d+]/g, '')
  if (kept.startsWith('+') || !kept) return kept
  return kept.length === 10 ? '+1' + kept : '+' + kept
}
const phones = (raw: string) => [...new Set(raw.split(/[,;\n]+/).map(phone).filter(Boolean))]

/** The number comes from the owner's own Inkbox account. */
export function IMessageCard({ tile, name, status, onStatus }: CardProps) {
  const channel = useChannel('imessage', { status, onStatus })
  const { entry, configured, busy, setError } = channel
  const [token, setToken] = useState('')
  const [address, setAddress] = useState(entry?.address ?? '')
  const [owner, setOwner] = useState(entry?.owner ?? '')
  const [people, setPeople] = useState(joinList(entry?.rules?.people))
  const texted = !!entry?.facts?.conversation

  async function save() {
    if (!configured && !token.trim()) return setError('Paste your Inkbox key.')
    if (!address.trim()) return setError('Add your agent’s Inkbox identity ID.')
    if (!phone(owner)) return setError('Add your own phone number.')
    if (await channel.save({ token: token.trim(), address: address.trim(), owner: phone(owner), people: phones(people) })) setToken('')
  }

  return <>
    <CardHead tile={tile} channel={channel}/>
    <div className="mt-5 space-y-4">
      <Outcome channel={channel}/>
      {configured && entry?.state === 'connected' && (texted
        ? <div className={ready} role="status"><CheckCircle2 className={tick}/><div className="grid gap-1">
          <p className="text-[13px] text-foreground">Your phone is connected. Text {name} at its own number.</p>
          <p>This number only answers you and the people you add below. Text it from the phone number you connected with.</p>
          <p>Your texts show in <a href="/app/activity" className="text-primary underline underline-offset-2" onClick={e => { e.preventDefault(); closeOverlay(); navigate('/app/activity') }}>Activity</a>.</p>
        </div></div>
        : <>
          <div className={ready} role="status"><CheckCircle2 className={tick}/><p className="text-[13px] text-foreground">Your Inkbox line is connected.</p></div>
          <div className={panel}><p className="font-semibold text-foreground">One more step: text {name} at its own number.</p>
            <p>The number is on this identity’s page in the <OutLink href="https://inkbox.ai/console">Inkbox console</OutLink>. Text it from the phone number below.</p>
            <p>{name} can text you once your first message arrives.</p></div>
          <p className={ready} role="status"><Loader2 className="mt-0.5 size-4 shrink-0 animate-spin"/>Waiting for your first text…</p>
        </>)}
      <Fold title="How to get your agent a phone number" defaultOpen={!configured}>
        <Steps>
          <Step n={1} title="Create an identity in Inkbox">Inkbox runs the phone line. In the <OutLink href="https://inkbox.ai/console">Inkbox console</OutLink>, create an identity for {name} with iMessage turned on, and follow its steps to connect your phone. Inkbox’s own plan and prices apply.</Step>
          <Step n={2} title="Copy its key and ID">Under <strong>API keys</strong>, make a key for this identity only and paste it below, with the <strong>identity ID</strong>. Keep your admin key out of Azaris.</Step>
          <Step n={3} title="Add your phone number">{name} answers this number and nobody else, until you add other people.</Step>
        </Steps>
      </Fold>
      <TextField label="Inkbox key" hint={configured && STORED_HINT} secret value={token} onChange={setToken} disabled={!!busy} placeholder={configured ? UNCHANGED : 'ApiKey_…'}/>
      <TextField label="Inkbox identity ID" value={address} onChange={setAddress} disabled={!!busy} placeholder="ccc2bc1a-…"/>
      <TextField label="Your phone number" hint="you — only you can approve what it asks for" value={owner} onChange={setOwner} disabled={!!busy} placeholder="+1 555 010 0199"/>
      <TextField label="Other people who can text it" hint="optional — comma-separated phone numbers" value={people} onChange={setPeople} disabled={!!busy} placeholder="+1 555 010 0123">
        {people.trim() && <Fine>{channelWords.limits(name)}</Fine>}</TextField>
      <p className={note}>Don’t text passwords or 2FA codes.</p>
      <Actions channel={channel} onSave={() => void save()}/>
    </div>
  </>
}

const ready = 'flex items-start gap-2 text-[12px] leading-5 text-muted-foreground'
const tick = 'mt-0.5 size-4 shrink-0 text-emerald-400'
