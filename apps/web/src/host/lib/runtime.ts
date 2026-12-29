import type { RuntimeLogsResponse, RuntimeSession, RuntimeSessionsResponse, RuntimeTranscriptResponse } from '@/lib/types'
import { get } from '../../api/client'
import { getState } from '../../app/store'
import type { Entry, SessionList } from '../../screens/activity/sessions'

// An agent's logs and sessions, as the shared pages read them.

/** The hosted product's names for the channels both have. */
const channels: Record<string, string> = { web: 'api_server', routine: 'cron', agent: 'agent_message' }
const seconds = (ms?: number) => ms ? ms / 1000 : undefined

export async function logs(agent: string, file: string): Promise<RuntimeLogsResponse> {
  const read = async (name: string) => (await get<{ text: string }>('/api/logs?file=' + name, { agent })).text
  let content = await read(file)
  // An agent that never came up has no gateway log, only what it printed.
  if (file === 'gateway' && !content.trim()) {
    const printed = await read('startup')
    if (printed.trim()) content = 'What the agent printed while starting:\n\n' + printed
  }
  return { available: true, file, content }
}

export async function sessions(agent: string): Promise<RuntimeSessionsResponse> {
  const { sessions, counted, plan } = await get<SessionList>('/api/sessions', { agent })
  return {
    available: true,
    note: !counted && getState().status[agent]?.managed ? 'Message and token counts show while your agent is running.' : undefined,
    sessions: sessions.map((s): RuntimeSession => ({
      id: s.id, source: channels[s.source] ?? s.source, title: s.title, model: s.model, parent_session_id: s.parent,
      started_at: seconds(s.startedAt), last_active_at: seconds(s.activeAt), message_count: counted ? s.messages ?? 0 : undefined,
      input_tokens: s.input, output_tokens: s.output, estimated_cost_usd: plan ? null : s.cost,
    })),
  }
}

export async function transcript(agent: string, id: string): Promise<RuntimeTranscriptResponse> {
  const { messages } = await get<{ messages: Entry[] }>('/api/sessions?id=' + encodeURIComponent(id), { agent })
  return { available: true, messages: messages.map(m => ({ id: m.id, role: m.role, content: m.text, tool_name: m.tool, timestamp: seconds(m.at) })) }
}
