import { agentTint } from '@azaris/ui/agent-face'
import type { Agent } from '../../api/types'

/** An agent as the shared screens draw it. They know its color by name. */
export function sharedAgent({ id, name, color, emoji, letter, avatar }: Agent) {
  const tint = agentTint(color).name
  return { id, name, color: letter ? 'letter:' + tint : tint, emoji, avatar_key: avatar }
}
