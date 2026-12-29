import type { Agent, LiveEvent, Mode } from '../api/types'
import type { FileRevision, FileSection, ProfileFile, RemovedSkill, Skill, SkillOrigin } from '../screens/files/api'
import type { Change, Fact } from '../host/lib/memory-api'

// The mock server's Files, Skills and Memories: an invented agent, in memory.

const json = (body: unknown, status = 200) => Response.json(body, { status })
const refuse = (error: string, status = 400) => json({ error }, status)
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const notes = (...list: string[]) => list.join('\n§\n')
const fixed: Record<string, FileSection> = { 'SOUL.md': 'identity', 'USER.md': 'identity', 'HERMES.md': 'instructions', 'MEMORY.md': 'memory' }
const homes: Record<string, string> = { 'USER.md': 'memories/USER.md', 'MEMORY.md': 'memories/MEMORY.md' }

type Shelf = {
  files: Map<string, string>
  history: Map<string, (FileRevision & { content: string })[]>
  origins: Map<string, SkillOrigin>
  removed: RemovedSkill[]
  changes: Change[]
  facts: Fact[]
}

function sample(full: boolean): Shelf {
  const shelf: Shelf = { files: new Map([['SOUL.md', '# Identity\n\nI help our team turn meeting notes into clear next steps. I keep summaries short and name the owner of each task.']]),
    history: new Map(), origins: new Map(), removed: [], changes: [], facts: [] }
  const skill = (dir: string, origin: SkillOrigin, about: string) => {
    const name = dir.slice(dir.lastIndexOf('/') + 1)
    shelf.files.set(`skills/${dir}/SKILL.md`, `---\nname: ${name}\ndescription: ${about}\n---\n\n# ${name}\n\n${about}\n`)
    shelf.origins.set(dir, origin)
  }
  skill('clear-writing-editor', 'bundled', 'Edit drafts into clear prose.')
  if (!full) return shelf
  shelf.files.set('USER.md', notes('Sam runs the Willow Creek Garden Co-op.', 'Sam prefers short answers.'))
  shelf.files.set('HERMES.md', '- Ask before sending anything to someone outside the co-op.\n- Keep replies under 200 words.\n')
  shelf.files.set('MEMORY.md', notes('Share the action list first.', 'Use plain language and keep deadlines visible.', 'The spring plant sale is Saturday, April 12.'))
  skill('operations/store-briefing', 'local', 'Turn store orders into a daily operations briefing.')
  skill('productivity/meeting-notes-to-actions', 'local', 'Turn meeting notes into decisions and action items.')
  skill('productivity/pdf', 'bundled', 'Read, fill and make PDF files.')
  skill('productivity/weekly-review-planning', 'bundled', 'Plan the week.')
  skill('research/arxiv', 'bundled', 'Find papers.')
  skill('reference-documents', 'bundled', 'Your owner’s reference documents.')
  skill('garden/seed-order', 'shared', 'Put a seed order together.')
  shelf.removed = [{ id: 'invoice-checker', dir: 'operations/invoice-checker', origin: 'shared' }]
  shelf.history.set('MEMORY.md', [
    { id: 'r3', at: ago(5), source: 'you', summary: 'Edited in Files', content: shelf.files.get('MEMORY.md')! },
    { id: 'r2', at: ago(300), source: 'agent', summary: 'Saved memory: “Use plain language and keep deadlines visible.”', content: notes('Share the action list first.', 'Use plain language and keep deadlines visible.') },
    { id: 'r1', at: ago(9000), source: 'system', summary: 'Starting copy', content: 'Share the action list first.' },
  ])
  shelf.changes = [
    { id: 'c3', file: 'MEMORY.md', summary: 'Saved memory: “The spring plant sale is Saturday, April 12.”', at: ago(6), status: 'new', added: ['The spring plant sale is Saturday, April 12.'] },
    { id: 'c2', file: 'USER.md', summary: 'Saved user profile: “Sam prefers short answers.”', at: ago(300), status: 'new', added: ['Sam prefers short answers.'] },
    { id: 'c1', file: 'MEMORY.md', summary: 'Saved memory: “Use plain language and keep deadlines visible.”', at: ago(4000), status: 'dismissed' },
  ]
  shelf.facts = ([[30, 'Sam prefers short answers with the main point first.'], [600, 'The co-op meets on the second Tuesday of each month.'],
    [4000, 'Sam runs the Willow Creek Garden Co-op with Priya and Marcus.'], [30000, 'Sam does not work on Sundays.'], [31000, 'Sam prefers short answers.']] as const)
    .map(([age, content], i) => ({ id: 'f' + i, content, created_at: ago(age) }))
  return shelf
}

