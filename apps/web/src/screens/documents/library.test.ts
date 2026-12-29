import { expect, it, vi } from 'vitest'
import { droppedFolderName, fileSlug, folderSlug } from '@/lib/document-names'
import { sendUploads } from './library'

it('shows the names the server will use', () => {
  expect(fileSlug('Plant Sale — Plan (v2).MD')).toBe('plant-sale-plan-v2.md')
  expect(folderSlug('  April / Rota! ')).toBe('april-rota')
  expect(folderSlug('!?')).toBe('')
  expect(droppedFolderName('❤️')).toMatch(/^folder-[0-9a-f]{6}$/)
  expect(fileSlug('Отчёт 2025.txt')).toBe('отчёт-2025.txt')
  expect(fileSlug('Résumé.docx')).toBe('résumé.docx')
  // TestDocumentNames in Go has the same two.
  expect(fileSlug('The minutes of the annual general meeting of the garden co-op in 2025.md')).toBe('the-minutes-of-the-annual-general-meeting-of-the-garden-c-1d73ac.md')
  expect(fileSlug('❤️.txt')).toBe('document-3bba4c.txt')
})

it('uploads a few at a time, keeps one of two equal names, and stops at a failure', async () => {
  const file = (name: string) => ({ file: new File(['xxx'], name), folder: null })
  const send = vi.fn(async (_: unknown) => {}), progress: number[] = []
  expect(await sendUploads(['a.md', 'A.md', 'b.md'].map(file), send, n => progress.push(n))).toEqual({ sent: 2, duplicates: ['A.md'], error: undefined })
  expect(progress.at(-1)).toBe(3)
  const failing = vi.fn(async ({ file }: { file: File }) => { if (file.name === 'b.md') throw Error('The library is full.') })
  const result = await sendUploads(['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'f.md'].map(file), failing, () => {})
  expect(result.error).toEqual(Error('The library is full.'))
  expect(result.sent).toBeLessThan(5)
})
