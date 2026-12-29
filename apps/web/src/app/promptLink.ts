import { useEffect } from 'react'
import { startChat } from './openChat'
import { useRoute } from './router'
import { getState, useStore } from './store'

// Links that fill in a prompt: /app/new?prompt=<text>&agent=<name or id>.
// The text waits in the box of a new chat. A link never sends anything.
//
// The text is a stranger's, on its way to the agent, so nothing in it may
// stay out of sight: characters that don't show can carry instructions.

const limit = 4000

// Zero-width and direction marks, Unicode tags, variation selectors, blank
// letters and control characters. Tab and newline stay.
const unseen = /[\u{E0100}-\u{E01EF}\u115f\u1160\u3164\uffa0\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\ufe00-\ufe0f]|\p{Cf}/u

/** The few that ordinary text needs: inside an emoji, after a keycap, and
 * between the letters of scripts that spell with them. */
function needed(c: string, before: string, after: string) {
  const emoji = /\p{Extended_Pictographic}/u
  if (c === '\u200d') return emoji.test(before) && emoji.test(after)
  if (c === '\ufe0f' || c === '\ufe0e') return emoji.test(before) || /[0-9#*]/.test(before)
  const letter = /[^\p{Script=Latin}\P{L}]/u
  return c === '\u200c' && letter.test(before) && letter.test(after)
}

export function cleanPrompt(raw: string) {
  const chars = Array.from(raw.replace(/\r\n?|[\u2028\u2029]/g, '\n')), kept: string[] = []
  let hidden = false
  chars.forEach((c, i) => {
    if (!unseen.test(c) || needed(c, kept.at(-1) ?? '', chars[i + 1] ?? '')) kept.push(c)
    else hidden = true
  })
  // A wall of empty lines would push the rest out of view.
  const text = Array.from(kept.join('').replace(/\n[ \t]*(?:\n[ \t]*){2,}/g, '\n\n').trim())
  const cut = text.length > limit
  return { text: text.slice(0, limit).join('').trimEnd(), note: 'This text came from a link. Read it before you send.' +
    (hidden ? ' It had hidden characters, which were removed: they can hide instructions.' : '') +
    (cut ? ` It was cut to ${limit.toLocaleString('en-US')} characters.` : '') }
}

const notes = new Map<string, string>()
/** What to say about the text a link put in this chat's box. */
export const linkNote = (chat: string) => notes.get(chat)
export const forgetLinkNote = (chat: string) => { notes.delete(chat) }

const plain = (name: string) => name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()

/** Follow a prompt link once the agents are known, from outside the app or
 * from a reply. */
export function usePromptLink() {
  const ready = useStore(s => s.phase === 'ready')
  const route = useRoute()
  useEffect(() => {
    if (!ready || !route.starts) return
    const { query } = route, { agents, active } = getState()
    const wanted = cleanPrompt(query.get('agent') ?? '').text, { text, note } = cleanPrompt(query.get('prompt') ?? '')
    const agent = agents.find(a => a.id === wanted) ?? agents.find(a => plain(a.name) === plain(wanted))
    // The link itself must not stay in the history, to be followed again.
    const chat = startChat(agent?.id ?? active, text || undefined, { replace: true })
    if (text) notes.set(chat, note)
  }, [ready, route])
}
