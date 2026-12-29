import type { Mode } from '../../api/types'
import { get, post } from '../../api/client'

export type FileSection = 'identity' | 'instructions' | 'memory' | 'skills'

export type ProfileFile = {
  file: string
  content: string
  revision: string
  exists: boolean
  section: FileSection
  /** Where the agent finds it. */
  path: string
  /** Holds a part Azaris writes, which `content` leaves out. */
  managed?: boolean
}

export type Profile = {
  mode: Mode
  files: ProfileFile[]
  /** The agent has a computer whose files can be browsed. */
  live?: boolean
}

export type FileRevision = {
  id: string
  at: string
  source: 'you' | 'agent' | 'system'
  summary: string
  current?: boolean
}

export type SkillOrigin = 'shared' | 'local' | 'bundled'
export type Skill = { id: string; dir: string; name: string; summary: string; command: string; file: string; origin: SkillOrigin; managed?: boolean }
export type RemovedSkill = { id: string; dir: string; origin: 'shared' | 'bundled' }
export type ShareResult = { name: string; status: 'ok' | 'own' | 'error' }
export type SkillList = { canManage: boolean; canShare: boolean; skills: Skill[]; removed: RemovedSkill[]; results?: ShareResult[] }

export type Finding = { id: string; excerpt: string }

export const readProfile = (agent: string) => get<Profile>('/api/files', { agent })
export const readFile = async (agent: string, file: string) =>
  (await get<{ file: ProfileFile }>('/api/files?file=' + encodeURIComponent(file), { agent })).file
export const writeFile = async (agent: string, change: { file: string; mode: Mode } & ({ content: string; revision: string } | { restore: string })) =>
  (await post<{ file: ProfileFile }>('/api/files', change, { agent })).file
export const readHistory = async (agent: string, file: string) =>
  (await get<{ revisions: FileRevision[] }>('/api/files?history=' + encodeURIComponent(file), { agent })).revisions
export const scanText = async (agent: string, text: string) =>
  (await post<{ findings: Finding[] }>('/api/files/scan', { text }, { agent })).findings

export const readSkills = (agent: string) => get<SkillList>('/api/skills', { agent })
export const changeSkill = (agent: string, action: 'add' | 'remove' | 'share' | 'unshare', dir: string, mode: Mode) =>
  post<SkillList>('/api/skills', { action, dir, mode }, { agent })
