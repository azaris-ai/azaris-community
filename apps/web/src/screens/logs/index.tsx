import { AgentLogs } from '@/app/app/logs/agent-logs'
import { useAgent } from '../../app/store'

export default function LogsScreen() {
  const { id, name } = useAgent()
  return <div className="tw h-full min-h-0"><AgentLogs key={id} agentId={id} agentName={name}/></div>
}
