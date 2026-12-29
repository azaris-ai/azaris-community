import type { FileContent, FileNode, FileRevision, FilesTree, RuntimeFileContent, RuntimeFilesListing, SharedSkill, SkillShareResult } from '@/lib/types'
import { agentFetch, ApiError, get, post } from '../../api/client'
import type { ChatFile } from '../../api/types'
import { getState } from '../../app/store'
import * as files from '../../screens/files/api'

// Files on their way into a message. The shared box writes each one into the
// text as a marker with a path. Here a file has an ID instead, so the path is
// made up from it, and takeFiles turns the markers back into files.

const most = 20
const marker = /\n*\[User attached a file saved at ([^\]\s]+)\]/g

export const filePath = ({ id, name }: Pick<ChatFile, 'id' | 'name'>) => `/files/${id}/${encodeURIComponent(name)}`
export const fileAt = (path: string) => {
  const [, id, name] = /^\/files\/([^/]+)\/(.+)$/.exec(path) ?? []
  return id ? { id, name: decodeURIComponent(name) } : undefined
}
export const fileMarker = (file: Pick<ChatFile, 'id' | 'name'>) => `[User attached a file saved at ${filePath(file)}]`

/** What was put in a box in this window. A marker for anything else is text. */
const sent = new Map<string, ChatFile>()
/** An agent connected from outside takes no files, only what is in them. */
const texts = new Map<string, string>()

async function readText(file: File) {
  if (file.size > 16000 || !/\.(txt|md|csv)$/i.test(file.name)) throw Error('choose a small .txt, .md or .csv file')
  const text = await file.text()
  if (text.includes('\0')) throw Error('choose a text file')
  return text
}

export async function uploadChatAttachment(agent: string, file: File): Promise<{ path: string }> {
  const { mode } = getState()
  if (mode === 'replay') throw Error('the demo takes no files')
  if (mode === 'external') {
    const text = await readText(file), path = filePath({ id: crypto.randomUUID(), name: file.name })
    texts.set(path, text)
    return { path }
  }
  const form = new FormData()
  form.append('file', file, file.name)
  const response = await agentFetch('/api/file', { method: 'POST', agent, body: form })
  const data = await response.json().catch(() => undefined)
  if (!response.ok || !data?.file) throw new ApiError(typeof data?.error === 'string' ? data.error : 'upload failed', response.status)
  const path = filePath(data.file)
  sent.set(path, data.file)
  return { path }
}

/** A message from the box: its words, and the files that go with it. */
export function takeFiles(body: string) {
  const found: ChatFile[] = [], added: string[] = []
  const message = body.replace(marker, (whole, path: string) => {
    const file = sent.get(path), text = texts.get(path)
    if (file) found.push(file)
    else if (text !== undefined) added.push(text)
    else return whole
    return ''
  }).trim()
  if (found.length > most) throw Error(`Only ${most} files fit in one message.`)
  return { message: [message, ...added].filter(Boolean).join('\n\n'), files: found }
}

export const apiErrorMessage = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback

// The agent's own files. The page names one Section/file, this app's server
// just file, which for a skill starts with skills/.

