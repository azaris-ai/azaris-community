// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { startStore } from '../../app/store'
import { click, page, press, render, rightClick, start, stop, type, unmount, until } from '../../mock/testing'
import DocumentsScreen from './index'

let server: ReturnType<typeof start>
async function show(path = '/app/documents') {
  server = start({})
  window.history.replaceState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
  await startStore()
  render(<DocumentsScreen/>)
  await until(() => !page.textContent!.includes('Loading') && page.querySelector('[role=option], ul.divide-y li'))
}
afterEach(() => { unmount(); stop() })
const items = () => [...page.querySelectorAll('[role=option]')].map(el => el.getAttribute('title')!.split('\n')[0])
const option = (name: string) => [...page.querySelectorAll<HTMLElement>('[role=option]')].find(el => el.getAttribute('title')!.startsWith(name + '\n'))!
const menu = () => [...document.querySelectorAll('[role=menuitem]')].map(el => el.textContent!.trim())

it('browses folders and makes one from the menu', async () => {
  await show()
  expect(items()).toEqual(['rota', 'plant-sale-plan.md'])
  await rightClick(option('rota'))
  expect(menu()).toEqual(['Open folder', 'New folder', 'Upload files here', 'Delete folder'])
  await click('Open folder')
  expect(items()).toEqual(['volunteer-list.csv'])
  await click('New folder')
  await type(await until(() => document.querySelector<HTMLElement>('#finder-folder-name')), 'April Plans')
  expect(document.querySelector('dialog[open]')!.textContent).toContain('Saved as april-plans')
  await click('Create folder')
  await until(() => page.textContent!.includes('This folder is empty'))
  expect(page.querySelector('nav')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Reference Documentsrotaapril-plans')
})

it('deletes with the keyboard, after one question', async () => {
  await show()
  await click(option('rota'))
  const key = new KeyboardEvent('keydown', { key: 'Backspace', metaKey: true, bubbles: true, cancelable: true })
  option('rota').dispatchEvent(key)
  await until(() => document.querySelector('dialog[open]'))
  expect(document.querySelector('dialog[open]')!.textContent).toContain('Permanently delete rota and everything inside it (1 document)?')
  await click('Delete')
  await until(() => items().length === 1)
  expect(items()).toEqual(['plant-sale-plan.md'])
})

it('shows what the agent made and stars it as final', async () => {
  await show()
  await click(/^Made by Atlas/)
  await until(() => page.querySelector('ul.divide-y li'))
  expect(page.querySelectorAll('ul.divide-y li')).toHaveLength(2)
  await click('Mark Watering rota draft.md as final')
  await click(/^Final/)
  await until(() => page.querySelectorAll('ul.divide-y li').length === 2)
  expect(server.calls.filter(c => c.path === '/api/documents' && c.method === 'POST').at(-1)!.body).toMatchObject({ action: 'final', final: true })
})

it('opens a Markdown file as a page', async () => {
  await show()
  await press(option('plant-sale-plan.md'), 'Enter')
  await until(() => document.querySelector('dialog h1'))
  expect(document.querySelector('dialog h1')!.textContent).toBe('Plant sale plan')
  expect(document.querySelector('dialog a[download]')!.getAttribute('href')).toContain('/api/file?')
})
