import { expect, it } from 'vitest'
import { toolDisplayName, toolIcon } from '@/lib/tool-icons'
import { toolStatusPhrase } from '@/lib/tool-narration'

it('names the app behind a tool that came through Composio', () => {
  expect(toolDisplayName('mcp__apps__TRELLO_ADD_CARDS')).toBe('Trello · Add cards')
  expect(toolDisplayName('mcp__apps__TRELLO_GET_BOARDS_MEMBER_1a2b3c')).toBe('Trello · Get boards member')
  expect(toolIcon('mcp__apps__TRELLO_SEARCH')).toMatchObject({ kind: 'provider', label: 'Trello' })
  expect(toolStatusPhrase('mcp__apps__TRELLO_SEARCH')).toBe('Working in Trello')
  expect(toolStatusPhrase('mcp__apps__GMAIL_LIST_THREADS')).toBe('Checking your email')
  expect(toolDisplayName('mcp__apps__GMAIL_FETCH_EMAILS')).toBe('Gmail · Fetch emails')
  expect(toolDisplayName('mcp__apps__COMPOSIO_SEARCH_TOOLS')).toBe('Composio · Search tools')
  expect(toolDisplayName('mcp__apps__check_integration')).toBe('check_integration')
})
