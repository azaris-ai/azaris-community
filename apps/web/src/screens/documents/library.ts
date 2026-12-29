import { fileSlug } from '@/lib/document-names'
import type { DocumentUpload } from '@/lib/document-library'
import { agentFetch, ApiError, get, post } from '../../api/client'

// The document library: what it holds and the requests behind it.

export type Kind = 'reference' | 'attachment' | 'output'
export type Doc = {
  id: string; name: string; folder: string; kind: Kind; size: number; final: boolean; createdAt: string
  /** `processing` while the agent's copy of its text is being made. */
  status?: 'ready' | 'processing'
  /** Not all of its text could be read for the agent. */
  partial?: boolean
}
/** A file the owner attached in a chat. */
export type ChatUpload = { id: string; name: string; size: number; createdAt: string }
export type Library = { documents: Doc[]; folders: string[]; uploads: ChatUpload[] }

/** Where the page keeps its files: this agent on the server, or in Replay
 * only this tab. */
export type Source = {
  load(signal?: AbortSignal): Promise<Library>
  upload(file: File, folder: string): Promise<Doc>
  remove(id: string): Promise<unknown>
  star(id: string, final: boolean): Promise<unknown>
  addFolder(path: string): Promise<string>
  removeFolder(path: string): Promise<unknown>
  url(id: string, download?: boolean): string
  /** What the agent reads from a document. */
  text(id: string): Promise<string>
}

export function serverSource(agent: string): Source {
  const act = (body: object) => post<{ folder: string }>('/api/documents', body, { agent })
  return {
    load: async signal => {
      const list = await get<Partial<Library>>('/api/documents', { agent, signal })
      return { documents: list.documents ?? [], folders: list.folders ?? [], uploads: list.uploads ?? [] }
    },
    async upload(file, folder) {
      const form = new FormData()
      form.append('kind', 'reference')
      form.append('folder', folder)
      form.append('file', file, file.name.normalize('NFC')) // a Mac may hand over é as two characters
      const response = await agentFetch('/api/documents', { method: 'POST', body: form, agent })
      const data = await response.json().catch(() => undefined)
      if (!response.ok || !data?.document) throw new ApiError(data?.error ?? `Couldn’t upload ${file.name}.`, response.status)
      return data.document
    },
    remove: id => act({ action: 'delete', id }),
    star: (id, final) => act({ action: 'final', id, final }),
    addFolder: async folder => (await act({ action: 'folder', folder })).folder,
    removeFolder: folder => act({ action: 'deleteFolder', folder }),
    url: (id, download) => '/api/file?' + new URLSearchParams({ id, agent, ...(download && { download: '1' }) }),
    text: async id => (await get<{ text: string }>('/api/documents?id=' + encodeURIComponent(id), { agent })).text,
  }
}

/** Uploads a few at a time. A file with the name of an earlier one in the
 * same upload is left out. A failure ends it: `sent` says how far it got. */
export async function sendUploads(uploads: DocumentUpload[], send: (upload: DocumentUpload) => Promise<unknown>, onProgress: (done: number) => void) {
  const taken = new Set<string>(), duplicates: string[] = []
  const queue = uploads.filter(({ file, folder }) => {
    const path = (folder ?? '') + '/' + fileSlug(file.name)
    if (taken.has(path)) { duplicates.push(file.name); return false }
    taken.add(path)
    return true
  })
  let sent = 0, next = 0, error: unknown
  async function work() {
    while (!error && next < queue.length) {
      try { await send(queue[next++]) } catch (problem) { error ??= problem; return }
      onProgress(++sent + duplicates.length)
    }
  }
  await Promise.all([work(), work(), work()])
  return { sent, duplicates, error }
}
