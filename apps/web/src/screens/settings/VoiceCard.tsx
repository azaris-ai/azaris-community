import { useState, type ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'
import { SETTINGS_BUTTON } from '@/app/app/settings/ai-model-parts'
import { VoicePanel } from '@/app/app/settings/agent/voice-panel'
import { SettingsSection } from '@/app/app/settings/section'
import { SettingRow } from '@/app/app/settings/setting-row'
import { parseWords } from '@/lib/speak-choices'
import type { Agent } from '../../api/types'
import { pagePath } from '../../app/router'
import { stopReading } from '../../app/voice/reader'
import { useVoice, type VoiceInfo, type VoicePrefs } from '../../app/voice/voice'
import { downloadSize, useVoiceChange, VoiceDownload } from '../../app/voice/VoiceDownload'
import { SkeletonLines } from '../../ui'
import { SampleButton } from './VoiceSample'

const Credit = ({ href, children }: { href: string; children: string }) =>
  <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{children}</a>
const Card = ({ title, children }: { title: string; children: ReactNode }) => <SettingsSection title={title}>{children}</SettingsSection>

/** How the agent talks and listens, and the models behind it. */
export function VoiceCard({ agent }: { agent: Agent }) {
  const voice = useVoice()
  const { busy, error, change } = useVoiceChange()
  if (!voice) return <Card title="Voice"><SkeletonLines label="Loading voice"/></Card>
  if (!voice.available) return <Card title="Voice"><p className="text-[13px] text-muted-foreground">{voice.reason}</p></Card>
  const ready = voice.state === 'ready'
  const models = <Card title="Voice models">
    <SettingRow title="Voice models" text={ready
      ? 'Installed. They run where Azaris runs, so recordings of your voice are never sent to another company. The words go to your agent’s AI. All your agents share them.'
      : `One understands you and one speaks. They run where Azaris runs, so recordings of your voice are never sent to another company. The words go to your agent’s AI. Downloaded once, ${downloadSize(voice)}, for all your agents.`}>
      {ready ? <button type="button" className={SETTINGS_BUTTON} disabled={busy} onClick={() => void change({ action: 'remove' })}>
        {busy && <LoaderCircle className="size-3.5 animate-spin"/>}Remove</button> : <VoiceDownload voice={voice}/>}
    </SettingRow>
    {ready && error && <p className="mt-2 text-[13px] text-destructive" role="alert">{error}</p>}
    <SettingRow divided title="Made with" text={<>
      <Credit href="https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3">NVIDIA Parakeet TDT 0.6B v3</Credit> (<Credit href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</Credit>, converted to a smaller format),{' '}
      <Credit href="https://huggingface.co/hexgrad/Kokoro-82M">Kokoro 82M</Credit> (Apache 2.0) and{' '}
      <Credit href="https://github.com/espeak-ng/espeak-ng">eSpeak NG</Credit> (GPL 3.0).
    </>}/>
  </Card>
  return <div className="space-y-6">
    {!ready && models}
    <Card title="Voice"><Choices agent={agent} voice={voice}/></Card>
    {ready && models}
  </div>
}

/** How the agent talks. A window over the chat shows it too, which `onLeave`
 * closes on the way to another page. */
export function Choices({ agent, voice, onLeave }: { agent: Agent; voice: VoiceInfo; onLeave?: () => void }) {
  const [edited, setEdited] = useState<VoicePrefs>()
  const [saved, setSaved] = useState(false)
  const { busy, error, change } = useVoiceChange()
  const now = edited ?? voice.agents[agent.id] ?? voice.usual
  const speaks = (language: string) => voice.voices.filter(v => v.language === language)
  const voices = speaks(now.language)
  const known = voices.some(v => v.id === now.voice) || voice.own.some(v => v.id === now.voice)
  const chosen = known ? now.voice : voices[0]?.id ?? ''

  function set({ language, ...next }: Partial<VoicePrefs>) {
    stopReading()
    setSaved(false)
    setEdited({ ...now, ...next, ...(language && { language, voice: speaks(language).length ? '' : voice.own[0]?.id ?? '' }) })
  }
  async function save() {
    setSaved(false)
    if (!await change({ action: 'choose', agent: agent.id, prefs: { ...now, words: parseWords(now.words) } })) return
    setEdited(undefined)
    setSaved(true)
  }
  return <VoicePanel value={{ ...now, voice: known ? now.voice : '' }} onChange={set} busy={busy} onSave={() => void save()} onLeave={onLeave} voicesHref={pagePath('settings', '') + '#voices'}
    languages={voice.languages.map(l => {
      const missing = !speaks(l.code).length && !voice.own.length
      return { value: l.code, label: (l.label === l.name ? l.name : `${l.label} · ${l.name}`) + (missing ? ' (needs your own voice)' : ''), disabled: missing }
    })}
    voices={[...voices.length ? [{ value: '', label: 'Default' }] : [], ...voices.map(v => ({ value: v.id, label: v.name })), ...voice.own.map(v => ({ value: v.id, label: v.name + ' · ElevenLabs' }))]}
    sample={<SampleButton id={chosen} name="this voice" language={now.language} agent={agent.name}
      disabled={!chosen || (voice.state !== 'ready' && !voice.own.some(v => v.id === chosen))}/>}
    notice={error ? { error: true, text: error } : saved ? { error: false, text: 'Saved.' } : null}/>
}