const sections = { identity: 'Identity', instructions: 'Instructions', memory: 'Memory', skills: 'Skills' }
const fileOf = (path: string) => path.startsWith('Skills/') ? path.replace('Skills/', 'skills/') : path.slice(path.indexOf('/') + 1)
const skillDir = (path: string) => path.replace(/^Skills\//, '').replace(/\/SKILL\.md$/, '')
const change = (agent: string, action: 'add' | 'remove' | 'share' | 'unshare', dir: string) => files.changeSkill(agent, action, dir, getState().mode)

const spec = (f: Pick<files.ProfileFile, 'file' | 'section' | 'path'>) =>
  ({ display_path: sections[f.section] + '/' + f.file.replace(/^skills\//, ''), runtime_path: f.path, category: f.section, editable_by_customer: true })
const content = (f: files.ProfileFile): FileContent =>
  ({ ...spec(f), content: f.content, sha256: f.revision, size: f.content.length, managed: !!f.managed })

export async function listFiles(agent: string): Promise<FilesTree> {
  const [profile, list] = await Promise.all([files.readProfile(agent), files.readSkills(agent)])
  return {
    files: [
      ...profile.files.map((f): FileNode => ({ ...spec(f), exists: f.exists, size: f.content.length, sha256: f.revision })),
      ...list.skills.map((s): FileNode => ({
        ...spec({ file: s.file, section: 'skills', path: s.file }), editable_by_customer: !s.managed, exists: true, size: 0, origin: s.origin, skill: s.id, skill_dir: s.dir,
      })),
    ],
    shared_skills: list.removed.map((s): SharedSkill =>
      ({ slug: s.id, name: s.id, description: '', dir: s.dir, origin: s.origin, on_agent: false, excluded: true, updated_at: '' })),
    live: true, machine: !!profile.live, can_manage: list.canManage, can_share: list.canShare,
  }
}

export const readFile = async (agent: string, path: string) => content(await files.readFile(agent, fileOf(path)))
export const writeFile = async (agent: string, { path, content: text, baseSha256 }: { path: string; content: string; baseSha256: string }) =>
  ({ file: content(await files.writeFile(agent, { file: fileOf(path), content: text, revision: baseSha256, mode: getState().mode })) })
export const revertFile = async (agent: string, { path, revisionId }: { path: string; revisionId: string }) =>
  ({ file: content(await files.writeFile(agent, { file: fileOf(path), restore: revisionId, mode: getState().mode })) })
/** Oldest first. */
export const listRevisions = async (agent: string, path: string) => (await files.readHistory(agent, fileOf(path))).reverse()
  .map((r): FileRevision => ({ id: r.id, source: r.source === 'you' ? 'customer' : r.source, change_summary: r.summary, created_at: r.at }))

const shared = async (list: Promise<files.SkillList>): Promise<{ results: SkillShareResult[] }> => ({ results: (await list).results ?? [] })
export const shareSkill = (agent: string, path: string) => shared(change(agent, 'share', skillDir(path)))
export const unshareSkill = (agent: string, _slug: string, dir: string) => shared(change(agent, 'unshare', dir))
type Done = { status: 'ok' | 'queued' | 'asleep' | 'unavailable' }
export const removeSkill = (agent: string, path: string): Promise<Done> => change(agent, 'remove', skillDir(path)).then(() => ({ status: 'ok' }))
export const addSharedSkill = (agent: string, _slug: string, dir: string): Promise<Done> => change(agent, 'add', dir).then(() => ({ status: 'ok' }))

export type ScanFinding = { id: string; excerpt: string; attack: boolean; hint?: string }
export type ScanResult = { findings: ScanFinding[]; sentenceMode: boolean }
/** `sentenceMode`: the agent keeps a flagged line and follows it as written.
 * It does that with SOUL.md, and skips any other file that has one. */
export const scanFileText = async (agent: string, text: string, file: string): Promise<ScanResult> =>
  ({ findings: (await files.scanText(agent, text)).map(f => ({ ...f, attack: true })), sentenceMode: file === 'SOUL.md' })
export const findingsToWarn = ({ findings }: ScanResult) => findings

// The files on the agent's computer, as they are right now.

export const listRuntimeFiles = async (agent: string): Promise<RuntimeFilesListing> => {
  const { files = [], ...rest } = await get<Partial<RuntimeFilesListing> & { available: boolean }>('/api/machine', { agent })
  return { ...rest, files }
}
export const readRuntimeFile = async (agent: string, path: string): Promise<RuntimeFileContent> =>
  ({ available: true, ...await get<{ content: string }>('/api/machine?path=' + encodeURIComponent(path), { agent }) })
export const writeRuntimeFile = async (agent: string, path: string, content: string): Promise<RuntimeFileContent> => {
  await post('/api/machine', { path, content }, { agent })
  return { available: true, path, content }
}
