import { describe, expect, it } from 'vitest'
import { cronJob, cronUsage, routineState, scheduleLabel, waste, type Routine, type Run } from './routines-api'

const at = (day: number, hour: number, minute = 0) => new Date(2030, 0, day, hour, minute).toISOString()
const run = (from: Partial<Run> = {}): Run => ({ startedAt: at(2, 8), finishedAt: at(2, 8, 1), status: 'success', outcome: 'found', output: '', ...from })
const routine = (from: Partial<Routine> = {}): Routine => ({
  id: 'a', name: 'Briefing', prompt: 'Brief me', frequency: 'cron', at: at(2, 8), schedule: '0 8 * * *', timeZone: 'UTC', enabled: true, nextRun: null, running: false, runs: [], total: 0, ...from,
})

describe('a routine of this app, as the shared page knows it', () => {
  it('names the zone only when it is not the owner’s, and only for a clock', () => {
    expect(scheduleLabel(routine(), 'UTC')).toBe('0 8 * * *')
    expect(scheduleLabel(routine(), 'Asia/Tokyo')).toBe('0 8 * * * UTC')
    expect(scheduleLabel(routine({ schedule: 'every 30m' }), 'Asia/Tokyo')).toBe('every 30m')
    expect(scheduleLabel(routine({ frequency: 'once', schedule: '2030-01-05T09:00' }), 'UTC')).toBe('once at 2030-01-05 09:00')
  })

  it('knows when it is over', () => {
    expect(routineState(routine())).toBe('scheduled')
    expect(routineState(routine({ enabled: false }))).toBe('paused')
    expect(routineState(routine({ enabled: false, frequency: 'once', runs: [run()] }))).toBe('completed')
    expect(routineState(routine({ enabled: false, frequency: 'once', runs: [run({ status: 'failed' })] }))).toBe('error')
    // Given a new time after it ran, or tried out before its time and paused.
    expect(routineState(routine({ enabled: false, frequency: 'once', at: at(3, 8), runs: [run()] }))).toBe('paused')
  })

  it('tells what woke the agent apart from what did not', () => {
    expect(cronJob(routine({ check: { kind: 'script_only', target: 'x.py' } }))).toMatchObject({ no_agent: true, script: 'x.py' })
    expect(cronJob(routine({ check: { kind: 'script_wake', target: 'x.py' } }))).toMatchObject({ no_agent: false, script: 'x.py' })
    expect(cronJob(routine({ check: { kind: 'monitor_url', target: 'https://example.com' } }))).toMatchObject({ script: null, monitor_url: 'https://example.com' })
  })

  it('gives the last run, and the newest one that has a chat', () => {
    const runs = [run({ outcome: 'skipped' }), run({ chatId: 'c1', startedAt: at(2, 7, 30) })]
    expect(cronUsage(routine({ runs }))).toMatchObject({ last_run: { at: at(2, 8), outcome: 'skipped' }, last_session: { id: 'c1', at: at(2, 7, 30), outcome: 'found' } })
    expect(cronUsage(routine({ runs: [run({ status: 'missed', outcome: undefined })] }))).toMatchObject({ last_run: { outcome: 'missed' }, last_session: undefined })
    expect(cronJob(routine({ runs: [run({ status: 'failed', output: 'No key.' })] }))).toMatchObject({ last_status: 'error', last_error: 'No key.', last_note: undefined })
  })

  it('notices an agent that wakes for nothing', () => {
    const week = (woke: number, found: number) => ({ runs: woke, woke, found, tokens: 1 })
    expect(waste(routine({ week: week(20, 0) }))).toBeUndefined()
    expect(waste(routine({ week: week(40, 20) }))).toBeUndefined()
    expect(waste(routine({ week: week(40, 2) }))).toBe('some')
    expect(waste(routine({ week: week(336, 1) }))).toBe('lots')
    expect(waste(routine({ week: week(336, 1), check: { kind: 'monitor_url', target: '' } }))).toBeUndefined()
    // Only the second is worth a warning. Both can be made free.
    expect(cronUsage(routine({ week: week(40, 2) }))).toMatchObject({ wasteful: true, warning: undefined })
    expect(cronUsage(routine({ week: week(336, 1) }))).toMatchObject({ wasteful: true, warning: 'wasteful', found_nothing: 335, ai_runs_per_day: 48 })
  })
})
