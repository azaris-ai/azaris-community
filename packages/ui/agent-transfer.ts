// Both sides parse the same small, flat data format. No file paths, IDs,
// model configuration, agent state or arbitrary metadata cross this boundary.
import { agentTint } from './AgentFace'

export const MAX_TRANSFER_BYTES = 128 * 1024
export type AgentTransfer = {
  format: 'azaris-community-agent'
  version: 1
  name: string
  color: string
  identity?: string
  instructions?: string
}

const fields = new Set(['format', 'version', 'name', 'color', 'identity', 'instructions'])
const bytes = (text: string) => new TextEncoder().encode(text).length
const invalid = () => new Error('Choose an original Azaris Community agent file (version 1).')
const tooLarge = () => new Error('Keep each profile section under 64 KiB and the whole file under 128 KiB.')

// A guard against common accidental pastes. Free text still needs human review.
const sensitive = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY|\b(?:sk-|sk_live_|rk_live_|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA|Bearer[ \t]+)[A-Za-z0-9_./+=-]{10,}|(?:api[ _-]?key|token|secret|password|passwd|private[ _-]?key)["']?\s*[:=]\s*["']?[^\s"']{6,}/i
function checkText(text: unknown): asserts text is string {
  if (typeof text !== 'string' || !text.trim() || /[\p{Cc}\p{Cs}\p{Cf}\ufffd]/u.test(text.replace(/[\r\n\t]/g, ''))) throw invalid()
  if (bytes(text) > 65536) throw tooLarge()
  if (sensitive.test(text)) throw new Error('This profile may contain a credential. Remove private values and try again.')
}

function validate(value: unknown): AgentTransfer {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).some(key => !fields.has(key))) throw invalid()
  const {format, version, name, color, identity, instructions} = value as Record<string, unknown>
  if (format !== 'azaris-community-agent' || version !== 1 ||
      typeof color !== 'string' || !/^#[a-f0-9]{6}$/i.test(color)) throw invalid()
  checkText(name)
  if (/\p{Cc}/u.test(name) || [...name.trim()].length > 60) throw new Error('Choose a name with up to 60 characters on one line.')
  const result: AgentTransfer = {format, version, name: name.trim(), color: color.toLowerCase()}
  if (Object.hasOwn(value, 'identity') && identity !== undefined) {
    checkText(identity)
    result.identity = identity
  }
  if (Object.hasOwn(value, 'instructions') && instructions !== undefined) {
    checkText(instructions)
    result.instructions = instructions
  }
  return result
}

export function parseAgentTransfer(raw: string): AgentTransfer {
  if (bytes(raw) > MAX_TRANSFER_BYTES) throw tooLarge()
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw invalid() }
  const agent = validate(value)
  // Only scalar values are legal. Count member names so JSON.parse's
  // last-value-wins behavior cannot hide an extra copy of an allowed field.
  const members = raw.match(/"(?:[^"\\]|\\.)*"(?:\s*:)?/g)?.filter(token => token.endsWith(':'))
  if (members?.length !== Object.keys(agent).length) throw invalid()
  return agent
}

export function serializeAgentTransfer(agent: AgentTransfer): string {
  const raw = JSON.stringify(validate(agent), null, 2) + '\n'
  if (bytes(raw) > MAX_TRANSFER_BYTES) throw tooLarge()
  return raw
}

// Older custom hex colors render as blue in Community too.
export function transferColorId(hex: string): string {
  return agentTint(hex).name
}
