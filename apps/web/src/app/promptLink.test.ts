import { expect, it } from 'vitest'
import { cleanPrompt } from './promptLink'

it('drops characters that cannot be seen, and says so', () => {
  const { text, note } = cleanPrompt('Pay​ the‍ inv⁠oice‮⁦ now﻿­\u{E0100}\u0007')
  expect(text).toBe('Pay the invoice now')
  expect(note).toContain('hidden characters')
  expect(cleanPrompt('pay‌pal').text).toBe('paypal')
})

it('keeps the ones that ordinary text needs', () => {
  for (const text of ['\u{1F468}‍\u{1F469}‍\u{1F467}', '❤️', '1️⃣', 'می‌خواهم']) {
    expect(cleanPrompt(text)).toEqual({ text, note: 'This text came from a link. Read it before you send.' })
  }
})

it('keeps lines, folds walls of empty ones and cuts a very long text', () => {
  expect(cleanPrompt('  a\r\nb\rc d\n\n \n\n\ne ').text).toBe('a\nb\nc\nd\n\ne')
  const long = cleanPrompt('x'.repeat(5000))
  expect(long.text).toHaveLength(4000)
  expect(long.note).toContain('cut to 4,000 characters')
})
