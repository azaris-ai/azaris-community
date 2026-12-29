import { useEffect, useRef, useState } from 'react'
import { Check, Copy, FileUp, LoaderCircle } from 'lucide-react'
import type { Agent } from '../../api/types'
import { agentFetch } from '../../api/client'
import { Button } from '../../ui'
import { reason } from './ConnectDialogs'
import './import-agent.css'

export type ImportReport = { persona: boolean; memories: number; skills: number; files: number; skipped: string[]; secret?: string[]; connections: string[]; profiles: string[] }

const command = `tar czf azaris-agent.tgz --exclude=.env --exclude=auth.json --exclude='state.db*' --exclude=sessions --exclude=logs --exclude=hermes-agent -C ~ .hermes`
const count = (n: number, one: string, more = one + 's') => n ? `${n} ${n === 1 ? one : more}` : ''

/** Bring over a Hermes agent the owner runs somewhere else: a command makes
 * a file of it there, and the file is picked here. */
export function ImportAgent({ agent, onImported, onBusy }: { agent: Pick<Agent, 'id' | 'name'>; onImported?: (report: ImportReport) => void; onBusy?: (busy: boolean) => void }) {
  const { id, name } = agent
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState('')
  const [report, setReport] = useState<ImportReport>()
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [over, setOver] = useState(false)
  useEffect(() => () => onBusy?.(false), [])

  async function send(file: File, profile = '') {
    if (busy) return
    setFile(file)
    setBusy(profile || file.name)
    onBusy?.(true)
    setError('')
    try {
      const body = new FormData()
      body.append('file', file)
      if (profile) body.append('profile', profile)
      const response = await agentFetch('/api/agent/import', { method: 'POST', body, agent: id })
      const data = await response.json().catch(() => undefined)
      if (!response.ok) throw Error(data?.error ?? 'The file couldn’t be imported. Try again.')
      setReport(data)
      onImported?.(data)
    } catch (e) { setError(reason(e)) }
    setBusy('')
    onBusy?.(false)
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* The command can be selected. */ }
  }

  const brought = report && [report.persona && 'its personality', count(report.memories, 'memory file'), count(report.skills, 'skill'), count(report.files, 'instructions file')].filter(Boolean)
  return <div className="im">
    <input ref={input} type="file" hidden aria-label="Agent file" accept=".tgz,.gz,.tar,.zip,application/gzip,application/zip" onChange={e => {
      const file = e.target.files?.[0]
      e.target.value = ''
      if (file) void send(file)
    }}/>
    {report ? <div className="im-done" role="status">
      <p><Check size={16}/><b>{name} has its memory back</b></p>
      <p>{brought!.length ? `Brought over ${brought!.join(', ')}.` : 'Everything in the file was here already.'}{!!report.skipped.length && ` Left out ${count(report.skipped.length, 'file')} that ${report.skipped.length === 1 ? 'was' : 'were'} here already or couldn’t be used.`}</p>
      {!!report.secret?.length && <p>Left out <b>{report.secret.slice(0, 3).join(', ')}</b>{report.secret.length > 3 && ` and ${report.secret.length - 3} more`}, because the name says there is a key inside. If a skill needs {report.secret.length === 1 ? 'it' : 'them'}, add {report.secret.length === 1 ? 'it' : 'them'} by hand.</p>}
      {!!report.connections.length && <p>It was connected to <b>{report.connections.join(', ')}</b>. Keys and sign-ins never come along, so connect those again under Integrations.</p>}
      {!!report.profiles.length && file && <div className="im-profiles"><p>The file holds other agents too. To bring one into {name} instead, choose it:</p>
        {report.profiles.map(p => <Button key={p} variant="outline" size="sm" disabled={!!busy} onClick={() => void send(file, p)}>{busy === p && <LoaderCircle size={14} className="fr-spin"/>}{p}</Button>)}</div>}
      <button type="button" className="im-again" disabled={!!busy} onClick={() => { setReport(undefined); setError('') }}>Import another file</button>
    </div> : <ol>
      <li><b>Make a file of your agent</b><p>Run this where your Hermes agent lives. It leaves out keys, sign-ins and chats.</p>
        <div className="im-command"><code>{command}</code><button type="button" aria-label="Copy command" onClick={() => void copy()}>{copied ? <Check size={16}/> : <Copy size={16}/>}</button></div></li>
      <li><b>Give the file to {name}</b><p>Its personality, memories, instructions and skills come over. Personality and memory files replace the ones {name} has.</p>
        <button type="button" className="im-drop" data-over={over || undefined} disabled={!!busy} onClick={() => input.current?.click()}
          onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
          onDrop={e => { e.preventDefault(); setOver(false); const file = e.dataTransfer.files[0]; if (file) void send(file) }}>
          {busy ? <><LoaderCircle size={16} className="fr-spin"/>Importing {file?.name}…</> : <><FileUp size={16}/>Choose azaris-agent.tgz, or drop it here</>}</button></li>
    </ol>}
    {error && <div className="im-error" role="alert">{error}</div>}
  </div>
}
