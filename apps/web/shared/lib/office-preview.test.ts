import * as xlsx from 'xlsx'
import { expect, it } from 'vitest'
import { readSheets } from './office-preview'

it('reads visible sheets as text, with formulas that have no result', async () => {
  const book = xlsx.utils.book_new()
  const sheet = xlsx.utils.aoa_to_sheet([['Seed', 'Packets'], ['<img src=x onerror=alert(1)>', 40]])
  sheet.B3 = { t: 'z', f: 'SUM(B2:B2)' } as xlsx.CellObject
  sheet['!ref'] = 'A1:B3'
  xlsx.utils.book_append_sheet(book, sheet, 'Order')
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['secret']]), 'Hidden')
  book.Workbook = { Sheets: [{ name: 'Order', Hidden: 0 }, { name: 'Hidden', Hidden: 1 }] }
  const sheets = await readSheets(xlsx.write(book, { type: 'array', bookType: 'xlsx' }))
  expect(sheets.map(s => s.name)).toEqual(['Order'])
  expect(sheets[0]).toMatchObject({ columns: ['A', 'B'], rowNumbers: [1, 2, 3], totalRows: 3 })
  expect(sheets[0].rows[1]).toEqual([{ text: '<img src=x onerror=alert(1)>', numeric: false }, { text: '40', numeric: true }])
})
