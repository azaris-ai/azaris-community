import { CustomVoicesPanel } from '@/app/app/settings/custom-voices-panel'
import { pagePath } from '../../app/router'
import { stopReading } from '../../app/voice/reader'
import { changeVoice, type VoiceInfo } from '../../app/voice/voice'
import { SampleButton } from './VoiceSample'

/** The owner's own ElevenLabs voices, for every agent. */
export function VoicesCard({ voice }: { voice: VoiceInfo }) {
  return <CustomVoicesPanel intro="Connect an ElevenLabs voice for any of your agents to speak with."
    introNote="What an agent says with it is sent to ElevenLabs as text. What you say never is."
    keyNote="Your key stays on the machine that runs Azaris and is never displayed again."
    voices={voice.own.map(own => ({ id: own.id, label: own.name, voice_id: own.voiceId, speed: own.speed, key_saved: true }))}
    voiceHref={pagePath('agent-settings', '') + '#voice'} sample={own => <SampleButton id={own.id} name={own.label}/>}
    save={form => changeVoice({ action: 'own', own: { id: form.id, name: form.label, voiceId: form.voice_id, key: form.api_key, speed: form.speed } })}
    remove={id => { stopReading(); return changeVoice({ action: 'forget', own: { id } }) }}/>
}
