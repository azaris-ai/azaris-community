import { useEffect } from 'react'
import { RefreshCw } from 'lucide-react'
import { useOpenChat } from '../../app/openChat'
import { chatPath, navigate } from '../../app/router'
import { loadChats, readStatus, useAgent, useStatus, useStore } from '../../app/store'
import { SkeletonLines } from '../../ui'
import { ModelStep } from '../onboarding/ModelStep'
import { Conversation } from './Conversation'
import './conversation.css'

export default function ConversationScreen({ speak = false }: { speak?: boolean }) {
  const open = useAgent()
  const { name } = open
  const { agent, id } = useOpenChat()
  const status = useStatus()
  const failed = useStore(s => s.chatsFailed[agent])
  const empty = useStore(s => s.chats[agent]?.length === 0)
  // The first step has no place in the cockpit.
  const starts = !!empty && !!status?.managed && !status.configured
  useEffect(() => { if (starts && speak) navigate(chatPath(agent, id), { replace: true }) }, [starts, speak, agent, id])
  if (starts) return <div className="ob-pane"><ModelStep key={agent} agent={open} onConnected={() => void readStatus(agent)}/></div>
  if (!id && failed) return <div className="az-loading" role="alert"><button type="button" className="az-retry" onClick={() => loadChats(agent)}>
    <RefreshCw size={14}/>Couldn’t load the conversations. Try again</button></div>
  if (!status || !id) return <SkeletonLines label="Loading the chat" className="az-chat-loading"/>
  return <Conversation key={agent + id} agent={agent} id={id} name={name} status={status} speak={speak}/>
}

/** The same chat out loud. */
export const SpeakScreen = () => <ConversationScreen speak/>
