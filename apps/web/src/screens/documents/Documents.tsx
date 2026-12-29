import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MessageSquare, Paperclip, Star, X } from 'lucide-react'
import { AgentFilesButton, AgentOutputsPane, ChatUploadsPane } from '@/app/app/documents/agent-outputs'
import { DocumentFinder, type FinderView } from '@/app/app/documents/document-finder'
import { DocumentPreview } from '@/app/app/documents/document-preview'
import type { DocumentFolder, FinderFile } from '@/lib/document-finder'
import { documentUploadError, leftOutNote, UPLOAD_BATCH, type DocumentUpload } from '@/lib/document-library'
import { outputsOptions } from '@/lib/queries/outputs'
import { queryKeys } from '@/lib/query-keys'
import { queryClient } from '../../app/queryClient'
import { navigate, useRoute } from '../../app/router'
import { onLive } from '../../app/store'
import { sendUploads, type Library } from './library'
import { documentSource, documentsOptions } from './source'

// The page is the hosted product's (shared/). This gives it this app's
// library, and takes what the owner does in it to this app's server.

const message = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback
const none: Library = { documents: [], folders: [], uploads: [] }

const foldersOf = ({ documents, folders }: Library): DocumentFolder[] => folders.map(path => ({
  path, name: path.split('/').pop()!,
  count: documents.filter(d => d.kind === 'reference' && (d.folder === path || d.folder.startsWith(path + '/'))).length,
}))

