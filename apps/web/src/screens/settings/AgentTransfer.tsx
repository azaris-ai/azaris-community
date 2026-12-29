import { useEffect, useId, useRef, useState } from 'react'
import {
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  HardDrive,
  LoaderCircle,
  RotateCw,
  ShieldAlert,
} from 'lucide-react'
import { AgentFace, DEFAULT_AGENT_COLOR, agentTints } from '@azaris/ui/agent-face'
import {
  MAX_TRANSFER_BYTES,
  serializeAgentTransfer,
  type AgentTransfer,
} from '@azaris/ui/agent-transfer'
import { agentFetch } from '../../api/client'
import './agent-transfer.css'

export type AgentTransferPanelProps = {
  agent: { id: string; name: string; color: string }
  onImport: () => void
}

type TransferFile = 'SOUL.md' | 'HERMES.md'
type SlotStatus = 'idle' | 'loading' | 'loaded' | 'error'
type FileSlotState = {
  enabled: boolean
  status: SlotStatus
  text: string
  error: string
}

const EXPORT_FILENAME = 'azaris-agent.json'
const EMPTY_SLOT: FileSlotState = Object.freeze({
  enabled: false,
  status: 'idle',
  text: '',
  error: '',
})

const FILE_META: Readonly<Record<TransferFile, {
  title: string
  fieldLabel: string
  description: string
  placeholder: string
}>> = Object.freeze({
  'SOUL.md': {
    title: 'Include SOUL.md (identity)',
    fieldLabel: 'SOUL.md (identity)',
    description: 'Off by default. Loads this agent’s identity text for review and editing.',
    placeholder: 'No identity text found in SOUL.md.',
  },
  'HERMES.md': {
    title: 'Include HERMES.md (instructions)',
    fieldLabel: 'HERMES.md (instructions)',
    description: 'Off by default. Loads this agent’s instructions for review and editing.',
    placeholder: 'No instruction text found in HERMES.md.',
  },
})

function normalizeColor(color: string | undefined): string {
  const trimmed = (color ?? '').trim().toLowerCase()
  return /^#[a-f0-9]{6}$/.test(trimmed) ? trimmed : DEFAULT_AGENT_COLOR
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kib = bytes / 1024
  return `${Number.isInteger(kib) ? kib : kib.toFixed(1)} KiB`
}

async function readSafeError(response: Response, fallback: string): Promise<string> {
  try {
    const data: unknown = await response.json()
    const error = (data as { error?: unknown } | null)?.error
    if (typeof error === 'string') {
      const trimmed = error.trim()
      if (trimmed) return trimmed.slice(0, 240)
    }
  } catch {
    // Response may not be JSON.
  }
  return fallback
}

function buildTransferPayload(
  name: string,
  color: string,
  slots: Record<TransferFile, FileSlotState>,
): AgentTransfer {
  const payload: AgentTransfer = {
    format: 'azaris-community-agent',
    version: 1,
    name: name.trim(),
    color,
  }
  const soul = slots['SOUL.md']
  if (soul.enabled && soul.status === 'loaded' && soul.text.trim().length > 0) {
    payload.identity = soul.text
  }
  const hermes = slots['HERMES.md']
  if (hermes.enabled && hermes.status === 'loaded' && hermes.text.trim().length > 0) {
    payload.instructions = hermes.text
  }
  return payload
}