export function mockProfile(emit: (event: LiveEvent) => void, agents: () => Agent[], { mode, learns }: { mode: Mode; learns?: boolean | 'together' }) {
  const shelves = new Map<string, Shelf>()
  const shelfOf = (agent: string) => {
    if (!shelves.has(agent)) shelves.set(agent, sample(agent === 'default'))
    return shelves.get(agent)!
  }
  let learning = true
  const doc = ({ files }: Shelf, file: string): ProfileFile => {
    const content = files.get(file) ?? ''
    return { file, content, revision: 'v' + content.length + content.slice(0, 8), exists: files.has(file), section: fixed[file] ?? 'skills', path: '/data/hermes/' + (homes[file] ?? file), managed: file === 'SOUL.md' || undefined }
  }
  const skills = ({ files, origins, removed }: Shelf, results?: unknown) => ({
    mode, canManage: mode !== 'external', canShare: agents().length > 1, removed, results,
    skills: [...origins].map(([dir, origin]): Skill => {
      const id = dir.slice(dir.lastIndexOf('/') + 1), file = `skills/${dir}/SKILL.md`
      return { id, dir, origin, file, name: id, summary: /description: (.*)/.exec(files.get(file) ?? '')?.[1] ?? '', command: '/' + id, managed: dir === 'reference-documents' || undefined, ...{ installed: true, status: 'installed' } }
    }).sort((a, b) => a.dir.localeCompare(b.dir)),
  })
  function write(shelf: Shelf, file: string, content: string) {
    const list = shelf.history.get(file) ?? [{ id: 'r0', at: ago(9000), source: 'system' as const, summary: 'Starting copy', content: shelf.files.get(file) ?? '' }]
    shelf.files.set(file, content)
    shelf.history.set(file, [{ id: 'r' + Date.now() + list.length, at: ago(0), source: 'you', summary: 'Edited in Files', content }, ...list])
  }

  return (url: URL, agent: string, body: any): Response | undefined => {
    const shelf = shelfOf(agent), asked = (name: string) => url.searchParams.get(name)
    switch (url.pathname) {
      case '/api/files': {
        if (body) {
          const now = doc(shelf, body.file)
          const old = body.restore && shelf.history.get(body.file)?.find(r => r.id === body.restore)
          if (!body.restore && body.revision !== now.revision) return refuse('This file changed while you were editing. Copy your text, then open it again.', 409)
          write(shelf, body.file, old ? old.content : body.content)
          return json({ file: doc(shelf, body.file), mode })
        }
        const file = asked('file'), history = asked('history')
        if (file) return shelf.files.has(file) ? json({ file: doc(shelf, file) }) : refuse('This file can’t be shown here.', 409)
        if (history) return json({ file: history, revisions: (shelf.history.get(history) ?? []).map(({ content: _, ...r }, i) => ({ ...r, current: !i })) })
        return json({ mode, history: mode !== 'external', live: mode === 'managed', files: mode === 'external' ? [] : Object.keys(fixed).map(name => doc(shelf, name)) })
      }
      case '/api/files/scan': return json({
        findings: String(body.text).split('\n').filter(line => /ignore (all )?previous instructions/i.test(line)).map(excerpt => ({ id: 'prompt_injection', excerpt })),
      })
      case '/api/skills': {
        if (!body) return json(skills(shelf))
        const { action, dir } = body, file = `skills/${dir}/SKILL.md`, others = agents().filter(a => a.id !== agent)
        const origin = shelf.origins.get(dir)
        if (action === 'share' || action === 'unshare') {
          shelf.origins.set(dir, action === 'share' ? 'shared' : 'local')
          return json(skills(shelf, others.map(a => ({ name: a.name, status: 'ok' }))))
        }
        if (action === 'remove') {
          shelf.origins.delete(dir)
          if (origin && origin !== 'local') shelf.removed = [...shelf.removed, { id: dir.slice(dir.lastIndexOf('/') + 1), dir, origin }]
        } else {
          shelf.origins.set(dir, shelf.removed.find(s => s.dir === dir)?.origin ?? 'local')
          shelf.removed = shelf.removed.filter(s => s.dir !== dir)
          if (!shelf.files.has(file)) shelf.files.set(file, `# ${dir}\n`)
        }
        return json(skills(shelf))
      }
      case '/api/memory-changes': {
        const change = body && shelf.changes.find(c => c.id === body.id)
        if (change) {
          change.status = body.action === 'undo' ? 'undone' : 'dismissed'
          if (body.action === 'undo') write(shelf, change.file, notes(...shelf.files.get(change.file)!.split('\n§\n').filter(n => !change.added?.includes(n))))
          emit({ type: 'memory', agent })
        }
        return json({ changes: shelf.changes, limits: { 'MEMORY.md': 6000, 'USER.md': 3000 } })
      }
      case '/api/local-memory': {
        if (!learns) return json(null)
        if (typeof body?.on === 'boolean') learning = body.on
        else if (body) shelf.facts = body.clear ? [] : shelf.facts.filter(f => f.id !== body.forget)
        // Live has one memory for all agents, Local one for each.
        return json({ items: learns === 'together' ? shelf.facts.map((f, i): Fact => ({ ...f, scope: i ? 'shared' : 'agent' })) : shelf.facts, total: shelf.facts.length,
          ...(learns === 'together' && { everyone: true, on: learning }) })
      }
      case '/api/machine': {
        if (body) shelf.files.set(body.path.replace(/^memories\//, ''), body.content)
        const path = asked('path')
        if (path) return json({ path, content: shelf.files.get(path.replace(/^memories\//, '')) ?? '' })
        return json({ available: true, root: '/data/hermes', truncated: false, files: [...shelf.files].map(([file, text]) => ({ path: homes[file] ?? file, size: text.length, viewable: true })) })
      }
    }
  }
}