export function Documents({ agent, name }: { agent: string; name: string }) {
  const { data: library = none, isPending: loading, isSuccess, error: failed } = useQuery(documentsOptions(agent))
  const ready = isSuccess || library !== none
  // The same library, as the shared lists read it. It changes with it.
  const { data: outputs = [], error: outputsFailed } = useQuery({ ...outputsOptions(agent), refetchInterval: false })
  const source = documentSource(agent)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ folder: string | null; done: number; total: number }>()
  const [viewing, setViewing] = useState<string>()
  // The view is in the address, so a link or a reload opens it again.
  const { query, page } = useRoute()
  const asked = query.get('view') ?? ''
  const view = page === 'documents' && ['agent', 'chat', 'final'].includes(asked) ? asked : null
  const show = (next: string | null) => navigate('/app/documents' + (next ? '?view=' + next : ''), { replace: true })

  const refresh = useCallback(async () => {
    await Promise.all([documentsOptions(agent).queryKey, queryKeys.outputs(agent)].map(queryKey => queryClient.invalidateQueries({ queryKey })))
  }, [agent])
  useEffect(() => onLive(event => {
    if (event.type === 'ready' || event.agent === agent && (event.type === 'document' || event.type === 'chat')) void refresh()
  }), [agent, refresh])

  const { documents, uploads } = library
  const folders = useMemo(() => foldersOf(library), [library])
  const files = useMemo(() => documents.filter(d => d.kind === 'reference').map((doc): FinderFile => {
    const path = [doc.folder, doc.name].filter(Boolean).join('/')
    return {
      id: doc.id, path, name: doc.name, entry: { path, size: doc.size, viewable: true }, original: doc.name, download: source.url(doc.id, true),
      status: doc.status === 'processing' ? 'processing' : 'ready', partial: doc.partial, shared: false,
    }
  }), [documents, source])
  // Earlier versions kept some attachments in the library.
  const attached = useMemo(() => [...uploads, ...documents.filter(d => d.kind === 'attachment')]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({ id, name, size, createdAt }) => ({ path: id, name, size, uploadedAt: new Date(createdAt), url: source.url(id, true) })), [uploads, documents, source])

  // One change at a time.
  const working = useRef(false)
  async function alone<T>(work: () => Promise<T>) {
    if (working.current) throw Error('Wait for the current operation to finish.')
    working.current = true
    setBusy(true); setError('')
    try { return await work() } finally { await refresh(); working.current = false; setBusy(false) }
  }
  async function upload(list: DocumentUpload[], folder: string | null, skipped: string[] = []) {
    if (!list.length || working.current) return
    const problem = documentUploadError(list.map(u => u.file))
    if (problem) return setError(problem)
    setNote('')
    setProgress({ folder, done: 0, total: list.length })
    await alone(async () => {
      const { sent, duplicates, error } = await sendUploads(list, ({ file, folder }) => source.upload(file, folder ?? ''), done => {
        setProgress({ folder, done, total: list.length })
        if (done % UPLOAD_BATCH === 0) void refresh()
      })
      if (error) setError((sent ? `${sent} of ${list.length} files were uploaded, then the upload stopped: ` : '') + message(error, 'Upload failed.'))
      setNote(leftOutNote(skipped, duplicates) ?? '')
    })
    setProgress(undefined)
  }

  const views: FinderView[] = [
    { id: 'agent', label: 'Made by ' + name, icon: Paperclip, count: ready ? outputs.length : undefined },
    { id: 'chat', label: 'Attached in chat', icon: MessageSquare, count: ready ? attached.length : undefined },
    { id: 'final', label: 'Final', title: 'Final files from ' + name, icon: Star, count: ready ? outputs.filter(o => o.final_at).length : undefined },
  ]
  const problem = error || (failed && ready ? 'Couldn’t update documents. Retrying automatically…' : '')
  const open = files.find(f => f.id === viewing)
  return <div className="tw flex h-full min-h-0 flex-col overflow-hidden bg-background">
    {(problem || note) && <div className="shrink-0 space-y-2 border-b border-border p-3">
      {problem && <Notice text={problem} role="alert" className="border-destructive/30 bg-destructive/5 text-destructive"
        dismiss="Dismiss error" onDismiss={error ? () => setError('') : undefined}/>}
      {note && <Notice text={note} role="status" className="border-border bg-card/40 text-foreground" dismiss="Dismiss upload result" onDismiss={() => setNote('')}/>}
    </div>}
    <DocumentFinder agentName={name} folders={folders} files={files} loading={loading} available={ready} busy={busy}
      unavailable={failed && !ready ? message(failed, 'Couldn’t load documents.') : null}
      uploadStatus={progress ? `Uploading to ${progress.folder ?? 'Reference Documents'}…` + (progress.total > UPLOAD_BATCH ? ` ${progress.done} of ${progress.total} done` : '') : null}
      canShareAll={false} scope="agent" onScope={() => {}}
      onUpload={(list, folder, skipped) => void upload(list, folder, skipped)}
      onCreate={path => alone(() => source.addFolder(path))}
      onDelete={item => alone(async () => { await (item.kind === 'folder' ? source.removeFolder(item.path) : source.remove(item.id)) })}
      onOpen={file => setViewing(file.id)} onError={setError}
      titleAccessory={<AgentFilesButton agentName={name} count={outputs.length} onShow={() => show('agent')}/>}
      views={views} activeView={view} onView={show}
      viewPane={view === 'chat'
        ? <ChatUploadsPane agentId={agent} agentName={name} uploads={attached} loading={loading} unavailable={failed && !ready ? message(failed, 'Couldn’t load attachments.') : null}/>
        : view && <AgentOutputsPane key={view} agentId={agent} agentName={name} outputs={outputs} loading={loading}
          loadError={outputsFailed && !ready ? message(outputsFailed, 'Couldn’t load your agent’s files.') : null} finalOnly={view === 'final'}/>}/>
    {open && <DocumentPreview key={open.id} agentId={agent} file={open} onClose={() => setViewing(undefined)}/>}
  </div>
}

const Notice = ({ text, role, className, dismiss, onDismiss }: { text: string; role: 'alert' | 'status'; className: string; dismiss: string; onDismiss?: () => void }) =>
  <div role={role} className={'flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ' + className}>
    <span className="min-w-0 flex-1">{text}</span>
    {onDismiss && <button type="button" onClick={onDismiss} aria-label={dismiss}
      className="rounded p-0.5 opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><X className="size-4"/></button>}
  </div>
