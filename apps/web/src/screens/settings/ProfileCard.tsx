import { useMemo } from 'react'
import { agentTints } from '@azaris/ui/agent-face'
import { ProfilePanel, type ProfileChange } from '@/app/app/settings/agent/profile-panel'
import type { Agent } from '../../api/types'
import { updateAgent, uploadPicture, useAgents } from '../../app/store'
import { sameName } from '../../frame/AgentDialogs'
import { sharedAgent } from '../conversation/sharedAgent'

/** An agent's name, badge, job and look, changed in place. */
export function ProfileCard({ agent }: { agent: Agent }) {
  const { id } = agent, main = id === 'default'
  const agents = useAgents()
  // The same object until the agent changes: a new one is a change from elsewhere.
  const shown = useMemo(() => ({ ...sharedAgent(agent), label: agent.label, job: agent.job }), [agent])

  async function save({ name, label, avatar: { mode, emoji, file, ...look }, changed }: ProfileChange) {
    const color = changed.look ? agentTints.find(t => t.name === look.color)?.color ?? agent.color : agent.color
    // A new picture goes up on its own, and takes the place of the rest.
    await updateAgent(id, name, color, { ...(!main && { label }),
      ...(changed.look && !(mode === 'image' && file) && { emoji: mode === 'emoji' ? emoji : '', letter: mode === 'letter', ...(mode !== 'image' && agent.avatar && { avatar: '' }) }) })
    if (mode === 'image' && file) await uploadPicture(id, file)
  }
  return <ProfilePanel key={id} agent={shown} isMain={main} taken={name => agents.some(a => a.id !== id && sameName(a.name, name))}
    onSave={save} onClearJob={() => updateAgent(id, agent.name, agent.color, { job: '' })}/>
}
