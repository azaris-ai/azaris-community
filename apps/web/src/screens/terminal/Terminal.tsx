import '@xterm/xterm/css/xterm.css'
import { AgentTerminal } from '@/app/app/terminal/agent-terminal'
import { useStatus } from '../../app/store'
import { useRead } from '../useRead'
import { openTerminal } from './session'

/** The hosted product's page (shared/), on this app's own connection. */
export function Terminal({ agent, name }: { agent: string; name: string }) {
  const { data } = useRead<{ available: boolean; reason?: string }>(agent, '/api/terminal', { on: ['agent'] })
  const connected = useStatus()?.connected
  const mono = (text: string) => <span className="font-mono text-foreground">{text}</span>
  return <div className="tw h-full min-h-0"><AgentTerminal ready={!!data?.available && connected !== false}
    off={data && (data.reason || 'The terminal runs on your agent’s machine, so the agent has to be running. It is starting now.')}
    about={<>A prompt for the Hermes CLI on {name}’s own machine. Type {mono('help')} to see the common commands, or {mono('hermes chat')} to talk to your agent here. Hermes commands only; this is not a shell.</>}
    open={start => openTerminal(agent, start)}/></div>
}
