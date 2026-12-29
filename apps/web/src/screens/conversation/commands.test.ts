import { expect, it } from 'vitest'
import { builtins, find, goalArgs, goalText, parse } from './commands'

const all = builtins({ replay: false, managed: true, onDevice: false })

it('reads a command and what follows it', () => {
  expect(parse('/goal 40 turns: edit\nthe clips')).toEqual({ name: 'goal', args: '40 turns: edit\nthe clips' })
  expect(parse('/usr/bin is a folder')).toBeUndefined()
  expect(parse('hello')).toBeUndefined()
  expect(find('CLEAR', all)?.name).toBe('new')
})

it('leaves out what a workspace has not got', () => {
  const names = (mode: object) => builtins({ replay: false, managed: false, onDevice: false, ...mode }).map(c => c.name)
  expect(names({ replay: true })).toEqual(['skills', 'status', 'memory', 'cron', 'sessions', 'whoami', 'help', 'new'])
  expect(names({ managed: true, onDevice: true })).not.toContain('goal')
  expect(names({})).toContain('goal')
})

it('reads how many turns a goal gets', () => {
  expect(goalArgs('40 turns: edit all the clips')).toEqual({ text: 'edit all the clips', turns: 40 })
  expect(goalArgs('500 turns go')).toEqual({ text: 'go', turns: 100 })
  expect(goalArgs('5 thumbnails for the launch')).toEqual({ text: '5 thumbnails for the launch', turns: 0 })
  expect(goalText({ id: 'g', text: 'Edit', state: 'blocked', used: 2, max: 20, detail: 'the login' })).toContain('**Waiting on you**: the login (2 of 20 automatic turns used).')
})
