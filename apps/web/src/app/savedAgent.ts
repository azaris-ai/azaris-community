import type { Agent, Mode, Roster } from '../api/types'

// Which agent this browser had open, and names saved by earlier releases.

const prefix = 'azaris.community.'

export function rememberedAgent(mode: Mode) {
  try { return localStorage.getItem(prefix + 'selected.' + mode) } catch { return null }
}

export function rememberAgent(mode: Mode, id: string) {
  try { localStorage.setItem(prefix + 'selected.' + mode, id) } catch { /* This tab only. */ }
}

/** Earlier releases kept the main agent's name and colour in the browser. A
 * managed server saves them itself. Elsewhere they still apply until the
 * server has been told something newer. */
export function withSavedProfile(roster: Roster): Agent[] {
  if (roster.mode === 'managed') return roster.agents
  try {
    const raw = localStorage.getItem(prefix + 'profile.' + roster.mode) ?? localStorage.getItem(prefix + 'agent')
    const saved = JSON.parse(raw ?? 'null')
    if (typeof saved?.name === 'string' && saved.name.trim() && /^#[a-f0-9]{6}$/i.test(saved.color)) {
      const name = Array.from<string>(saved.name.trim()).slice(0, 60).join('')
      return roster.agents.map(a => a.id === 'default' && a.name === 'Atlas' && a.color === '#3868ee' ? { ...a, name, color: saved.color } : a)
    }
  } catch { /* Storage is optional. */ }
  return roster.agents
}

export function rememberProfile(mode: Mode, { id, name, color }: Agent) {
  if (mode === 'managed' || id !== 'default') return
  try { localStorage.setItem(prefix + 'profile.' + mode, JSON.stringify({ name, color })) } catch { /* Server only. */ }
}
