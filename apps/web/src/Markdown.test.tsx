// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Markdown } from './Markdown'
import { appLink } from './replyLinks'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('renders Markdown without image requests or local links, and HTML as plain words', () => {
  const md = '**Hello** [local](/api/chat) ![here](/opt/a.png) <img src="//example.org">\n\nReplace <your-name>, then write List<String> names.\n\n<div onclick="x()">Box</div>'
  const html = renderToStaticMarkup(<Markdown content={md} />)
  expect(html).toContain('<strong>Hello</strong>')
  expect(html).not.toMatch(/<img|<div|href=/)
  for (const words of ['Replace &lt;your-name&gt;, then', 'List&lt;String&gt; names', '&lt;img src=', '&lt;div onclick=']) expect(html).toContain(words)
})

it('shows a linked picture once it is asked for', () => {
  const box = document.createElement('div'), root = createRoot(box)
  act(() => root.render(<Markdown content="![Sales chart](https://example.org/chart.png)"/>))
  expect(box.querySelector('img')).toBeNull()
  expect(box.textContent).toBe('Sales chart Show picture from example.org')
  act(() => box.querySelector('button')!.click())
  const picture = box.querySelector('img')!
  expect([picture.src, picture.alt, picture.getAttribute('referrerpolicy')]).toEqual(['https://example.org/chart.png', 'Sales chart', 'no-referrer'])
  act(() => { picture.dispatchEvent(new Event('error')) })
  expect(box.textContent).toContain('Couldn’t load it here. Open it on example.org')
  act(() => root.unmount())
})

it('keeps single line breaks and makes a table of rows without a divider', () => {
  expect(renderToStaticMarkup(<Markdown content={'One\nTwo'}/>)).toBe('<p>One<br/>\nTwo</p>')
  const rows = 'Items:\nName | Qty\nMugs | 4\nCards | 2'
  expect(renderToStaticMarkup(<Markdown content={rows}/>)).toContain('<td>Mugs</td>')
  const corner = '| | Mon | Tue |\n| --- | --- | --- |\n| Mugs | 4 | 5 |\n| Cards | 2 | 3 |\n| Pens | 1 | 6 |'
  const html = renderToStaticMarkup(<Markdown content={corner}/>)
  expect(html).toContain('<th></th><th>Mon</th><th>Tue</th>')
  expect(html).not.toContain('---')
})

it('links mail and the web, and gives app links to the buttons', () => {
  const html = renderToStaticMarkup(<Markdown buttons content={'[Mail](mailto:a@example.org) [Site](https://example.org) [Review](/app/review) [Notes](/app/usage)'}/>)
  expect(html).toContain('href="mailto:a@example.org"')
  expect(html).toContain('target="_blank"')
  expect(html).toContain('Review')
  expect(html).not.toContain('/app/review')
  expect(html).toContain('href="/app/usage"')
})

it('jumps from a footnote to its note and back, inside the same reply', () => {
  const box = document.createElement('div'), root = createRoot(box), text = 'Cheapest[^1].\n\n[^1]: The April list.'
  const went: Element[] = []
  Element.prototype.scrollIntoView = function () { went.push(this) }
  document.body.append(box)
  act(() => root.render(<>{[1, 2].map(i => <div key={i} className="az-markdown"><Markdown content={text}/></div>)}</>))
  const second = box.children[1], [number, back] = second.querySelectorAll('a')
  act(() => { number.click(); back.click() })
  expect(went).toEqual([second.querySelector('li'), number])
  expect(location.hash).toBe('')
  act(() => root.unmount())
  box.remove()
})

it('shows what a skill says about itself as one heading of two lines', () => {
  const box = document.createElement('div'), root = createRoot(box)
  act(() => root.render(<Markdown content={'---\nname: seed-order\ndescription: Put a seed order together.\n---\n\n# Seed order'}/>))
  expect(box.querySelectorAll('h2')).toHaveLength(1)
  expect(box.querySelectorAll('h2 br')).toHaveLength(1)
  act(() => root.unmount())
})

it('knows which links point inside this app', () => {
  expect(appLink('/app/review')).toMatchObject({ panel: 'review' })
  expect(appLink('/app/chat?panel=browser')).toMatchObject({ panel: 'browser' })
  expect(appLink('/app?open=gmail')).toMatchObject({ panel: 'integrations', card: 'gmail' })
  expect(appLink('/app?open=telegram')).toMatchObject({ panel: 'channels', card: 'telegram' })
  for (const href of ['/api/chat', 'https://example.org/app/review', 'http://[', '/app%zz', 'javascript:alert(1)']) expect(appLink(href)).toBeUndefined()
})
