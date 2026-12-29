import type { FileNode } from '@/lib/types'

// What the Files page says about this app's files, where that differs from
// the hosted product's.

/** The longer story of each section. `{agent}` stands for the agent's name. */
export const sectionHelp = {
  identity: 'SOUL.md gives {agent} its personality and voice. Its name is set in Settings; everything here is yours to write. USER.md is the profile {agent} keeps of you.',
  instructions: 'HERMES.md is yours: write standing instructions in plain words, like who to copy on emails or what never to do, and {agent} reads them every time.',
  memory: 'MEMORY.md is {agent}’s own notebook: facts and decisions it chose to keep. Files under memories/ are older notes it archived. The Memories tab shows the same notes with review tools; this is the raw text.',
  skills: 'A skill is a folder with instructions for one kind of task. {agent} reads it when a task calls for it, or when you type its name after a slash. Shared skills are on all your agents, and an edit reaches every one of them.',
}

const instructions = 'Instructions/'

/** One line on what a file is for. An agent reads only one instructions file. */
export function fixedFilePurpose(path: string, nodes: readonly FileNode[]) {
  const has = (name: string) => nodes.some(f => f.display_path === instructions + name && f.exists)
  switch (path) {
    case 'Identity/SOUL.md': return 'Personality, tone, how it introduces itself'
    case 'Identity/USER.md': return 'What it has learned about you'
    case 'Memory/MEMORY.md': return 'Its own notebook'
    case instructions + 'HERMES.md': return has('.hermes.md') ? 'Not read while .hermes.md is here' : 'Your standing instructions, in your own words'
    case instructions + '.hermes.md': return 'Read in place of HERMES.md'
    case instructions + 'AGENTS.md': {
      const first = ['.hermes.md', 'HERMES.md'].find(has)
      return first ? `Not read while ${first} is here` : 'Read until you write HERMES.md'
    }
  }
}

/** The name of a file the agent's safety check reads before the agent does.
 * It follows SOUL.md as written, but one flagged line makes it skip a whole
 * instructions file. */
export const safetyCheckedFile = (path: string) =>
  path === 'Identity/SOUL.md' || path.startsWith(instructions) ? path.slice(path.lastIndexOf('/') + 1) : null

/** What to know before changing a file on the agent's computer. */
export function liveFileNote(path: string) {
  if (path === 'config.yaml') return 'Azaris writes this file again on restart, which may override this edit.'
  if (path === 'SOUL.md') return 'This file includes an Azaris-managed block, which is written again on restart.'
  return null
}

/** A removed Azaris skill is listed, so it can be added back. */
export const bundledSkillsReturn = true
