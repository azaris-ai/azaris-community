import { decodeText } from '@/lib/decode-text'
import type { FinderFile } from '@/lib/document-finder'
import { originalKind } from '@/lib/document-original'
import { documentSource } from '../../screens/documents/source'

// What a library file looks like when it is opened. Text is drawn as text, a
// PDF by the browser, and a Word file as the text the agent reads.

export type ReferenceDocumentPreview =
  | { type: 'original'; url: string; embeddable: boolean; text?: string }
  | { type: 'text'; content: string }

const pdfStart = (data: ArrayBuffer) => String.fromCharCode(...new Uint8Array(data.slice(0, 5))) === '%PDF-'

export async function loadReferenceDocument(agent: string, { id, name }: FinderFile): Promise<ReferenceDocumentPreview> {
  const source = documentSource(agent), url = source.url(id), kind = originalKind(name)
  if (kind === 'docx') return { type: 'original', url, embeddable: false, text: (await source.text(id).catch(() => '')).trim() || undefined }
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw Error('This file is no longer available.')
  const data = await response.arrayBuffer()
  if (kind !== 'pdf') return { type: 'text', content: decodeText(data) }
  // A frame shows nothing at all for a file that isn't a PDF.
  if (!pdfStart(data)) throw Error('This file couldn’t be shown here. Download it to open it.')
  return { type: 'original', url, embeddable: true }
}
