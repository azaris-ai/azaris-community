import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AgentFace } from '@azaris/ui/agent-face'
import { WorkspaceChips, WorkspaceTabs } from '@azaris/ui/workspace-nav'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const theme = readFileSync(createRequire(import.meta.url).resolve('@azaris/ui/theme.css'), 'utf8')

it('ships the face motion and both color schemes through the theme export', () => {
  for (const rule of [':root', '.dark', '--background:', '.bot-eyes-working', 'prefers-reduced-motion']) {
    expect(theme).toContain(rule)
  }
})

it('preserves the working state and gives an approval request priority', () => {
  const busy = renderToStaticMarkup(<AgentFace speaking size={28}/>)
  expect(busy).toContain('bot-laptop')
  expect(busy).toContain('bot-eyes-working')
  expect(busy).toContain('width="28"')
  const waiting = renderToStaticMarkup(<AgentFace working needsYou/>)
  expect(waiting).toContain('bot-hand-wave')
  expect(waiting).not.toContain('bot-laptop')
  expect(waiting).not.toContain('bot-eyes-working')
})

it('renders router links, signals, classes and overflow from the shared package', () => {
  const html = renderToStaticMarkup(<WorkspaceTabs label="Agent pages" activeId="cron"
    items={[{id:'chat',label:'Chat',href:'/app/chat/a1'},{id:'cron',label:'Routine',href:'/app/cron',signal:<i role="img" aria-label="A routine failed"/>}]}
    more={[{id:'logs',label:'Logs',href:'/app/logs'}]} moreTitle="Logs"
    classNames={{nav:'strip',tab:active => active ? 'tab on' : 'tab off',more:'more'}}
    renderLink={({item:_item, ...props}) => <a data-router="" {...props}/>}/>)
  expect(html).toContain('<nav aria-label="Agent pages" class="strip"')
  expect(html).toContain('<a data-router="" class="tab off" data-nav-item="" href="/app/chat/a1">Chat</a>')
  expect(html).toContain('class="tab on" aria-current="page"')
  expect(html).toContain('Routine<i role="img" aria-label="A routine failed"></i>')
  expect(html).toContain('title="Logs" class="tab off more"')
  expect(renderToStaticMarkup(<WorkspaceTabs label="x" items={[{id:'a',label:'A'}]}/>)).not.toContain('aria-haspopup')
  const chips = renderToStaticMarkup(<WorkspaceChips label="Pages" items={[{id:'a',label:'A'}]} trailing={<b>More</b>}/>)
  expect(chips).toContain('mask-image')
  expect(chips).toMatch(/<\/div><b>More<\/b><\/nav>$/)
})

it('keeps the shared navigation package free of app, icon and network dependencies', () => {
  const source = readFileSync(createRequire(import.meta.url).resolve('@azaris/ui/workspace-nav'), 'utf8')
  expect([...source.matchAll(/from\s+"([^"]+)"/g)].map(m => m[1])).toEqual(['react'])
  expect(source).not.toMatch(/fetch\(|XMLHttpRequest|localStorage|lucide|next\//)
})
