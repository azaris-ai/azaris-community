import type { Session } from '../screens/activity/sessions'
import type { Run } from '../host/lib/routines-api'
import type { AgentRuntime } from './runtime'

// Something to look at on the pages of runtimeSample's agent, in dev:mock.

const minute = 60_000, hour = 60 * minute, day = 24 * hour

export function sampleRuntime(now: number): Record<string, AgentRuntime> {
  const iso = (ago: number) => new Date(now - ago).toISOString()
  const run = (ago: number, extra: Partial<Run> = {}): Run => ({
    startedAt: iso(ago), finishedAt: iso(ago - minute), status: 'success', outcome: 'found', output: 'Done.', chatId: '000000c0-0000-4000-8000-000000000000', model: 'gpt-6-luna', tokens: 9400, ...extra,
  })
  const session = (id: string, source: string, title: string, ago: number, input: number, extra: Partial<Session> = {}): Partial<Session> => ({
    id, source, title, model: 'gpt-6-luna', startedAt: now - ago - 9 * minute, activeAt: now - ago, messages: 6, input, output: Math.round(input / 9), cost: input / 4e5, ...extra,
  })
  return { default: {
    channels: [{ id: 'telegram', name: 'Telegram' }],
    routines: [
      { name: 'Morning briefing', prompt: 'Look at today’s calendar and the unread mail, and write a short briefing: what is on, what needs an answer, and anything that moved since yesterday.',
        schedule: '0 8 * * 1-5', delivery: 'telegram', nextRun: iso(-14 * hour), total: 23, runs: [run(10 * hour)], week: { runs: 5, woke: 5, found: 4, tokens: 48_200 } },
      { name: 'Watch the seed catalogue', prompt: 'Tell me what is new in the catalogue.', schedule: 'every 30m', nextRun: iso(-12 * minute), total: 310, check: { kind: 'monitor_url', target: 'https://example.com' },
        runs: [run(18 * minute, { outcome: 'skipped', output: '', chatId: undefined, model: undefined, tokens: 0 }), run(2 * day)], week: { runs: 240, woke: 2, found: 2, tokens: 12_800 } },
      { name: 'Weekly summary', prompt: 'Summarize my week.', schedule: '0 16 * * 5', nextRun: iso(-3 * day), total: 4, runs: [run(4 * day, { status: 'failed', outcome: undefined, output: 'The model’s key was refused. Check it under Settings, AI model.' })] },
    ],
    updates: [
      { title: 'Morning briefing', kind: 'routine', at: now - 25 * minute, text: '**Today**\n\n- 10:00 planning sync, notes attached\n- 14:30 call with Marcus about the watering rota\n\nTwo mails need an answer: Dana about the invoice, and the nursery about delivery.' },
      { title: 'The nursery wrote back', at: now - 3 * hour, text: 'They can deliver on Thursday instead. I did not confirm yet.', read: true },
      { title: 'Watch the seed catalogue', kind: 'routine', at: now - day - 2 * hour, text: 'Two new tomato varieties: **Marmande** and **Black Krim**.', read: true },
      { title: 'Weekly summary', kind: 'routine', at: now - 9 * day, text: 'A quiet week. Eleven mails, three meetings.', read: true },
    ],
    review: [
      { title: 'Re: Invoice 1042', kind: 'email', to: 'dana@example.com', at: now - 12 * minute, changedAt: 1, original: 'Hi,\n\ncould you tell me when invoice 1042 will be paid? It was due last Friday.\n\nThanks,\nDana',
        draft: 'Hi Dana,\n\nSorry for the delay. The payment goes out tomorrow, so it should reach you by Thursday.\n\nBest,\nSam', note: 'She has asked twice. Your calendar has the payment run on Wednesday.' },
      { title: 'Delivery on Thursday', kind: 'email', to: 'orders@nursery.example', at: now - 3 * hour, changedAt: 1, original: 'We can bring the seedlings on Thursday between 9 and 11. Does that work?', draft: 'Thursday between 9 and 11 works for us. Thank you!' },
      { title: 'Plant sale announcement', kind: 'post', at: now - 5 * hour, changedAt: 1, draft: 'Our plant sale moves to Saturday, April 12. Come early for the tomatoes.' },
      { title: 'Re: Rota', kind: 'message', to: 'Marcus', at: now - 6 * hour, changedAt: now - 2 * hour, status: 'sent', draft: 'Saturday is yours.' },
    ],
    plan: true,
    sessions: [
      session('s1', 'web', 'Summarize the planning sync notes', 4 * minute, 21_300),
      session('s2', 'subagent', 'Read the attachments', 5 * minute, 8100, { parent: 's1' }),
      session('s3', 'routine', 'Morning briefing', 10 * hour, 9400, { routine: 'Morning briefing' }),
      session('s4', 'telegram', 'When does the sale start?', day, 3200),
      session('s5', 'routine', 'Weekly summary', 4 * day, 5200, { routine: 'Weekly summary' }),
      session('s6', 'cli', '', 6 * day, 1100, { model: 'gpt-6-mini' }),
    ],
    entries: { s1: [
      { role: 'user', at: now - 6 * minute, text: 'Summarize the planning sync notes' },
      { role: 'tool', tool: 'read_file', at: now - 5 * minute, text: 'planning-sync.md' },
      { role: 'assistant', at: now - 4 * minute, text: '**Three decisions**\n\n- The plant sale moves to Saturday, April 12.\n- The seed budget is $1,200.' },
    ] },
    logs: { agent: Array.from({ length: 40 }, (_, i) => `${iso((40 - i) * minute).replace('T', ' ').slice(0, 19)} INFO agent: turn ${i + 1} finished in ${2 + i % 5}.${i % 10}s`).join('\n'), gateway: '' },
  } }
}
