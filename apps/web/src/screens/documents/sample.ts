import { fileSlug, folderSlug } from '@/lib/document-names'
import type { Doc, Library, Source } from './library'

// Replay has no storage, so its library lives in this tab: a few fictional
// files to look around in, and whatever is added until the page reloads.

const now = Date.now()
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
const files: [Partial<Doc> & { name: string }, string][] = [
  [{ name: 'spring-plant-sale.md', folder: 'garden-co-op', createdAt: ago(2800) }, '# Spring plant sale\n\nThe sale moves to **Saturday, April 12** and runs from 9 to 1.\n\n- Seed budget: $1,200\n- Marcus drafts the watering rota\n- Dana sends the grant application by March 14\n'],
  [{ name: 'volunteers.csv', folder: 'garden-co-op', createdAt: ago(2790) }, 'Name,Day,Task\nPriya Raman,Saturday,Seedlings\nMarcus Bell,Saturday,Watering\nDana Okafor,Sunday,Stall\n'],
  [{ name: 'house-style.txt', createdAt: ago(9000) }, 'Short sentences. Plain words. Say the date and the price first.\n'],
  [{ name: 'April watering rota.md', kind: 'output', final: true, createdAt: ago(190) }, '# April watering rota\n\n| Saturday | Volunteers |\n| --- | --- |\n| April 5 | Priya, Marcus |\n| April 12 | Dana, Priya |\n'],
  [{ name: 'Seed order.csv', kind: 'output', createdAt: ago(55) }, 'Seed,Packets,Price\nTomato,40,$120\nBasil,25,$50\n'],
]

const texts = new Map<string, Blob>(), urls = new Map<string, string>()
let library: Library = { folders: ['garden-co-op'], uploads: [], documents: [] }
for (const [doc, text] of files) add(doc, new Blob([text], { type: 'text/plain' }))

function add(doc: Partial<Doc> & { name: string }, blob: Blob): Doc {
  const made: Doc = { id: crypto.randomUUID(), folder: '', kind: 'reference', size: blob.size, final: false, createdAt: new Date().toISOString(), ...doc }
  texts.set(made.id, blob)
  library = { ...library, documents: [made, ...library.documents.filter(d => made.kind === 'output' || d.kind !== made.kind || d.folder !== made.folder || d.name !== made.name)] }
  for (let path = made.folder; path; path = path.slice(0, Math.max(0, path.lastIndexOf('/')))) keepFolder(path)
  return made
}
function keepFolder(path: string) {
  if (!library.folders.includes(path)) library = { ...library, folders: [...library.folders, path].sort() }
}
const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + '/')

export const sampleSource: Source = {
  load: async () => library,
  upload: async (file, folder) => add({ name: fileSlug(file.name), folder }, file),
  remove: async id => { library = { ...library, documents: library.documents.filter(d => d.id !== id) } },
  star: async (id, final) => { library = { ...library, documents: library.documents.map(d => d.id === id ? { ...d, final } : d) } },
  async addFolder(path) {
    const made = path.split('/').map((part, i, all) => i < all.length - 1 ? part : folderSlug(part)).join('/')
    keepFolder(made)
    return made
  },
  async removeFolder(path) {
    library = { ...library, folders: library.folders.filter(f => !inside(f, path)), documents: library.documents.filter(d => !inside(d.folder, path)) }
  },
  url(id) {
    const blob = texts.get(id)
    if (blob && !urls.has(id)) urls.set(id, URL.createObjectURL(blob))
    return urls.get(id) ?? ''
  },
  text: async id => /\.docx$/.test(library.documents.find(d => d.id === id)?.name ?? '') ? '' : await texts.get(id)?.text() ?? '',
}
