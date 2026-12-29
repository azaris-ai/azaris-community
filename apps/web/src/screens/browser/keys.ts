import type { Input } from './live'

// Keys and clicks for a browser on Linux, whatever this computer is.

type Mods = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }
const alt = 1, ctrl = 2, shift = 8

/** Command does there what Control does. */
export const modifiers = (e: Mods) => (e.altKey ? alt : 0) | (e.ctrlKey || e.metaKey ? ctrl : 0) | (e.shiftKey ? shift : 0)

const codes: Record<string, number> = {
  Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34, ' ': 32, Meta: 17,
}

type Key = Mods & { key: string; code: string; keyCode: number }

/** Pasting arrives as text, and copying would fill the other computer's clipboard. */
export const keptHere = (e: Key) => (e.metaKey || e.ctrlKey) && !e.altKey && ['v', 'c'].includes(e.key.toLowerCase())

export function keyInput(e: Key, up = false): Input {
  const key = e.key === 'Meta' ? 'Control' : e.key
  const input = { type: 'key', key, code: e.code.replace('Meta', 'Control'), keyCode: codes[e.key] ?? e.keyCode ?? 0, modifiers: modifiers(e) }
  if (up) return { ...input, event: 'keyUp' }
  // With a character it types itself. Alt makes characters on a Mac.
  const text = e.key === 'Enter' ? '\r' : e.key.length === 1 && !e.metaKey && !e.ctrlKey ? e.key : undefined
  return text ? { ...input, event: 'keyDown', text, ...(e.key !== 'Enter' && { modifiers: input.modifiers & ~alt }) } : { ...input, event: 'rawKeyDown' }
}
