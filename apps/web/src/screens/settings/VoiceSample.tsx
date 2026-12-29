import { VoiceSampleButton } from '@/app/app/settings/voice-sample-button'
import { readAloud, stopReading, useReading } from '../../app/voice/reader'

const greetings: Record<string, (name?: string) => string> = {
  en: name => name ? `Hi, I'm ${name}. This is how I sound when we talk.` : 'Hi. This is how I sound when we talk.',
  es: () => 'Hola, así sueno cuando hablamos.', fr: () => 'Bonjour, voici ma voix quand nous parlons.', de: () => 'Hallo, so klinge ich, wenn wir reden.',
  ru: () => 'Привет, вот так звучит мой голос.', pt: () => 'Olá, esta é a minha voz quando conversamos.', it: () => 'Ciao, questa è la mia voce quando parliamo.',
  nl: () => 'Hallo, zo klink ik als we praten.',
}

/** Hear a voice before an agent has it. */
export function SampleButton({ id, name, language = 'en', agent, disabled }: { id: string; name: string; language?: string; agent?: string; disabled?: boolean }) {
  const key = 'sample-' + id
  const playing = useReading(key)
  return <VoiceSampleButton name={name} disabled={disabled} status={playing ? playing === 'soon' ? 'loading' : 'playing' : null}
    onToggle={() => playing ? stopReading() : readAloud(key, greetings[language](agent), 'default', { voice: id, language })}/>
}
