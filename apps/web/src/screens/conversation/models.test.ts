import { afterEach, expect, it, vi } from 'vitest'
import { setRequestAgent } from '../../api/client'
import { agentEffort, offeredEfforts } from './effort'
import { modelDetail, switchModel, typedModels, visibleModels, type Model } from './models'

const row = (id: string, name: string, vendor: string, provider: string, source: string, extra: Partial<Model> = {}): Model =>
  ({id, name, vendor, provider, source, ...extra})
const models: Model[] = [
  row('gpt-6.2-sol', 'GPT-6.2 Sol', 'openai', 'openai', 'OpenAI key', {cost: '$$', input: 2, output: 10, contextK: 1050, vision: true, reasoning: true, recommended: true, maxEffort: true}),
  row('gpt-6-luna', 'GPT-6 Luna', 'openai', 'openai', 'OpenAI key', {cost: '$', reasoning: true}),
  row('claude-opus-5-6', 'Claude Opus 5.6', 'anthropic', 'claude-plan', 'Claude plan', {cost: '$$$', recommended: true, new: true}),
  row('qwen/qwen4-max', 'Qwen 4 Max', 'qwen', 'openrouter', 'OpenRouter key'),
]

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setRequestAgent('default')
})

it('searches, filters and accepts a typed ID only on connections billed by key', () => {
  const none = {query: '', vision: false, reasoning: false, recommended: false}
  const ids = (view: string, filter = {}) => visibleModels(models, view, ['gpt-6-luna'], {...none, ...filter}).map(m => m.id)
  expect(ids('favorites')).toEqual(['gpt-6-luna'])
  expect(ids('favorites', {query: 'anthropic'})).toEqual(['claude-opus-5-6'])
  expect(ids('all', {vision: true})).toEqual(['gpt-6.2-sol'])
  expect(ids('all', {recommended: true})).toEqual(['gpt-6.2-sol', 'claude-opus-5-6'])
  expect(typedModels(models, ' lab/new-model:v1 ').map(m => m.provider)).toEqual(['openai', 'openrouter'])
  for (const bad of ['', 'two words', '/model', 'model/', 'a//b', 'a/../b', 'x'.repeat(129)]) expect(typedModels(models, bad)).toEqual([])
  expect(modelDetail(models[2], false)).toBe('Claude plan')
  expect(modelDetail(models[2], true)).toBe('')
  expect(agentEffort('none')).toBe('medium')
  expect(offeredEfforts(false, 'max')).toHaveLength(5)
})

const target = {provider: 'custom', id: 'new-model'}

it('uses one scoped POST and waits for readiness with GET only', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({provider: 'custom', model: 'new-model', state: 'starting'}))
    .mockResolvedValueOnce(Response.json({provider: 'custom', model: 'new-model', state: 'ready'}))
  vi.stubGlobal('fetch', fetch)
  setRequestAgent('nova')
  const result = switchModel(target, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(1000)
  await result
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls[0][0]).toBe('/api/setup')
  expect(fetch.mock.calls[0][1].method).toBe('POST')
  expect(fetch.mock.calls[1][1].body).toBeUndefined()
  for (const [, init] of fetch.mock.calls) expect(init.headers['X-Azaris-Agent']).toBe('nova')
})

it('does not retry ambiguous saves, hide a competing switch or poll after leaving', async () => {
  const request = vi.fn().mockResolvedValue(Response.json({error: 'raw diagnostics'}, {status: 409}))
  vi.stubGlobal('fetch', request)
  await expect(switchModel(target, new AbortController().signal)).rejects.toThrow('switch is unavailable')
  expect(request).toHaveBeenCalledTimes(1)
  await expect(switchModel({provider: 'custom', id: '../x'}, new AbortController().signal)).rejects.toThrow('valid model')
  expect(request).toHaveBeenCalledTimes(1)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({provider: 'openai', model: 'gpt-5', state: 'ready'})))
  await expect(switchModel(target, new AbortController().signal)).rejects.toThrow('active model changed')

  vi.useFakeTimers()
  const controller = new AbortController()
  const poll = vi.fn(async () => { controller.abort(); return Response.json({provider: 'custom', model: 'new-model', state: 'starting'}) })
  vi.stubGlobal('fetch', poll)
  const left = expect(switchModel(target, controller.signal)).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(1000)
  await left
  expect(poll).toHaveBeenCalledTimes(1)
})
