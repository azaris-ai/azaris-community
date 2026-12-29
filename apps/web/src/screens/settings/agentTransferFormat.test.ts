import { describe, expect, it } from 'vitest'
import { agentTints } from '@azaris/ui/agent-face'
import {
  MAX_TRANSFER_BYTES, parseAgentTransfer, serializeAgentTransfer, transferColorId, type AgentTransfer,
} from '@azaris/ui/agent-transfer'

const minimal: AgentTransfer = { format: 'azaris-community-agent', version: 1, name: 'Atlas', color: '#3868ee' }

describe('Community agent v1', () => {
  it('round trips only the chosen fields and preserves exact Markdown', () => {
    for (const extra of [{}, { instructions: 'Do this\n\nand that' }, { identity: '🎉 "foo": "bar"\r\n\t' },
      { identity: 'One.', instructions: 'Two.' }]) {
      const profile = { ...minimal, ...extra }
      const raw = serializeAgentTransfer(profile)
      expect(JSON.parse(raw)).toEqual(profile)
      expect(parseAgentTransfer(raw)).toEqual(profile)
    }
  })
  it('matches the rendered palette, including older custom colors', () => {
    for (const {color, name} of agentTints) expect(transferColorId(color.toUpperCase())).toBe(name)
    expect(transferColorId('#234567')).toBe('blue')
  })
  it('rejects unknown fields on either side and ignores no duplicate keys', () => {
    for (const key of ['id', 'token', 'memory', 'chats', 'files', 'path', 'tools', '__proto__', 'toJSON']) {
      const file = { ...minimal, [key]: 'private value' }
      expect(() => serializeAgentTransfer(file)).toThrow()
      expect(() => parseAgentTransfer(JSON.stringify(file))).toThrow()
    }
    expect(() => parseAgentTransfer('{"\\u006eame":"old",' + JSON.stringify(minimal).slice(1))).toThrow()
    for (const raw of ['{}', '[]', 'null', 'oops', JSON.stringify([minimal])]) expect(() => parseAgentTransfer(raw)).toThrow()
  })
  it('rejects malformed and sensitive content without echoing the input', () => {
    for (const extra of [{ version: 2 }, { format: 'other' }, { name: ' ' }, { color: 'red' },
      { identity: { memory: 'x' } }, { instructions: null }, { name: 'a'.repeat(61) }, { identity: '\u202eabc' },
      { name: 'a\nb' }, { identity: 'hello\0' }, { instructions: '\ud800' },
      { name: 'sk-' + 'x'.repeat(25) }, { identity: 'rk_' + 'live_' + 'x'.repeat(12) }, { instructions: 'MY_API_KEY=' + 'x'.repeat(16) },
      { identity: '-----BEGIN ' + 'PRIVATE KEY-----' }]) {
      const raw = JSON.stringify({ ...minimal, ...extra })
      expect(() => parseAgentTransfer(raw)).toThrow(/^(?!.*xxxxxxxx|.*PRIVATE KEY)/)
    }
  })
  it('measures bytes including JSON escaping, before parsing and after writing', () => {
    expect(() => parseAgentTransfer(' '.repeat(MAX_TRANSFER_BYTES) + '{}')).toThrow(/KiB/)
    expect(() => serializeAgentTransfer({ ...minimal, identity: '😁'.repeat(16385) })).toThrow(/KiB/)
    expect(() => serializeAgentTransfer({ ...minimal, instructions: '"'.repeat(65536) })).toThrow(/KiB/)
  })
})