export function AgentTransferPanel({ agent, onImport }: AgentTransferPanelProps) {
  const baseId = useId()
  const [name, setName] = useState(() => agent.name)
  const [color, setColor] = useState(() => normalizeColor(agent.color))
  const [slots, setSlots] = useState<Record<TransferFile, FileSlotState>>({
    'SOUL.md': EMPTY_SLOT,
    'HERMES.md': EMPTY_SLOT,
  })
  const [acknowledged, setAcknowledged] = useState(false)
  const [downloaded, setDownloaded] = useState(false)
  const [exportError, setExportError] = useState('')

  const controllersRef = useRef<Partial<Record<TransferFile, AbortController>>>({})
  const requestIdsRef = useRef<Record<TransferFile, number>>({ 'SOUL.md': 0, 'HERMES.md': 0 })
  const activeAgentIdRef = useRef(agent.id)
  const prevAgentRef = useRef({ id: agent.id, name: agent.name, color: normalizeColor(agent.color) })
  const dirtyRef = useRef({ name: false, color: false })

  function cancelFileRequest(file: TransferFile) {
    requestIdsRef.current[file] += 1
    const controller = controllersRef.current[file]
    if (controller) {
      controller.abort()
      delete controllersRef.current[file]
    }
  }

  function cancelAllRequests() {
    cancelFileRequest('SOUL.md')
    cancelFileRequest('HERMES.md')
  }

  useEffect(() => () => {
    cancelAllRequests()
  }, [])

  useEffect(() => {
    const normalizedColor = normalizeColor(agent.color)
    const prev = prevAgentRef.current

    if (prev.id !== agent.id) {
      activeAgentIdRef.current = agent.id
      prevAgentRef.current = { id: agent.id, name: agent.name, color: normalizedColor }
      dirtyRef.current = { name: false, color: false }
      cancelAllRequests()
      setName(agent.name)
      setColor(normalizedColor)
      setSlots({ 'SOUL.md': EMPTY_SLOT, 'HERMES.md': EMPTY_SLOT })
      setAcknowledged(false)
      setDownloaded(false)
      setExportError('')
      return
    }

    let synced = false
    if (prev.name !== agent.name && !dirtyRef.current.name) {
      setName(agent.name)
      synced = true
    }
    if (prev.color !== normalizedColor && !dirtyRef.current.color) {
      setColor(normalizedColor)
      synced = true
    }
    prevAgentRef.current = { id: agent.id, name: agent.name, color: normalizedColor }
    if (synced) {
      setAcknowledged(false)
      setDownloaded(false)
      setExportError('')
    }
  }, [agent.id, agent.name, agent.color])

  function clearConsentAndStatus() {
    setAcknowledged(false)
    setDownloaded(false)
    setExportError('')
  }

  async function loadOptionalFile(file: TransferFile) {
    cancelFileRequest(file)
    const requestId = requestIdsRef.current[file]
    const requestAgentId = activeAgentIdRef.current
    const controller = new AbortController()
    controllersRef.current[file] = controller

    clearConsentAndStatus()
    setSlots(prev => ({
      ...prev,
      [file]: { enabled: true, status: 'loading', text: '', error: '' },
    }))

    const isStale = () =>
      controller.signal.aborted
      || requestIdsRef.current[file] !== requestId
      || activeAgentIdRef.current !== requestAgentId

    try {
      const response = await agentFetch(`/api/agent-transfer?file=${encodeURIComponent(file)}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (isStale()) return

      if (!response.ok) {
        const message = await readSafeError(response, `Couldn’t load ${file}.`)
        if (isStale()) return
        clearConsentAndStatus()
        setSlots(prev => ({
          ...prev,
          [file]: { enabled: true, status: 'error', text: '', error: message },
        }))
        return
      }

      let data: unknown
      try {
        data = await response.json()
      } catch {
        if (isStale()) return
        clearConsentAndStatus()
        setSlots(prev => ({
          ...prev,
          [file]: { enabled: true, status: 'error', text: '', error: `Couldn’t read ${file}.` },
        }))
        return
      }
      if (isStale()) return

      const text = (data as { text?: unknown } | null)?.text
      if (typeof text !== 'string') {
        clearConsentAndStatus()
        setSlots(prev => ({
          ...prev,
          [file]: {
            enabled: true,
            status: 'error',
            text: '',
            error: `Unexpected response while loading ${file}.`,
          },
        }))
        return
      }

      clearConsentAndStatus()
      setSlots(prev => ({
        ...prev,
        [file]: { enabled: true, status: 'loaded', text, error: '' },
      }))
    } catch {
      if (isStale()) return
      clearConsentAndStatus()
      setSlots(prev => ({
        ...prev,
        [file]: {
          enabled: true,
          status: 'error',
          text: '',
          error: `Couldn’t load ${file}. Try again.`,
        },
      }))
    } finally {
      if (controllersRef.current[file] === controller) {
        delete controllersRef.current[file]
      }
    }
  }

  function handleToggleFile(file: TransferFile, enabled: boolean) {
    if (!enabled) {
      cancelFileRequest(file)
      clearConsentAndStatus()
      setSlots(prev => ({
        ...prev,
        [file]: EMPTY_SLOT,
      }))
      return
    }
    void loadOptionalFile(file)
  }

  function handleFileTextChange(file: TransferFile, value: string) {
    clearConsentAndStatus()
    setSlots(prev => ({
      ...prev,
      [file]: { ...prev[file], text: value },
    }))
  }

  const trimmedName = name.trim()
  const payload = buildTransferPayload(name, color, slots)
  const estimatedBytes = new TextEncoder().encode(JSON.stringify(payload, null, 2) + '\n').length
  const overLimit = estimatedBytes > MAX_TRANSFER_BYTES
  const hasLoadingOptIn = (['SOUL.md', 'HERMES.md'] as const).some(
    file => slots[file].enabled && slots[file].status === 'loading',
  )
  const hasErrorOptIn = (['SOUL.md', 'HERMES.md'] as const).some(
    file => slots[file].enabled && slots[file].status === 'error',
  )
  const canAcknowledge = Boolean(trimmedName) && !hasLoadingOptIn && !hasErrorOptIn
  const canDownload = canAcknowledge && acknowledged

  const includedFields = ['name', 'color']
  if (payload.identity) includedFields.push('SOUL.md identity')
  if (payload.instructions) includedFields.push('HERMES.md instructions')

  function handleDownload() {
    if (!canDownload) return
    setExportError('')

    let serialized: string
    try {
      serialized = serializeAgentTransfer(payload)
    } catch (err) {
      setDownloaded(false)
      setExportError(
        err instanceof Error && err.message.trim()
          ? err.message
          : 'Couldn’t prepare azaris-agent.json.',
      )
      return
    }

    let url = ''
    try {
      const blob = new Blob([serialized], { type: 'application/json;charset=utf-8' })
      url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = EXPORT_FILENAME
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setDownloaded(true)
    } catch {
      setDownloaded(false)
      setExportError('Couldn’t download azaris-agent.json in this browser.')
    } finally {
      if (url) {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    }
  }

  const headingId = `${baseId}-heading`
  const nameId = `${baseId}-name`
  const nameErrorId = `${baseId}-name-error`
  const consentId = `${baseId}-consent`

  return (
    <section className="az-transfer" aria-labelledby={headingId}>
      <div className="az-transfer-head">
        <div>
          <h3 id={headingId} className="az-transfer-title">Export single agent</h3>
          <p className="az-transfer-desc">
            Save this agent’s editable definition to a local <code>{EXPORT_FILENAME}</code> file.
            Nothing is uploaded, synced, or transferred automatically, and your local agent data stays on this device.
          </p>
        </div>
      </div>

      <div className="az-transfer-notice">
        <ShieldAlert size={15} aria-hidden="true" />
        <p>
          <strong>The file is plain text.</strong> Review every field below for secrets,
          credentials, or personal text before downloading. Delete the file after import.
        </p>
      </div>

      <div className="az-transfer-excluded">
        <HardDrive size={15} aria-hidden="true" />
        <p>
          <strong>Not included:</strong> memory, notebooks, chats, credentials or API keys, tools
          and integrations, schedules, skills, and documents. By default, only name and color are exported.
        </p>
      </div>

      <div className="az-transfer-block">
        <div className="az-transfer-identity">
          <div className="az-transfer-face">
            <AgentFace color={color} size={48} />
          </div>
          <div className="az-transfer-field">
            <label htmlFor={nameId} className="az-transfer-field-label">Agent name</label>
            <input
              id={nameId}
              type="text"
              className="az-transfer-input"
              autoComplete="off" spellCheck={false}
              value={name}
              aria-invalid={!trimmedName}
              aria-describedby={!trimmedName ? nameErrorId : undefined}
              onChange={event => {
                dirtyRef.current.name = true
                setName([...event.target.value].slice(0, 60).join(''))
                clearConsentAndStatus()
              }}
            />
            {!trimmedName && (
              <p id={nameErrorId} role="alert" className="az-transfer-field-error">
                Enter a name for the exported agent.
              </p>
            )}
          </div>
        </div>

        <div className="az-transfer-color">
          <div className="az-transfer-color-head">
            <span className="az-transfer-field-label">Color</span>
            <code className="az-transfer-hex">{color}</code>
          </div>
          <div role="radiogroup" aria-label="Export color" className="az-transfer-palette">
            {agentTints.map(tint => (
              <label key={tint.name} title={tint.name}>
                <input
                  type="radio"
                  name={`${baseId}-color`}
                  aria-label={tint.name}
                  value={tint.color}
                  checked={color === tint.color}
                  onChange={() => {
                    dirtyRef.current.color = true
                    setColor(tint.color)
                    clearConsentAndStatus()
                  }}
                />
                <AgentFace color={tint.color} size={28} />
              </label>
            ))}
          </div>
        </div>
      </div>

      <div className="az-transfer-block">
        <div className="az-transfer-block-head">
          <h4 className="az-transfer-subtitle">Optional files</h4>
          <p className="az-transfer-hint">
            Both files start off and load separately only when opted in. Loaded text appears on screen
            so you can redact sensitive details before exporting.
          </p>
        </div>

        {(['SOUL.md', 'HERMES.md'] as const).map(file => {
          const slot = slots[file]
          const meta = FILE_META[file]
          const toggleId = `${baseId}-${file}-toggle`
          const editorId = `${baseId}-${file}-text`

          return (
            <div key={file} className="az-transfer-option">
              <label htmlFor={toggleId} className="az-transfer-check">
                <input
                  id={toggleId}
                  type="checkbox"
                  checked={slot.enabled}
                  onChange={event => handleToggleFile(file, event.target.checked)}
                />
                <span className="az-transfer-check-copy">
                  <span className="az-transfer-check-title">{meta.title}</span>
                  <span className="az-transfer-check-desc">{meta.description}</span>
                </span>
              </label>

              {slot.enabled && slot.status === 'loading' && (
                <p role="status" className="az-transfer-status">
                  <LoaderCircle size={14} className="az-transfer-spin" aria-hidden="true" />
                  <span>Loading {file}…</span>
                </p>
              )}

              {slot.enabled && slot.status === 'error' && (
                <div className="az-transfer-error-row">
                  <p role="alert" className="az-transfer-field-error">{slot.error}</p>
                  <button
                    type="button"
                    className="az-transfer-btn az-transfer-btn-sm"
                    onClick={() => void loadOptionalFile(file)}
                  >
                    <RotateCw size={13} aria-hidden="true" />
                    <span>Retry {file}</span>
                  </button>
                </div>
              )}

              {slot.enabled && slot.status === 'loaded' && (
                <div className="az-transfer-editor">
                  <label htmlFor={editorId} className="az-transfer-field-label">
                    {meta.fieldLabel} — review and edit before export
                  </label>
                  <textarea
                    id={editorId}
                    className="az-transfer-textarea"
                    rows={6} spellCheck={false} autoComplete="off"
                    value={slot.text}
                    placeholder={meta.placeholder}
                    onChange={event => handleFileTextChange(file, event.target.value)}
                  />
                  {!slot.text.trim() && (
                    <p className="az-transfer-hint">
                      {file} is empty and will be omitted from the file unless you add text.
                    </p>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="az-transfer-footer">
        <div className="az-transfer-summary">
          <span>Exporting: {includedFields.join(', ')}</span>
          <span className="az-transfer-size" data-over-limit={overLimit ? 'true' : undefined}>
            {formatBytes(estimatedBytes)} / {formatBytes(MAX_TRANSFER_BYTES)}
          </span>
        </div>

        {overLimit && (
          <p className="az-transfer-size-warn">
            This draft exceeds the {formatBytes(MAX_TRANSFER_BYTES)} transfer limit. Trim optional text before downloading.
          </p>
        )}

        <label htmlFor={consentId} className="az-transfer-consent" data-disabled={!canAcknowledge ? 'true' : undefined}>
          <input
            id={consentId}
            type="checkbox"
            checked={acknowledged}
            disabled={!canAcknowledge}
            onChange={event => {
              setAcknowledged(event.target.checked)
              setExportError('')
            }}
          />
          <span>
            I have reviewed the fields above for sensitive or personal text and want to download a
            plaintext <code>{EXPORT_FILENAME}</code> file. Local data stays on this device.
          </span>
        </label>

        {exportError && (
          <p role="alert" className="az-transfer-alert">{exportError}</p>
        )}

        <div className="az-transfer-actions">
          <button
            type="button"
            className="az-transfer-btn az-transfer-btn-primary"
            disabled={!canDownload}
            onClick={handleDownload}
          >
            <Download size={15} aria-hidden="true" />
            <span>Download {EXPORT_FILENAME}</span>
          </button>
        </div>

        {downloaded && (
          <div className="az-transfer-next">
            <p role="status" className="az-transfer-done">
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>Check your downloads for <code>{EXPORT_FILENAME}</code>.</span>
            </p>
            <p className="az-transfer-next-desc">
              Nothing was sent to Azaris Cloud automatically. Importing into Azaris Cloud is a separate step.
            </p>
            <button type="button" className="az-transfer-btn" onClick={onImport}>
              <Cloud size={14} aria-hidden="true" />
              <span>Open Cloud import (beta)</span>
              <ExternalLink size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
