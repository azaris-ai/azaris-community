import { AgentFace, agentTint, BotHand, BotLaptop } from '@azaris/ui/agent-face'
import type { Agent } from '../api/types'
import { tileStyle } from './tile'

type Props = {
  agent: Pick<Agent, 'id' | 'name' | 'color' | 'emoji' | 'letter' | 'avatar'>
  size: number
  radius: number
  /** Letter or emoji size. */
  text?: number
  /** A reply is running: the agent sits at its laptop. */
  working?: boolean
  /** It waits for the owner: it waves. */
  needsYou?: boolean
}

/** An agent's face, or the picture, emoji or letter chosen in its place. */
export function AgentAvatar({ agent, size, radius, text = Math.round(size * .43), working = false, needsYou = false }: Props) {
  const box = { width: size, height: size, borderRadius: radius }
  const picture = agent.avatar && `/api/agents/avatar?agent=${encodeURIComponent(agent.id)}&v=${encodeURIComponent(agent.avatar)}`
  if (!picture && !agent.emoji && !agent.letter) return <span className="fr-avatar" style={box}>
    <AgentFace color={agent.color} size={size} working={working} needsYou={needsYou}/>
  </span>
  const tint = agentTint(agent.color)
  const pose = needsYou ? ' fr-avatar-waving' : working ? ' fr-avatar-working' : ''
  return <span className="fr-avatar fr-avatar-tile" style={{ ...box, fontSize: text, ...tileStyle(agent.color) }}>
    <span className={'fr-avatar-inside' + pose}>
      {picture ? <img src={picture} alt="" draggable={false}/>
        : agent.emoji ? <span>{agent.emoji}</span>
        : <span className="fr-avatar-letter">{(Array.from(agent.name.trim())[0] ?? '?').toUpperCase()}</span>}
    </span>
    {pose && <svg viewBox="0 0 104 114" aria-hidden>
      {needsYou ? <BotHand arm={tint.bottom} hand={[tint.top, tint.bottom]}/> : <BotLaptop/>}
    </svg>}
  </span>
}
