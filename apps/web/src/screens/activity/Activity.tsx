import { AgentActivity } from '@/app/app/activity/agent-activity'
import { useClock } from '../../app/clock'

/** The hosted product's page (shared/). host/lib/runtime.ts reads the sessions. */
export function Activity({ agent, name }: { agent: string; name: string }) {
  useClock()
  return <div className="tw h-full min-h-0"><AgentActivity agentId={agent} agentName={name}/></div>
}
