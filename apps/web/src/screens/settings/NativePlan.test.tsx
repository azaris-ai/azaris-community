import { afterEach, expect, it, vi } from 'vitest'
import { claudeSignIn } from './NativePlan'
import { setRequestAgent } from '../../api/client'

afterEach(() => { vi.unstubAllGlobals(); setRequestAgent('default') })

it('scopes each action to one attempt and puts the code only in the submit body', async () => {
  setRequestAgent('secondary')
  const url = 'https://claude.ai/oauth/authorize?demo'
  const request = vi.fn().mockResolvedValueOnce(Response.json({url}))
    .mockResolvedValueOnce(Response.json({ok:true})).mockResolvedValueOnce(Response.json({ok:true}))
  vi.stubGlobal('fetch', request)
  expect(await claudeSignIn('start', 'id')).toBe(url)
  await claudeSignIn('code', 'id', undefined, 'sample#code')
  await claudeSignIn('cancel', 'id', undefined, 'omitted')
  expect(request.mock.calls.map(([path, init]) => [path, init.method, init.headers['X-Azaris-Agent'], JSON.parse(init.body)])).toEqual(
    [{action:'start', attempt:'id'}, {action:'code', attempt:'id', code:'sample#code'}, {action:'cancel', attempt:'id'}]
      .map(body => ['/api/subscriptions/claude-plan/sign-in', 'POST', 'secondary', body]))
})

it('rejects unexpected login destinations and never displays provider errors verbatim', async () => {
  for (const url of ['https://claude.ai.evil.invalid/oauth/authorize?demo','https://user@claude.ai/oauth/authorize?demo',
    'https://claude.ai/other?demo', 'http://claude.ai/oauth/authorize?demo', 'https://claude.ai/oauth/authorize']) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({url})))
    await expect(claudeSignIn('start','id')).rejects.toThrow()
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({error:'private'}, {status:400})))
  await expect(claudeSignIn('code','id',undefined,'sample')).rejects.toThrow('Claude didn’t accept that code. Start again.')
})
