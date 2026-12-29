import { useEffect, useState } from 'react'
import { parseMemories } from '@/lib/memories'
import { left, limitName, planNames, type UsagePlan } from '@/lib/usage-plans'
import { get, post, ApiError } from '../../api/client'
import type { Agent, Goal, Status } from '../../api/types'
import { getState } from '../../app/store'

// What typing / in the message box offers. These answer in the page and never
// reach the agent, except for a skill's own command and a new goal.

export type Command = { name: string; description: string; skill?: boolean; aliases?: string[] }
type Mode = { replay: boolean; managed: boolean; onDevice: boolean }

const all: (Command & { when?: (mode: Mode) => boolean })[] = [
  { name: 'skills', description: 'List the skills installed on this agent' },
  { name: 'tools', description: 'List the agent’s toolsets', when: m => !m.replay && !m.onDevice },
  { name: 'status', description: 'Show agent and runtime status' },
  { name: 'memory', description: 'Show what the agent remembers', when: m => m.managed || m.replay },
  { name: 'cron', description: 'List the agent’s scheduled tasks' },
  { name: 'usage', description: 'Show provider account usage', when: m => m.managed && !m.onDevice },
  { name: 'sessions', description: 'List recent conversations' },
  { name: 'whoami', description: 'Show who this workspace belongs to' },
  { name: 'restart', description: 'Restart the agent', aliases: ['reboot'], when: m => m.managed },
  { name: 'help', description: 'Show available commands', aliases: ['commands'] },
  { name: 'new', description: 'Start a new conversation', aliases: ['clear', 'reset'] },
  { name: 'goal', description: 'Set a goal the agent works on by itself until it’s done (20 turns; /goal 40 turns: … for more)', when: m => !m.replay && !m.onDevice },
]

export const builtins = (mode: Mode): Command[] => all.filter(c => !c.when || c.when(mode)).map(({ when: _, ...c }) => c)

type Skill = { command: string; name: string; summary?: string; status: string; installed?: boolean }

