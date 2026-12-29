import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '../../ui/Button'
import { changeVoice, type VoiceChange, type VoiceInfo } from './voice'
import './voice.css'

const amount = (bytes: number) => bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : Math.round(bytes / 1e6) + ' MB'
/** "about 1 GB" */
export const downloadSize = (voice: VoiceInfo) => 'about ' + (voice.total >= 95e7 ? Number((voice.total / 1e9).toFixed(1)) + ' GB' : amount(voice.total))

/** A change to voice as a button makes it: whether it runs, and what went wrong. */
export function useVoiceChange() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function change(what: VoiceChange) {
    setBusy(true)
    setError('')
    try { await changeVoice(what); return true }
    catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong. Try again.') }
    finally { setBusy(false) }
  }
  return { busy, error, change }
}

/** How far the download is, with its button. */
export function VoiceDownload({ voice, onLater }: { voice: VoiceInfo; onLater?: () => void }) {
  const { busy, error, change } = useVoiceChange()
  const running = voice.state === 'downloading'
  const percent = Math.floor(voice.done / voice.total * 100)
  const wrong = error || (voice.state === 'failed' && voice.error)
  return <div className="az-voice-download">
    {running && <div role="progressbar" aria-label="Voice download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span><i style={{ width: percent + '%' }}/></span>
      <p>{amount(voice.done)} of {amount(voice.total)}. You can go on using Azaris meanwhile.</p>
    </div>}
    {wrong && <p role="alert">{wrong}</p>}
    <div className="az-voice-actions">
      {running ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => void change({ action: 'remove' })}>Cancel download</Button>
        : onLater && <Button variant="ghost" size="sm" onClick={onLater}>Not now</Button>}
      {!running ? <Button size="sm" disabled={busy} onClick={() => void change({ action: 'install' })}>
        {busy && <LoaderCircle size={14} className="fr-spin"/>}{wrong ? 'Try again' : 'Download'}</Button>
        : onLater && <Button variant="secondary" size="sm" onClick={onLater}>Hide</Button>}
    </div>
  </div>
}
