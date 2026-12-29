import type { LiveEvent } from '../api/types'
import { fileSlug, folderSlug } from '../host/lib/document-names'
import type { Doc, Library } from '../screens/documents/library'

// The mock server's Documents: a few invented files, kept in memory.

type Bytes = { data: string | ArrayBuffer; size: number; type: string }
const text = (data: string): Bytes => ({ data, size: data.length, type: 'text/plain; charset=utf-8' })
const json = (body: unknown, status = 200) => Response.json(body, { status })
const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + '/')

export function mockDocuments(emit: (event: LiveEvent) => void) {
  const shelves = new Map<string, { library: Library; bytes: Map<string, Bytes> }>()
  let made = 1

  function shelfOf(agent: string) {
    if (!shelves.has(agent)) {
      const shelf = { library: { documents: [], folders: [], uploads: [] } as Library, bytes: new Map<string, Bytes>() }
      shelves.set(agent, shelf)
      if (agent === 'default') {
        add(shelf, 'plant-sale-plan.md', '', 'reference', text('# Plant sale plan\n\n- Date: Saturday, April 12\n- Budget: $1,200\n'), 3000)
        add(shelf, 'volunteer-list.csv', 'rota', 'reference', text('Name,Saturday\nPriya,April 5\nMarcus,April 12\n'), 2900)
        add(shelf, 'Planning sync summary.md', '', 'output', text('## Planning sync\n\n- The sale moves to **Saturday, April 12**.\n- Marcus drafts the rota.\n'), 4).final = true
        add(shelf, 'Watering rota draft.md', '', 'output', text('# Watering rota\n\n- April 5: Priya\n- April 12: Marcus\n'), 190)
      }
    }
    return shelves.get(agent)!
  }
  function add(shelf: ReturnType<typeof shelfOf>, name: string, folder: string, kind: Doc['kind'], blob: Bytes, minutes = 0): Doc {
    const doc: Doc = { id: (made++).toString(16).padStart(32, '0'), name, folder, kind, size: blob.size, final: false, status: 'ready', createdAt: new Date(Date.now() - minutes * 60_000).toISOString() }
    shelf.bytes.set(doc.id, blob)
    shelf.library.documents = [doc, ...shelf.library.documents.filter(d => kind !== 'reference' || d.kind !== kind || d.name !== name || d.folder !== folder)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    keep(shelf.library, folder)
    return doc
  }
  function keep(library: Library, folder: string) {
    for (let path = folder; path; path = path.slice(0, Math.max(0, path.lastIndexOf('/')))) if (!library.folders.includes(path)) library.folders.push(path)
    library.folders.sort()
  }

  return async (url: URL, init: RequestInit, agent: string, body: any): Promise<Response | undefined> => {
    const id = url.searchParams.get('id')
    if (url.pathname === '/api/file') {
      const { library, bytes } = shelfOf(agent)
      const doc = library.documents.find(d => d.id === id), blob = bytes.get(id ?? '')
      if (!doc || !blob) return json({ error: 'This file no longer exists.' }, 404)
      return new Response(blob.data, { headers: { 'Content-Type': blob.type || 'application/octet-stream' } })
    }
    if (url.pathname !== '/api/documents') return
    const shelf = shelfOf(agent), { library } = shelf
    if (init.method !== 'POST') {
      const data = shelf.bytes.get(id ?? '')?.data
      return id ? json({ text: typeof data === 'string' ? data : 'The text of this file.' }) : json(library)
    }
    let answer: unknown = { ok: true }
    if (!body) {
      const form = init.body instanceof FormData ? init.body : await new Request(url, init).formData()
      const file = form.get('file') as File, folder = String(form.get('folder') ?? '')
      answer = { document: add(shelf, fileSlug(file.name), folder, 'reference', { data: await file.arrayBuffer(), size: file.size, type: file.type }) }
    } else if (body.action === 'delete') library.documents = library.documents.filter(d => d.id !== body.id)
    else if (body.action === 'final') library.documents = library.documents.map(d => d.id === body.id ? { ...d, final: body.final } : d)
    else if (body.action === 'folder') {
      const folder = body.folder.split('/').map(folderSlug).join('/')
      keep(library, folder)
      answer = { folder }
    } else if (body.action === 'deleteFolder') {
      library.folders = library.folders.filter(f => !inside(f, body.folder))
      library.documents = library.documents.filter(d => !inside(d.folder, body.folder))
    }
    emit({ type: 'document', agent })
    return json(answer, body ? 200 : 201)
  }
}