export function useCommands(agent: string, status: Status, onDevice: boolean) {
  const [skills, setSkills] = useState<Command[]>()
  const mode = { replay: status.mode === 'replay', managed: status.managed, onDevice }
  useEffect(() => {
    const stop = new AbortController()
    get<{ skills?: Skill[] }>('/api/skills', { agent, signal: stop.signal }).then(({ skills }) => setSkills((skills ?? [])
      .filter(s => s.installed || s.status === 'installed').map(s => ({ name: s.command.replace(/^\//, ''), description: s.summary || s.name, skill: true })))).catch(() => {})
    return () => stop.abort()
  }, [agent])
  const own = builtins(mode)
  // Until the skills are known, any word after a slash may be one of them.
  return { commands: [...own, ...(skills ?? []).filter(s => !own.some(c => c.name === s.name.toLowerCase()))], ready: !!skills }
}

export function parse(text: string) {
  const m = /^\/([a-z0-9][\w.-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim())
  return m ? { name: m[1], args: (m[2] ?? '').trim() } : undefined
}

export const find = (name: string, commands: Command[]) =>
  commands.find(c => c.name.toLowerCase() === name.toLowerCase() || c.aliases?.includes(name.toLowerCase()))

// What they answer.

const when = (at?: string | number | null) => {
  const date = new Date(at ?? NaN)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}
const list = (title: string, lines: string[], more = '') => [`**${title}**` + more, '', ...lines].join('\n')
const turns = ({ used, max }: Goal) => `${used} of ${max} automatic turns used`

/** "40 turns: edit the clips". A number alone is part of the goal. */
export function goalArgs(args: string) {
  const m = /^(\d{1,4})\s+turns?\b\s*[:,-]?\s*([\s\S]*)$/i.exec(args.trim())
  return m ? { text: m[2].trim(), turns: Math.min(Math.max(Number(m[1]), 1), 100) } : { text: args.trim(), turns: 0 }
}

export function goalText(goal: Goal | undefined) {
  if (!goal) return 'No goal in this conversation. Set one with `/goal <what you want done>`, and the agent keeps working on it on its own until it’s done, for up to 20 automatic turns. For a different limit (up to 100): `/goal 40 turns: <what you want done>`.'
  const t = turns(goal), detail = goal.detail ? `: ${goal.detail}` : ''
  return `**Goal:** ${goal.text}\n\n` + {
    active: `**Working on it** (${t}). \`/goal stop\` stops it.`,
    paused: `**Stopped** (${t}).`,
    done: `**Done** (${t}).`,
    blocked: `**Waiting on you**${detail} (${t}). Reply here and the agent picks it up again.`,
    limit: `**Turn limit reached** (${t}). Set it again with \`/goal\` to keep going.`,
    ended: `**Ended** (${t}).`,
  }[goal.state]
}

const skillsText = (commands: Command[]) => {
  const skills = commands.filter(c => c.skill)
  return skills.length ? list('Installed skills', skills.map(s => `- \`/${s.name}\` — ${s.description}`)) + '\n\nInvoke one with `/<skill> your request`.'
    : 'No skills are installed on this agent.'
}

type Toolset = { name: string; label?: string; description?: string; enabled?: boolean; configured?: boolean; tools?: string[] }
type Task = { name: string; frequency: string; enabled: boolean; nextRun?: string | null }

async function toolsText(agent: string) {
  const { toolsets } = await get<{ toolsets: Toolset[] }>('/api/toolsets', { agent })
  const on = toolsets.filter(t => t.enabled !== false), off = toolsets.filter(t => t.enabled === false)
  if (!on.length) return 'No toolsets are enabled on this agent.'
  return list('Toolsets', on.map(t => `- **${t.label || t.name}**${t.tools?.length ? ` (${t.tools.length} tools)` : ''}${t.description ? ` — ${t.description}` : ''}${t.configured === false ? ' · not configured' : ''}`)) +
    (off.length ? `\n\nDisabled: ${off.map(t => t.label || t.name).join(', ')}` : '')
}

async function memoryText(agent: string) {
  const { files } = await get<{ files: { file: string; content: string }[] }>('/api/files', { agent })
  const learned = await get<{ items?: { content: string }[] } | null>('/api/local-memory', { agent }).catch(() => null)
  const all = [
    ...files.filter(f => f.file === 'MEMORY.md' || f.file === 'USER.md').flatMap(f => parseMemories(f.content)),
    ...(learned?.items ?? []).map(i => i.content),
  ].filter(Boolean)
  return all.length ? list('Memories', all.map(n => '- ' + n.replace(/^[-*]\s+/, '').replace(/\s*\n\s*/g, ' ')), ` (${all.length})`) : 'The agent has no memories yet.'
}

async function cronText(agent: string) {
  const { tasks } = await get<{ tasks?: Task[] }>('/api/schedules', { agent })
  if (!tasks?.length) return 'No scheduled tasks.'
  return list('Scheduled tasks', tasks.map(t => `- **${t.name}** — ${t.frequency} (${t.enabled ? 'scheduled' : 'paused'}${t.enabled && t.nextRun ? ', next ' + when(t.nextRun) : ''})`))
}

async function usageText(agent: string) {
  const { provider } = await get<{ provider: string }>('/api/setup', { agent })
  const { plans } = await get<{ plans: UsagePlan[] }>('/api/subscriptions/limits', { agent })
  let plan = plans.find(p => p.provider === provider)
  if (plan?.manage && plan.unknown) return `ChatGPT shows how much of your plan is left: [Manage usage](${plan.manage})${plan.offer ? '. The Usage page can show it here too.' : ''}`
  if (!plan || plan.unknown) return 'This connection doesn’t say how much is left. Check your provider’s own page.'
  plan = await get<UsagePlan>('/api/subscriptions/limits?read=' + provider, { agent })
  const lines = plan.usage.windows.map(w => `- ${limitName(w)}: ${left(w)}% left${w.reset ? ' · resets ' + when(w.reset) : ''}`)
  return list('Plan usage', lines.length ? lines : ['The limits can’t be read right now. Try again in a moment.'], ' — ' + planNames[provider])
}

function sessionsText(agent: string) {
  const chats = [...getState().chats[agent] ?? []].sort((a, b) => b.updatedAt - a.updatedAt)
  if (!chats.length) return 'No saved conversations yet.'
  return list('Recent conversations', chats.slice(0, 10).map(c => `- **${c.title.trim() || 'New chat'}**${c.pinned ? ' (pinned)' : ''} — updated ${when(c.updatedAt)}`)) +
    (chats.length > 10 ? `\n\n…and ${chats.length - 10} more in the list.` : '')
}

async function statusText(agent: Agent, status: Status) {
  const model = status.managed ? await get<{ provider: string; model: string }>('/api/setup', { agent: agent.id }).catch(() => undefined) : undefined
  return list('Status', [
    `- Agent: **${agent.name}** — ${agent.status ?? (status.connected ? 'running' : 'not reachable')}`,
    `- Workspace: ${status.mode === 'replay' ? 'Replay, with fictional data' : status.managed ? 'Live, on this computer' : 'Your own agent, connected from outside'}`,
    ...(model?.model ? [`- Model: \`${model.model}\``] : []),
    ...(status.problem ? [`- Last error: ${status.problem}`] : []),
  ])
}

async function whoText(agent: Agent) {
  const { name } = await get<{ name?: string }>('/api/owner', { agent: agent.id }).catch(() => ({ name: '' }))
  return [`- This workspace belongs to ${name ? `**${name}**` : 'you'}`, `- Talking to **${agent.name}**`].join('\n')
}

/** Runs a command that only answers. Its own failure is an answer too. */
export async function answer(name: string, args: string, { agent, status, commands }: { agent: Agent; status: Status; commands: Command[] }) {
  try {
    switch (name) {
      case 'help': return list('Available commands', commands.map(c => `- \`/${c.name}\`${c.skill ? ' *(skill)*' : ''} — ${c.description}`))
      case 'skills': return skillsText(commands)
      case 'tools': return await toolsText(agent.id)
      case 'status': return await statusText(agent, status)
      case 'memory': return await memoryText(agent.id)
      case 'cron': return await cronText(agent.id)
      case 'usage': return await usageText(agent.id)
      case 'sessions': return sessionsText(agent.id)
      default: return await whoText(agent)
    }
  } catch (error) { return `\`/${name}\` failed: ${error instanceof Error ? error.message : 'the request failed.'}` }
}
